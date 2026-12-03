import { and, asc, desc, eq, gte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizePhone, type Activity, type ClientFile, type Outcome, type Stats } from '@npd/shared';
import type { Db } from '../db';
import { calls, campaignEntries as entries, campaigns, clientNotes, clients, doNotCall, entryPolicies, outcomes, users } from '../db/schema';
import { HttpError, type Guard } from '../http';
import { fullName } from '../services/queue';
import { loadSettings } from '../services/settings';

export function clientRoutes(app: FastifyInstance, db: Db, requireUser: Guard) {
  app.get('/api/outcomes', async (req): Promise<Outcome[]> => {
    await requireUser(req);
    return db.select({
      id: outcomes.id, name: outcomes.name, isFinal: outcomes.isFinal, countsAsAnswered: outcomes.countsAsAnswered,
      movesTo: outcomes.movesTo, needsCallbackTime: outcomes.needsCallbackTime,
    }).from(outcomes).where(eq(outcomes.active, true)).orderBy(asc(outcomes.sortOrder));
  });

  app.get('/api/rules', async (req) => {
    await requireUser(req);
    return loadSettings(db);
  });

  /** Our own file on a number. TLD joins it in Phase 2. */
  app.get('/api/clients/:phone', async (req): Promise<ClientFile> => {
    await requireUser(req);
    const phone = normalizePhone(z.object({ phone: z.string() }).parse(req.params).phone);
    if (!phone) throw new HttpError(400, 'Enter a 10-digit number');
    const [client] = await db.select().from(clients).where(eq(clients.phone, phone));
    const dnc = (await db.select().from(doNotCall).where(eq(doNotCall.phone, phone))).length > 0;
    if (!client) return { phone, client: null, dnc, policies: [], notes: [], calls: [] };
    const [policies, notes, history] = await Promise.all([
      db.select({ p: entryPolicies, campaign: campaigns.name }).from(entryPolicies)
        .innerJoin(entries, eq(entries.id, entryPolicies.entryId))
        .innerJoin(campaigns, eq(campaigns.id, entries.campaignId))
        .where(eq(entries.clientId, client.id)).orderBy(asc(entryPolicies.lapseDate)),
      db.select({ n: clientNotes, by: users.name }).from(clientNotes).leftJoin(users, eq(users.id, clientNotes.userId))
        .where(eq(clientNotes.clientId, client.id)).orderBy(desc(clientNotes.createdAt)).limit(50),
      db.select({ c: calls, by: users.name, outcome: outcomes.name }).from(calls)
        .leftJoin(users, eq(users.id, calls.userId)).leftJoin(outcomes, eq(outcomes.id, calls.outcomeId))
        .where(eq(calls.clientId, client.id)).orderBy(desc(calls.startedAt)).limit(30),
    ]);
    return {
      phone, dnc,
      client: { id: client.id, name: fullName(client), email: client.email, address: client.address, city: client.city, state: client.state, zip: client.zip },
      policies: policies.map(({ p, campaign }) => ({
        id: p.id, product: p.productKind ?? p.productCode, premiumCents: p.premiumCents, lapseDate: p.lapseDate, lastPayment: p.lastPayment, campaign,
      })),
      notes: notes.map(({ n, by }) => ({ id: n.id, body: n.body, by, at: n.createdAt.toISOString() })),
      calls: history.map(({ c, by, outcome }) => ({ id: c.id, at: c.startedAt.toISOString(), by, talkSeconds: c.talkSeconds, outcome, direction: c.direction })),
    };
  });

  /** `since` is the start of the agent's day, which only their browser knows. */
  app.get('/api/stats/me', async (req): Promise<Stats> => {
    const user = await requireUser(req);
    const { since } = z.object({ since: z.iso.datetime({ offset: true }) }).parse(req.query);
    const rules = await loadSettings(db);
    const [row] = await db
      .select({
        dials: sql<number>`count(*)::int`,
        answered: sql<number>`(count(*) filter (where ${calls.talkSeconds} >= ${rules.answeredTalkSeconds} or ${outcomes.countsAsAnswered}))::int`,
        talkSeconds: sql<number>`coalesce(sum(${calls.talkSeconds}), 0)::int`,
      })
      .from(calls)
      .leftJoin(outcomes, eq(outcomes.id, calls.outcomeId))
      .where(and(eq(calls.userId, user.id), eq(calls.direction, 'out'), gte(calls.startedAt, new Date(since))));
    return row!;
  });

  app.get('/api/activity', async (req): Promise<Activity[]> => {
    const user = await requireUser(req);
    const rows = await db
      .select({ c: calls, firstName: clients.firstName, lastName: clients.lastName, clientId: clients.id, outcome: outcomes.name })
      .from(calls)
      .leftJoin(clients, eq(clients.id, calls.clientId))
      .leftJoin(outcomes, eq(outcomes.id, calls.outcomeId))
      .where(eq(calls.userId, user.id))
      .orderBy(desc(calls.startedAt))
      .limit(40);
    return rows.map((r) => ({
      id: r.c.id, at: r.c.startedAt.toISOString(), name: r.clientId ? fullName(r) : null,
      phone: (r.c.direction === 'in' ? r.c.fromNumber : r.c.toNumber) ?? '', direction: r.c.direction, talkSeconds: r.c.talkSeconds, outcome: r.outcome,
    }));
  });
}
