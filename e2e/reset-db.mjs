/** A fresh database for every run. Runs before the test server starts. */
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { URL } from 'node:url';
import pg from 'pg';

const url = new URL(process.env.DATABASE_URL);
const name = url.pathname.slice(1);
if (!name.endsWith('_e2e')) throw new Error(`Refusing to wipe "${name}": test database names end in _e2e.`);
const admin = new URL(url);
admin.pathname = '/dialer';
const client = new pg.Client({ connectionString: admin.href });
await client.connect();
await client.query(`drop database if exists "${name}" with (force)`);
await client.query(`create database "${name}"`);
await client.end();
execFileSync('node', ['apps/server/dist/migrate.js'], { stdio: 'inherit' });
