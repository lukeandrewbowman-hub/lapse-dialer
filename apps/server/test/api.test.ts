import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { DEFAULT_OUTCOMES } from '@npd/shared';
import { outcomes } from '../src/db/schema';
import { setupDatabase } from '../src/db/setup';
import { testServer } from './helpers';

const { t, call, cookieOf, signIn, setPassword } = testServer();
const password = () => randomUUID();

describe('logins and roles', () => {
  const adminPass = password();
  const agentPass = password();
  let admin = '';
  let agent = '';
  let agentId = '';
  let adminId = '';

  it('seeds outcomes once, even when set up twice', async () => {
    await setupDatabase(t.database.db);
    expect(await t.database.db.$count(outcomes)).toBe(DEFAULT_OUTCOMES.length);
  });

  it('gives a team already dialing the new outcomes and colors', async () => {
    const { db } = t.database;
    await db.execute(sql`delete from outcomes where name in ('Already paid', 'Cancelled policy', 'Switched carriers', 'Not in service', 'Deceased', 'Sold', 'Reinstated')`);
    await db.execute(sql`update outcomes set color = null`);
    const steps = readFileSync(new URL('../src/db/migrations/0005_callbacks_and_outcomes.sql', import.meta.url), 'utf8').split('--> statement-breakpoint');
    for (const step of steps.slice(4)) await db.execute(sql.raw(step));
    const later = readFileSync(new URL('../src/db/migrations/0008_outcome_log.sql', import.meta.url), 'utf8').split('--> statement-breakpoint');
    for (const step of later.filter((s) => /SELECT|UPDATE "outcomes"/.test(s))) await db.execute(sql.raw(step));
    const fixed = readFileSync(new URL('../src/db/migrations/0013_payment_fixed.sql', import.meta.url), 'utf8').split('--> statement-breakpoint');
    for (const step of fixed.slice(1)) await db.execute(sql.raw(step));
    const sold = readFileSync(new URL('../src/db/migrations/0015_sold.sql', import.meta.url), 'utf8');
    for (let twice = 0; twice < 2; twice++) await db.execute(sql.raw(sold));
    const reinstated = readFileSync(new URL('../src/db/migrations/0016_voicemail_choice.sql', import.meta.url), 'utf8').split('--> statement-breakpoint').at(-1)!;
    for (let twice = 0; twice < 2; twice++) await db.execute(sql.raw(reinstated));
    const rows = await db.select().from(outcomes).where(eq(outcomes.active, true)).orderBy(outcomes.sortOrder);
    await db.delete(outcomes).where(eq(outcomes.active, false));
    expect(rows).toMatchObject([...DEFAULT_OUTCOMES]);
  });

  it('lets the first admin set a password and sign in', async () => {
    const res = await t.database.db.execute(sql`insert into users (email, name, role) values ('admin@example.com', 'Ada Admin', 'admin') returning id`);
    adminId = res.rows[0]!.id as string;
    expect((await setPassword(await t.server.kit.passwordLink('admin@example.com'), adminPass)).statusCode).toBe(200);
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
