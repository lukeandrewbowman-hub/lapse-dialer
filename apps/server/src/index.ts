import path from 'node:path';
import { buildApp } from './app';
import { createDb } from './db';
import { loadEnv } from './env';
import { startJobs } from './jobs';
import { createCtm } from './services/ctm';
import { createListener } from './services/listener';

const env = loadEnv();
const { db, pool } = createDb(env.DATABASE_URL);
// apps/web/dist, whether this runs from src or dist.
const webRoot = path.join(import.meta.dirname, '../../web/dist');
const ctm = createCtm(env);
const jobs = await startJobs(env.DATABASE_URL, db, ctm, (error) => console.error(error), createListener(env));
const { app } = await buildApp({ db, env, webRoot, logger: true, ctm, jobs });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await jobs.stop();
    await pool.end();
    process.exit(0);
  });
}
await app.listen({ port: env.PORT, host: '0.0.0.0' });
