import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema';

export function createDb(url: string) {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // Without this, the database closing an unused connection (when it restarts) would crash the server.
  pool.on('error', (e) => console.error(`Database connection closed: ${e.message}`));
  return { db: drizzle(pool, { schema, casing: 'snake_case' }), pool };
}
export type Db = ReturnType<typeof createDb>['db'];
