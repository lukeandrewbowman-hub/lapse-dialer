import { and, asc, desc, eq, gte, like, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  clientOutcomeSchema, normalizePhone, noteSchema, productNameSchema,
  type Activity, type ClientFile, type FoundClient, type Outcome, type Stats, type TldFile,
} from '@npd/shared';
import type { Db } from '../db';
import { auditLog, calls, campaignEntries as entries, campaigns, clientNotes, clients, doNotCall, entryPolicies, outcomeLog, outcomes, productNames, users } from '../db/schema';
import { HttpError, type Guard } from '../http';
import { setClientOutcome } from '../services/calls';
import { fullName } from '../services/queue';
import { paymentsOf } from '../services/savings';
import { loadSettings } from '../services/settings';
import { hideNumbers, tldFile, type Tld } from '../services/tld';

/** Empty when we don't know it. */
const nameOf = (c: { firstName: string | null; lastName: string | null }) => [c.firstName, c.lastName].filter(Boolean).join(' ');
/** The other person's number on a call. Calls made before we knew someone are found by it. */
const party = sql`case when ${calls.direction} = 'in' then ${calls.fromNumber} else ${calls.toNumber} end`;

function phoneIn(params: unknown) {
  const phone = normalizePhone(z.object({ phone: z.string() }).parse(params).phone);
  if (!phone) throw new HttpError(400, 'Enter a 10-digit number');
  return phone;
}

