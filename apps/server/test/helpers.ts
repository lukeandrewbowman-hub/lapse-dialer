import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll } from 'vitest';
import { buildApp } from '../src/app';
import { createDb } from '../src/db';
import { setupDatabase } from '../src/db/setup';
import { loadEnv } from '../src/env';
import type { Ctm } from '../src/services/ctm';
import type { Transcribe } from '../src/services/listener';
import type { Matcher } from '../src/services/matcher';
import type { Tld } from '../src/services/tld';

/** A throwaway database and app for one test file. */
export function testServer(o: { ctm?: Ctm | null; tld?: Tld | null; matcher?: Matcher | null; transcribe?: Transcribe } = {}) {
  const base = loadEnv();
  const name = `test_${randomBytes(4).toString('hex')}`;
  const url = new URL(base.DATABASE_URL);
  url.pathname = `/${name}`;
  const env = { ...base, DATABASE_URL: url.href };
  const onServer = async (statement: string) => {
    const client = new pg.Client({ connectionString: base.DATABASE_URL });
    await client.connect();
    await client.query(statement);
    await client.end();
  };
  const t = {} as { database: ReturnType<typeof createDb>; server: Awaited<ReturnType<typeof buildApp>> };

  beforeAll(async () => {
    await onServer(`create database ${name}`);
    t.database = createDb(env.DATABASE_URL);
    await setupDatabase(t.database.db);
    t.server = await buildApp({ db: t.database.db, env, ctm: o.ctm ?? null, tld: o.tld ?? null, matcher: o.matcher ?? null, transcribe: o.transcribe ?? null });
  });
  afterAll(async () => {
    await t.server?.app.close();
    await t.database?.pool.end();
    await onServer(`drop database if exists ${name} with (force)`);
  });

  let ip = 0;
  type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
  function call(method: Method, path: string, opts: { body?: object; cookie?: string; origin?: string; from?: string } = {}) {
    return t.server.app.inject({
      method, url: path, payload: opts.body,
      remoteAddress: opts.from ?? `10.0.${Math.floor(++ip / 250)}.${ip % 250}`,
      headers: { origin: opts.origin ?? env.APP_URL, ...(opts.cookie && { cookie: opts.cookie }) },
    });
  }
  const cookieOf = (res: Awaited<ReturnType<typeof call>>) => res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  const signIn = (email: string, pass: string, from?: string) => call('POST', '/api/auth/sign-in/email', { body: { email, password: pass }, from });
  const setPassword = (link: string, newPassword: string) =>
    call('POST', '/api/auth/reset-password', { body: { token: new URL(link).hash.slice(1), newPassword } });

  /** A signed-in user with this role; returns their cookie and id. */
  async function user(email: string, role: 'admin' | 'manager' | 'agent', name = email.split('@')[0]!) {
    const { users } = await import('../src/db/schema');
    const [row] = await t.database.db.insert(users).values({ email, name, role }).returning();
    const pass = randomUUID();
    await setPassword(await t.server.kit.passwordLink(email), pass);
    return { id: row!.id, cookie: cookieOf(await signIn(email, pass)) };
  }

  return { t, env, call, cookieOf, signIn, setPassword, user };
}
