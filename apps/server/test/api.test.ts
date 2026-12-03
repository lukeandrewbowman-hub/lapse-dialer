import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_OUTCOMES } from '@npd/shared';
import { buildApp } from '../src/app';
import { createDb } from '../src/db';
import { outcomes } from '../src/db/schema';
import { setupDatabase } from '../src/db/setup';
import { loadEnv } from '../src/env';

// Each run gets its own throwaway database.
const base = loadEnv();
const name = `test_${randomBytes(4).toString('hex')}`;
const url = new URL(base.DATABASE_URL);
url.pathname = `/${name}`;
const env = { ...base, DATABASE_URL: url.href };

async function onServer(statement: string) {
  const client = new pg.Client({ connectionString: base.DATABASE_URL });
  await client.connect();
  await client.query(statement);
  await client.end();
}

let database: ReturnType<typeof createDb>;
let server: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  await onServer(`create database ${name}`);
  database = createDb(env.DATABASE_URL);
  await setupDatabase(database.db);
  server = await buildApp({ db: database.db, env });
});
afterAll(async () => {
  await server?.app.close();
  await database?.pool.end();
  await onServer(`drop database if exists ${name} with (force)`);
});

let ip = 0;
function call(method: 'GET' | 'POST' | 'PATCH', path: string, o: { body?: object; cookie?: string; origin?: string; from?: string } = {}) {
  return server.app.inject({
    method, url: path, payload: o.body,
    remoteAddress: o.from ?? `10.0.0.${++ip}`,
    headers: { origin: o.origin ?? env.APP_URL, ...(o.cookie && { cookie: o.cookie }) },
  });
}
const password = () => randomUUID();
const signIn = (email: string, pass: string, from?: string) =>
  call('POST', '/api/auth/sign-in/email', { body: { email, password: pass }, from });
const cookieOf = (res: Awaited<ReturnType<typeof call>>) => res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
const setPassword = (link: string, newPassword: string) =>
  call('POST', '/api/auth/reset-password', { body: { token: new URL(link).hash.slice(1), newPassword } });

describe('logins and roles', () => {
  const adminPass = password();
  const agentPass = password();
  let admin = '';
  let agent = '';
  let agentId = '';
  let adminId = '';

  it('seeds outcomes once, even when set up twice', async () => {
    await setupDatabase(database.db);
    expect(await database.db.$count(outcomes)).toBe(DEFAULT_OUTCOMES.length);
  });

  it('lets the first admin set a password and sign in', async () => {
    const res = await database.db.execute(sql`insert into users (email, name, role) values ('admin@example.com', 'Ada Admin', 'admin') returning id`);
    adminId = res.rows[0]!.id as string;
    expect((await setPassword(await server.kit.passwordLink('admin@example.com'), adminPass)).statusCode).toBe(200);
    const session = await signIn('admin@example.com', adminPass);
    expect(session.statusCode).toBe(200);
    expect(session.cookies[0]).toMatchObject({ httpOnly: true, sameSite: 'Lax' });
    admin = cookieOf(session);
    expect((await call('GET', '/api/me', { cookie: admin })).json()).toMatchObject({ role: 'admin' });
  });

  it('refuses strangers: no session, no sign-up, no foreign origin', async () => {
    expect((await call('GET', '/api/me')).statusCode).toBe(401);
    expect((await call('GET', '/api/users')).statusCode).toBe(401);
    const signUp = await call('POST', '/api/auth/sign-up/email', { body: { email: 'x@example.com', password: password(), name: 'X' } });
    expect(signUp.statusCode).toBeGreaterThanOrEqual(400);
    const forged = await call('POST', '/api/users', { cookie: admin, origin: 'https://evil.example', body: { email: 'y@example.com', name: 'Y' } });
    expect(forged.statusCode).toBe(403);
  });

  it('invites an agent whose link works only once', async () => {
    const made = await call('POST', '/api/users', { cookie: admin, body: { email: ' Sam@Example.com ', name: 'Sam Agent' } });
    expect(made.json()).toMatchObject({ email: 'sam@example.com', role: 'agent' });
    agentId = made.json().id;
    const { url: link } = (await call('POST', `/api/users/${agentId}/invite`, { cookie: admin })).json();
    expect((await setPassword(link, agentPass)).statusCode).toBe(200);
    expect((await setPassword(link, password())).statusCode).toBe(400);
    agent = cookieOf(await signIn('sam@example.com', agentPass));
    expect((await call('GET', '/api/me', { cookie: agent })).statusCode).toBe(200);
  });

  it('keeps agents out of user admin and out of their own role', async () => {
    expect((await call('GET', '/api/users', { cookie: agent })).statusCode).toBe(403);
    expect((await call('PATCH', `/api/users/${agentId}`, { cookie: agent, body: { role: 'admin' } })).statusCode).toBe(403);
    await call('POST', '/api/auth/update-user', { cookie: agent, body: { role: 'admin' } });
    expect((await call('GET', '/api/me', { cookie: agent })).json().role).toBe('agent');
  });

  it('stops an admin from locking themselves out', async () => {
    expect((await call('PATCH', `/api/users/${adminId}`, { cookie: admin, body: { active: false } })).statusCode).toBe(400);
  });

  it('cuts off a turned-off account at once', async () => {
    await call('PATCH', `/api/users/${agentId}`, { cookie: admin, body: { active: false } });
    expect((await call('GET', '/api/me', { cookie: agent })).statusCode).toBe(401);
    expect((await signIn('sam@example.com', agentPass)).statusCode).toBe(403);
  });

  it('rate-limits password guessing', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await signIn('admin@example.com', 'wrong-password-here', '10.9.9.9')).statusCode);
    expect(codes).toContain(429);
  });
});