export function clientRoutes(app: FastifyInstance, db: Db, requireUser: Guard, tld: Tld | null) {
  app.get('/api/outcomes', async (req): Promise<Outcome[]> => {
    await requireUser(req);
    return db.select({
      id: outcomes.id, name: outcomes.name, isFinal: outcomes.isFinal, countsAsAnswered: outcomes.countsAsAnswered,
      movesTo: outcomes.movesTo, needsCallbackTime: outcomes.needsCallbackTime, autoSave: outcomes.autoSave, color: outcomes.color, active: outcomes.active, tracked: outcomes.tracked, needsPaymentDate: outcomes.needsPaymentDate, logsDeal: outcomes.logsDeal,
    }).from(outcomes).where(eq(outcomes.active, true)).orderBy(asc(outcomes.sortOrder));
  });

  app.get('/api/rules', async (req) => {
    await requireUser(req);
    return loadSettings(db);
  });

  /** Look up clients by name or number. */
  app.get('/api/clients', async (req): Promise<FoundClient[]> => {
    await requireUser(req);
    const q = z.object({ q: z.string().trim().min(2).max(60) }).parse(req.query).q.toLowerCase();
    const digits = q.replace(/\D/g, '');
    const name = sql`lower(concat_ws(' ', ${clients.firstName}, ${clients.lastName}))`;
    const rows = await db.select().from(clients)
      .where(or(like(name, `%${q.replace(/[\\%_]/g, '\\$&')}%`), digits.length >= 3 ? like(clients.phone, `%${digits}%`) : undefined))
      .orderBy(name).limit(8);
    return rows.map((c) => ({ phone: c.phone, name: fullName(c), state: c.state }));
  });

  const tldOf = (phone: string, log: (error: unknown) => void) =>
    tldFile(db, tld, phone).catch((error) => {
      log(error);
      throw new HttpError(502, /refused/.test(error.message) ? error.message : 'TLD did not answer. Try again in a moment.');
    });

  /** Separate from our own file, so agents never wait on TLD to see a client. */
  app.get('/api/clients/:phone/tld', async (req): Promise<TldFile> => {
    await requireUser(req);
    const file = await tldOf(phoneIn(req.params), (e) => req.log.error(e));
    return file.state === 'found' ? { ...file, notes: file.notes.map(hideNumbers) } : file;
  });

  app.post('/api/clients/:phone/notes', async (req, reply) => {
    const user = await requireUser(req);
    const phone = phoneIn(req.params);
    const { body } = noteSchema.parse(req.body);
    await db.insert(clients).values({ phone }).onConflictDoNothing();
    const [client] = await db.select({ id: clients.id }).from(clients).where(eq(clients.phone, phone));
    await db.insert(clientNotes).values({ clientId: client!.id, userId: user.id, body });
    reply.status(201);
    return { ok: true };
  });

  app.post('/api/clients/:phone/outcome', async (req) => {
    const user = await requireUser(req);
    return setClientOutcome(db, user.id, phoneIn(req.params), clientOutcomeSchema.parse(req.body));
  });

  /** Shows a note's hidden numbers. Who looked, and when, is kept. */
  app.post('/api/clients/:phone/notes/:noteId/reveal', async (req) => {
    const user = await requireUser(req);
    const phone = phoneIn(req.params);
    const { noteId } = z.object({ noteId: z.string().max(60) }).parse(req.params);
    let body: string | undefined;
    if (noteId.startsWith('tld-')) {
      const file = await tldOf(phone, (e) => req.log.error(e));
      body = file.state === 'found' ? file.notes.find((n) => n.id === noteId)?.body : undefined;
    } else if (z.uuid().safeParse(noteId).success) {
      const [row] = await db.select({ body: clientNotes.body }).from(clientNotes).innerJoin(clients, eq(clients.id, clientNotes.clientId))
        .where(and(eq(clientNotes.id, noteId), eq(clients.phone, phone)));
      body = row?.body;
    }
    if (body === undefined) throw new HttpError(404, 'No such note.');
    await db.insert(auditLog).values({ userId: user.id, action: 'note.reveal', targetType: 'note', targetId: noteId, detail: { phone } });
    return { body };
  });

  app.get('/api/product-names', async (req): Promise<Record<string, string>> => {
    await requireUser(req);
    return Object.fromEntries((await db.select().from(productNames)).map((p) => [p.code, p.displayName]));
  });

  /** An empty name goes back to the product's own code. */
  app.post('/api/product-names', async (req) => {
    const user = await requireUser(req, 'admin');
    const { code, name } = productNameSchema.parse(req.body);
    const row = { displayName: name, updatedBy: user.id };
    if (name) await db.insert(productNames).values({ code, ...row }).onConflictDoUpdate({ target: productNames.code, set: row });
    else await db.delete(productNames).where(eq(productNames.code, code));
    await db.insert(auditLog).values({ userId: user.id, action: 'product.rename', targetType: 'product', targetId: code, detail: { name } });
    return { ok: true };
  });

  /** Our own file on a number. */
  app.get('/api/clients/:phone', async (req): Promise<ClientFile> => {
    await requireUser(req);
    const phone = phoneIn(req.params);
    const [client] = await db.select().from(clients).where(eq(clients.phone, phone));
    const dnc = (await db.select().from(doNotCall).where(eq(doNotCall.phone, phone))).length > 0;
    if (!client) return { phone, client: null, dnc, policies: [], notes: [], calls: [] };
    const [policies, notes, history, results] = await Promise.all([
      db.select({ p: entryPolicies, campaign: campaigns.name }).from(entryPolicies)
        .innerJoin(entries, eq(entries.id, entryPolicies.entryId))
        .innerJoin(campaigns, eq(campaigns.id, entries.campaignId))
        .where(eq(entries.clientId, client.id)).orderBy(asc(entryPolicies.lapseDate)),
      db.select({ n: clientNotes, by: users.name }).from(clientNotes).leftJoin(users, eq(users.id, clientNotes.userId))
        .where(eq(clientNotes.clientId, client.id)).orderBy(desc(clientNotes.createdAt)).limit(50),
      db.select({ c: calls, by: users.name, outcome: outcomes.name }).from(calls)
        .leftJoin(users, eq(users.id, calls.userId)).leftJoin(outcomes, eq(outcomes.id, calls.outcomeId))
        .where(or(eq(calls.clientId, client.id), eq(party, phone))).orderBy(desc(calls.startedAt)).limit(30),
      db.select().from(outcomeLog).where(eq(outcomeLog.clientId, client.id)).orderBy(desc(outcomeLog.at)),
    ]);
    const paymentOf = (callId: string) => {
      const log = results.find((r) => r.callId === callId);
      return { payments: log ? paymentsOf(log) : [], nextDraft: log?.nextDraft ?? null, policies: log?.policies ?? [] };
    };
    return {
      phone, dnc,
      client: { id: client.id, name: nameOf(client), email: client.email, address: client.address, city: client.city, state: client.state, zip: client.zip },
      policies: policies.map(({ p, campaign }) => ({
        id: p.id, code: p.productCode, kind: p.productKind, premiumCents: p.premiumCents, lapseDate: p.lapseDate, paidTo: p.paidTo,
        lastPayment: p.lastPayment, paymentStatus: p.paymentStatus, campaign,
      })),
      notes: notes.map(({ n, by }) => hideNumbers({ id: n.id, body: n.body, by, at: n.createdAt.toISOString(), masked: false })),
      calls: history.map(({ c, by, outcome }) => ({ id: c.id, at: c.startedAt.toISOString(), userId: c.userId, by, outcomeId: c.outcomeId, talkSeconds: c.talkSeconds, outcome, direction: c.direction, ...paymentOf(c.id) })),
    };
  });

  /** `since` is the start of the agent's day, which only their browser knows. */
  app.get('/api/stats/me', async (req): Promise<Stats> => {
    const user = await requireUser(req);
    const { since } = z.object({ since: z.iso.datetime({ offset: true }) }).parse(req.query);
    const rules = await loadSettings(db);
    const [row] = await db
      .select({
        dials: sql<number>`(count(*) filter (where ${calls.direction} = 'out'))::int`,
        answered: sql<number>`(count(*) filter (where ${calls.direction} = 'out' and (${calls.talkSeconds} >= ${rules.answeredTalkSeconds} or ${outcomes.countsAsAnswered})))::int`,
        inbound: sql<number>`(count(*) filter (where ${calls.direction} = 'in'))::int`,
        talkSeconds: sql<number>`coalesce(sum(${calls.talkSeconds}), 0)::int`,
      })
      .from(calls)
      .leftJoin(outcomes, eq(outcomes.id, calls.outcomeId))
      .where(and(eq(calls.userId, user.id), gte(calls.startedAt, new Date(since))));
    return row!;
  });

  app.get('/api/activity', async (req): Promise<Activity[]> => {
    const user = await requireUser(req);
    const rows = await db
      .select({ c: calls, firstName: clients.firstName, lastName: clients.lastName, outcome: outcomes.name })
      .from(calls)
      .leftJoin(clients, eq(clients.phone, party))
      .leftJoin(outcomes, eq(outcomes.id, calls.outcomeId))
      .where(eq(calls.userId, user.id))
      .orderBy(desc(calls.startedAt))
      .limit(40);
    return rows.map((r) => ({
      id: r.c.id, at: r.c.startedAt.toISOString(), name: nameOf(r) || null,
      phone: (r.c.direction === 'in' ? r.c.fromNumber : r.c.toNumber) ?? '', direction: r.c.direction, talkSeconds: r.c.talkSeconds, outcome: r.outcome,
    }));
  });
}
