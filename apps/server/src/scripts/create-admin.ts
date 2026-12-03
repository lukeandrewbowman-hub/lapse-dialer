/** Creates (or promotes) an admin and prints a one-time link to set their password. */
import { createInterface } from 'node:readline/promises';
import { eq } from 'drizzle-orm';
import { createUserSchema } from '@npd/shared';
import { createAuth, LINK_HOURS } from '../auth';
import { createDb } from '../db';
import { auditLog, users } from '../db/schema';
import { loadEnv } from '../env';

const env = loadEnv();
const { db, pool } = createDb(env.DATABASE_URL);
const rl = createInterface({ input: process.stdin, output: process.stdout });
try {
  const email = process.argv[2] ?? (await rl.question('Admin email: '));
  const name = process.argv[3] ?? (await rl.question('Full name: '));
  const admin = createUserSchema.parse({ email, name, role: 'admin' });
  const [existing] = await db.select().from(users).where(eq(users.email, admin.email));
  const [row] = existing
    ? await db.update(users).set({ role: 'admin', active: true }).where(eq(users.id, existing.id)).returning()
    : await db.insert(users).values(admin).returning();
  await db.insert(auditLog).values({ action: 'user.create-admin', targetType: 'user', targetId: row!.id });
  const url = await createAuth(db, env).passwordLink(admin.email);
  console.log(`\nOpen this link to set the password (works once, for ${LINK_HOURS} hours):\n${url}\n`);
} finally {
  rl.close();
  await pool.end();
}
