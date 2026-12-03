import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { DEFAULT_OUTCOMES, DEFAULT_SETTINGS } from '@npd/shared';
import type { Db } from './index';
import { outcomes, settings } from './schema';

const here = import.meta.dirname;
// Works both from source (src/db) and from the built bundle (dist).
const migrationsFolder = path.basename(here) === 'dist' ? path.join(here, '../src/db/migrations') : path.join(here, 'migrations');

/** Brings the schema up to date and adds any missing default rows. Safe to run on every deploy. */
export async function setupDatabase(db: Db) {
  await migrate(db, { migrationsFolder });
  // Seed outcomes only into an empty table, so an admin's renames never come back as duplicates.
  if ((await db.$count(outcomes)) === 0) {
    await db.insert(outcomes).values(DEFAULT_OUTCOMES.map((o, i) => ({ ...o, sortOrder: i })));
  }
  await db.insert(settings).values(Object.entries(DEFAULT_SETTINGS).map(([key, value]) => ({ key, value }))).onConflictDoNothing();
}
