import { and, asc, eq, isNotNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createUserSchema, mySettingsSchema, updateUserSchema } from '@npd/shared';
import type { AuthKit } from '../auth';
import type { Db } from '../db';
import { accounts, auditLog, sessions, users, verifications } from '../db/schema';
import { HttpError, toUser, type Guard } from '../http';

const params = z.object({ id: z.uuid() });

export function userRoutes(app: FastifyInstance, db: Db, { passwordLink }: AuthKit, requireUser: Guard) {
  const find = async (id: string) => {
    const [row] = await db.select().from(users).where(eq(users.id, id));
    if (!row) throw new HttpError(404, 'No such user.');
    return row;
  };
  const audit = (userId: string, action: string, targetId: string, detail?: unknown) =>
    db.insert(auditLog).values({ userId, action, targetType: 'user', targetId, detail });

  app.patch('/api/me', async (req) => {
    const { id } = await requireUser(req);
    const [row] = await db.update(users).set(mySettingsSchema.parse(req.body)).where(eq(users.id, id)).returning();
    return toUser(row!);
  });

  app.get('/api/users', async (req) => {
    await requireUser(req, 'admin');
    const rows = await db
      .select({ user: users, password: accounts.id })
      .from(users)
      .leftJoin(accounts, and(eq(accounts.userId, users.id), isNotNull(accounts.password)))
      .orderBy(asc(users.name));
    return rows.map((r) => ({ ...toUser(r.user), hasPassword: r.password !== null }));
  });

  app.post('/api/users', async (req, reply) => {
    const admin = await requireUser(req, 'admin');
    const body = createUserSchema.parse(req.body);
    const [row] = await db.insert(users).values(body).onConflictDoNothing().returning();
    if (!row) throw new HttpError(409, 'Someone already uses that email.');
    await audit(admin.id, 'user.create', row.id, { role: row.role });
    reply.status(201);
    return toUser(row);
  });

  app.patch('/api/users/:id', async (req) => {
    const admin = await requireUser(req, 'admin');
    const { id } = params.parse(req.params);
    const change = updateUserSchema.parse(req.body);
    const target = await find(id);
    const losesAdmin = (change.role && change.role !== 'admin') || change.active === false;
    if (id === admin.id && losesAdmin) throw new HttpError(400, 'You cannot remove your own admin access.');
    if (!Object.keys(change).length) return toUser(target);
    const [row] = await db.update(users).set(change).where(eq(users.id, id)).returning();
    if (change.active === false) {
      await db.delete(sessions).where(eq(sessions.userId, id));
      // Also cancels any unused invite or reset link.
      await db.delete(verifications).where(eq(verifications.value, id));
    }
    await audit(admin.id, 'user.update', id, change);
    return toUser(row!);
  });

  app.post('/api/users/:id/invite', async (req) => {
    const admin = await requireUser(req, 'admin');
    const target = await find(params.parse(req.params).id);
    if (!target.active) throw new HttpError(400, 'Turn the account on first.');
    const url = await passwordLink(target.email);
    await audit(admin.id, 'user.invite', target.id);
    return { url };
  });
}
