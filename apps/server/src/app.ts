import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import { sql } from 'drizzle-orm';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { createAuth } from './auth';
import type { Db } from './db';
import type { Env } from './env';
import { createGuard, HttpError } from './http';
import { noJobs, type Jobs } from './jobs';
import { campaignRoutes } from './routes/campaigns';
import { clientRoutes } from './routes/clients';
import { ctmRoutes } from './routes/ctm';
import { dealRoutes } from './routes/deals';
import { dialingRoutes } from './routes/dialing';
import { importRoutes } from './routes/imports';
import { createCtm, type Ctm } from './services/ctm';
import { createJudge, createTranscriber, type Transcribe } from './services/listener';
import { createMatcher, type Matcher } from './services/matcher';
import { createTld, type Tld } from './services/tld';
import { authRoutes } from './routes/auth';
import { settingsRoutes } from './routes/settings';
import { teamRoutes } from './routes/team';
import { userRoutes } from './routes/users';
import { voicemailRoutes } from './routes/voicemail';

interface Options {
  db: Db;
  env: Env;
  webRoot?: string;
  logger?: boolean;
  ctm?: Ctm | null;
  tld?: Tld | null;
  matcher?: Matcher | null;
  jobs?: Jobs;
  transcribe?: Transcribe | null;
}

export async function buildApp({
  db, env, webRoot, logger = false, jobs = noJobs, ctm = createCtm(env), tld = createTld(env), matcher = createMatcher(env),
  transcribe = createTranscriber(env),
}: Options) {
  const app = Fastify({
    logger: logger && {
      redact: ['req.headers.cookie', 'req.headers.authorization'],
      // Client phone numbers appear in some addresses and stay out of the logs.
      serializers: { req: (req: { method: string; url: string }) => ({ method: req.method, url: req.url.replace(/\d{7,}/g, '•••') }) },
    },
    trustProxy: (_address: string, hop: number) => hop < env.TRUST_PROXY_HOPS,
    bodyLimit: 5 * 1024 * 1024,
  });
  const kit = createAuth(db, env);
  const requireUser = createGuard(db, kit);

  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff').header('x-frame-options', 'DENY').header('referrer-policy', 'same-origin');
    if (env.production) reply.header('strict-transport-security', 'max-age=31536000');
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    // Changes are accepted only from our own page.
    if (req.url.startsWith('/api/') && !['GET', 'HEAD'].includes(req.method) && req.headers.origin !== env.APP_URL) {
      return reply.status(403).send({ message: 'Request blocked: wrong origin.' });
    }
  });

  app.setErrorHandler((error: Error & { statusCode?: number }, req, reply) => {
    if (error instanceof ZodError) {
      const first = error.issues[0];
      return reply.status(400).send({ message: `${first?.path.join('.') || 'request'}: ${first?.message}` });
    }
    if (error instanceof HttpError || (error.statusCode && error.statusCode < 500)) {
      return reply.status(error.statusCode!).send({ message: error.message });
    }
    req.log.error(error);
    return reply.status(500).send({ message: 'Something went wrong on our side.' });
  });

  app.get('/healthz', async () => {
    await db.execute(sql`select 1`);
    return { ok: true };
  });
  authRoutes(app, kit, requireUser, env);
  userRoutes(app, db, kit, requireUser);
  campaignRoutes(app, db, requireUser);
  dialingRoutes(app, db, requireUser, jobs, ctm);
  clientRoutes(app, db, requireUser, tld);
  importRoutes(app, db, requireUser, matcher, tld);
  teamRoutes(app, db, requireUser);
  dealRoutes(app, db, requireUser);
  settingsRoutes(app, db, requireUser);
  ctmRoutes(app, requireUser, ctm);
  voicemailRoutes(app, requireUser, transcribe, createJudge(env));

  const serveWeb = webRoot !== undefined && existsSync(webRoot);
  if (serveWeb) await app.register(fastifyStatic, { root: webRoot });
  app.setNotFoundHandler((req, reply) => {
    // Any other page address is handled by the React router.
    if (serveWeb && req.method === 'GET' && !req.url.startsWith('/api/')) return reply.sendFile('index.html');
    return reply.status(404).send({ message: 'Not found.' });
  });

  return { app, kit };
}
