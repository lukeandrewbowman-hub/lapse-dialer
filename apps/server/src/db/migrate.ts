import { loadEnv } from '../env';
import { createDb } from './index';
import { setupDatabase } from './setup';

const { db, pool } = createDb(loadEnv().DATABASE_URL);
try {
  await setupDatabase(db);
  console.log('Database is up to date.');
} finally {
  await pool.end();
}
