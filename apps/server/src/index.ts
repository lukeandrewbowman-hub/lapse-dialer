import path from 'node:path';
import { buildApp } from './app';
import { createDb } from './db';
import { loadEnv } from './env';

const env = loadEnv();
const { db, pool } = createDb(env.DATABASE_URL);
// apps/web/dist, whether this runs from src or dist.
const webRoot = path.join(import.meta.dirname, '../../web/dist');
const { app } = await buildApp({ db, env, webRoot, logger: true });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
}
await app.listen({ port: env.PORT, host: '0.0.0.0' });
