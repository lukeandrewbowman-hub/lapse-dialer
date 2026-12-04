import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addDncSchema, callbackEditSchema, callbackSchema, dashboardQuery, normalizePhone, outcomeSchema, PAID, paymentSchema, trackerQuery, type Callback, type Dashboard, type DncPage, type Tracker } from '@npd/shared';
import type { Db } from '../db';
import { auditLog, calls, campaignEntries as entries, campaigns, clients, doNotCall, outcomeLog, outcomes, users } from '../db/schema';
import { HttpError, type Guard } from '../http';
import { editCallback, scheduleCallback } from '../services/callbacks';
import { editOutcome } from '../services/calls';
import { fullName } from '../services/queue';
import { savingsOf } from '../services/savings';
import { loadSettings } from '../services/settings';

const params = z.object({ id: z.uuid() });
const DAYS = 14;
/** A page closed mid-call never reports the end, so older calls don't count as live. */
const LONGEST_CALL = 60 * 60_000;

export function teamRoutes(app: FastifyInstance, db: Db, requireUser: Guard) {
  /** Everyone's results for the last two weeks, and who is on a call right now. Days are the viewer's. */
  app.get('/api/dashboard', async (req): Promise<Dashboard> => {
    await requireUser(req);
    const { timeZone } = dashboardQuery.parse(req.query);
    const rules = await loadSettings(db);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const [people, results, latest, due] = await Promise.all([
      db.select({ id: users.id, name: users.name }).from(users).where(eq(users.active, true)).orderBy(asc(users.name)),
      db.select({
        userId: users.id,
        day: sql<string>`to_char(${calls.startedAt} at time zone ${timeZone}, 'YYYY-MM-DD')`,
        dials: sql<number>`count(*)::int`,
        answered: sql<number>`(count(*) filter (where ${calls.talkSeconds} >= ${rules.answeredTalkSeconds} or ${outcomes.countsAsAnswered}))::int`,
        talkSeconds: sql<number>`coalesce(sum(${calls.talkSeconds}), 0)::int`,
        saved: sql<number>`(count(*) filter (where ${outcomes.movesTo} = 'converted'))::int`,
      })
        .from(calls).innerJoin(users, eq(users.id, calls.userId)).leftJoin(outcomes, eq(outcomes.id, calls.outcomeId))
        .where(and(eq(calls.direction, 'out'), gte(calls.startedAt, sql`(${today}::date - ${DAYS - 1}::int)::timestamp at time zone ${timeZone}`)))
        .groupBy(users.id, sql`2`),
      db.selectDistinctOn([calls.userId], { call: calls, firstName: clients.firstName, lastName: clients.lastName })
        .from(calls).leftJoin(clients, eq(clients.id, calls.clientId))
        .where(gt(calls.startedAt, new Date(Date.now() - DAYS * 864e5)))
        .orderBy(calls.userId, desc(calls.startedAt)),
      callbacks(),
    ]);
    const last = new Map(latest.map((r) => [r.call.userId, r]));
    return {
      today,
      results,
      agents: people.map((p) => {
        const r = last.get(p.id);
        const live = r && !r.call.endedAt && Date.now() - r.call.startedAt.getTime() < LONGEST_CALL;
        return {
          ...p,
          lastCallAt: r?.call.startedAt.toISOString() ?? null,
          onCall: live ? { name: fullName(r), since: r.call.startedAt.toISOString(), direction: r.call.direction } : null,
          callbacks: due.filter((c) => c.userId === p.id).length,
        };
      }),
    };
  });

  app.get('/api/tracker', async (req): Promise<Tracker> => {
    await requireUser(req);
    const { since, until } = trackerQuery.parse(req.query);
    const when = sql`case when ${outcomeLog.paid} then ${outcomeLog.paidAt} else ${outcomeLog.at} end`;
    const log = (where: SQL | undefined, order: SQL) =>
      db.select({ log: outcomeLog, firstName: clients.firstName, lastName: clients.lastName, phone: clients.phone, campaign: campaigns.name, dated: outcomes.needsPaymentDate, movesTo: outcomes.movesTo })
        .from(outcomeLog).innerJoin(clients, eq(clients.id, outcomeLog.clientId)).innerJoin(outcomes, eq(outcomes.id, outcomeLog.outcomeId))
        .leftJoin(campaigns, eq(campaigns.id, outcomeLog.campaignId)).where(where).orderBy(order, desc(outcomeLog.at));
    const [tracked, people, rows, payments, drafts] = await Promise.all([
      db.select({ id: outcomes.id, name: outcomes.name, color: outcomes.color, dated: outcomes.needsPaymentDate }).from(outcomes).where(eq(outcomes.tracked, true)).orderBy(asc(outcomes.sortOrder)),
      db.select({ id: users.id, name: users.name, active: users.active }).from(users).orderBy(asc(users.name)),
      log(and(eq(outcomes.tracked, true), sql`${when} >= ${since}::timestamptz`, until ? sql`${when} < ${until}::timestamptz` : undefined), desc(when)),
      log(and(eq(outcomes.needsPaymentDate, true), isNull(outcomeLog.paid)), asc(outcomeLog.paymentDate)),
      log(and(isNotNull(outcomeLog.nextDraft), isNull(outcomeLog.nextPaid), sql`${outcomeLog.paid} is not false`), asc(outcomeLog.nextDraft)),
    ]);
    const savings = await savingsOf(db, [...rows, ...payments, ...drafts].map((r) => r.log));
    const columns: Tracker['outcomes'] = tracked.map(({ id, name, color }) => ({ id, name, color }));
    const scheduled = tracked.findIndex((o) => o.dated);
    if (scheduled >= 0) columns.splice(scheduled + 1, 0, { id: PAID, name: 'Payment successful', color: 'green' });
    const row = (r: (typeof rows)[number]): Tracker['rows'][number] => ({
      id: r.log.id, at: ((r.log.paid && r.log.paidAt) || r.log.at).toISOString(), userId: r.log.userId, outcomeId: r.log.paid ? PAID : r.log.outcomeId,
      client: fullName(r), phone: r.phone, campaign: r.campaign, paymentDate: r.log.paymentDate, paid: r.log.paid, nextDraft: r.log.nextDraft, nextPaid: r.log.nextPaid,
      ...(r.dated || r.movesTo === 'converted' ? savings(r.log) : { savedCents: null, takenBackOn: null }),
    });
    return {
      outcomes: columns,
      agents: people.filter((p) => p.active || [...rows, ...payments, ...drafts].some((r) => r.log.userId === p.id)).map(({ id, name }) => ({ id, name })),
      rows: rows.map(row),
      payments: payments.map(row),
      drafts: drafts.map(row),
    };
  });

  app.patch('/api/payments/:id', async (req) => {
    await requireUser(req);
    const { id } = params.parse(req.params);
    const { date, paid, draft } = paymentSchema.parse(req.body);
    const set = draft ? { ...(date && { nextDraft: date }), ...(paid !== undefined && { nextPaid: paid }) } : { ...(date && { paymentDate: date }), ...(paid !== undefined && { paid, paidAt: paid === null ? null : new Date() }) };
    const [row] = Object.keys(set).length ? await db.update(outcomeLog).set(set).where(eq(outcomeLog.id, id)).returning({ id: outcomeLog.id }) : [];
    if (!row) throw new HttpError(404, 'That payment is no longer listed.');
    return { ok: true };
  });

  /** Every callback still waiting, soonest first. */
  async function callbacks(): Promise<Callback[]> {
    const rows = await db
      .select({ entry: entries, client: clients, campaign: campaigns.name, by: users.name })
      .from(entries)
      .innerJoin(clients, eq(clients.id, entries.clientId))
      .innerJoin(campaigns, eq(campaigns.id, entries.campaignId))
      .leftJoin(doNotCall, eq(doNotCall.phone, clients.phone))
      .leftJoin(users, eq(users.id, entries.callbackBy))
      .where(and(eq(entries.status, 'callback'), isNull(campaigns.archivedAt), isNull(doNotCall.phone)))
      .orderBy(asc(entries.callbackAt), sql`${entries.lastDialedAt} desc nulls last`);
    if (!rows.length) return [];
    // Callbacks agreed before we kept who agreed them: the last caller.
    const made = await db.selectDistinctOn([calls.entryId], { entryId: calls.entryId, userId: calls.userId, by: users.name, notes: calls.notes })
      .from(calls).leftJoin(users, eq(users.id, calls.userId))
      .where(inArray(calls.entryId, rows.map((r) => r.entry.id)))
      .orderBy(calls.entryId, desc(calls.startedAt));
    const maker = new Map(made.map((m) => [m.entryId, m]));
    // Someone in several campaigns has the same callback in each: list it once, where they were called.
    const seen = new Set<string>();
    const first = ({ entry }: (typeof rows)[number]) => {
      const key = `${entry.callbackAt?.getTime()} ${entry.outcomeAt?.getTime() ?? entry.id}`;
      return !seen.has(key) && !!seen.add(key);
    };
    return rows.filter((r) => r.entry.callbackAt && first(r)).map(({ entry, client, campaign, by }) => {
      const m = entry.callbackBy ? { userId: entry.callbackBy, by, notes: entry.callbackNote } : maker.get(entry.id);
      return {
        entryId: entry.id, campaignId: entry.campaignId, campaign, name: fullName(client), phone: client.phone,
        at: entry.callbackAt!.toISOString(), timezone: client.timezone,
        userId: m?.userId ?? null, by: m?.by ?? null, notes: m?.notes ?? null,
      };
    });
  }
  app.get('/api/callbacks', async (req) => {
    await requireUser(req);
    return callbacks();
  });
  app.post('/api/callbacks', async (req) => {
    const user = await requireUser(req);
    return scheduleCallback(db, user.id, callbackSchema.parse(req.body));
  });
  app.patch('/api/callbacks/:id', async (req) => {
    const user = await requireUser(req);
    return editCallback(db, user.id, params.parse(req.params).id, callbackEditSchema.parse(req.body));
  });

  /** Corrects an outcome already saved, on the Tracking page or on a call. */
  app.patch('/api/results/:id', async (req) => {
    const user = await requireUser(req);
    return editOutcome(db, user, params.parse(req.params).id, outcomeSchema.parse(req.body));
  });

  app.get('/api/dnc', async (req): Promise<DncPage> => {
    await requireUser(req);
    const { q } = z.object({ q: z.string().trim().max(60).default('') }).parse(req.query);
    const digits = q.replace(/\D/g, '');
    const text = `%${q.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
    const where = q
      ? or(
          sql`lower(concat_ws(' ', ${clients.firstName}, ${clients.lastName})) like ${text}`,
          digits ? sql`${doNotCall.phone} like ${`%${normalizePhone(q) ?? digits}%`}` : undefined,
        )
      : undefined;
    const [rows, total] = await Promise.all([
      db.select({ d: doNotCall, clientId: clients.id, firstName: clients.firstName, lastName: clients.lastName, by: users.name })
        .from(doNotCall).leftJoin(clients, eq(clients.phone, doNotCall.phone)).leftJoin(users, eq(users.id, doNotCall.addedBy))
        .where(where).orderBy(desc(doNotCall.addedAt), asc(doNotCall.phone)).limit(200),
      db.$count(doNotCall),
    ]);
    return {
      total,
      rows: rows.map((r) => ({ phone: r.d.phone, name: r.clientId ? fullName(r) : null, reason: r.d.reason, by: r.by, at: r.d.addedAt.toISOString() })),
    };
  });

  /** Anyone can add numbers; only an admin can take one off. */
  app.post('/api/dnc', async (req, reply) => {
    const user = await requireUser(req);
    const { phones, reason } = addDncSchema.parse(req.body);
    const unique = [...new Set(phones)];
    const added = await db.transaction(async (tx) => {
      const rows = await tx.insert(doNotCall).values(unique.map((phone) => ({ phone, reason: reason || null, addedBy: user.id })))
        .onConflictDoNothing().returning({ phone: doNotCall.phone });
      if (rows.length) {
        const one = rows.length === 1;
        await tx.insert(auditLog).values({ userId: user.id, action: 'dnc.add', targetType: 'phone', targetId: one ? rows[0]!.phone : null, detail: one ? null : { count: rows.length } });
      }
      return rows.length;
    });
    reply.status(201);
    return { added, already: unique.length - added };
  });

  app.delete('/api/dnc/:phone', async (req) => {
    const user = await requireUser(req, 'admin');
    const { phone } = z.object({ phone: z.string().regex(/^\d{10}$/) }).parse(req.params);
    await db.transaction(async (tx) => {
      const [row] = await tx.delete(doNotCall).where(eq(doNotCall.phone, phone)).returning();
      if (!row) throw new HttpError(404, 'That number is not on the list.');
      // Back in the queue of any campaign that had stopped calling them.
      const client = tx.select({ id: clients.id }).from(clients).where(eq(clients.phone, phone));
      await tx.update(entries).set({ status: 'new', tries: 0, outcomeId: null, outcomeAt: null }).where(and(eq(entries.status, 'dnc'), inArray(entries.clientId, client)));
      await tx.insert(auditLog).values({ userId: user.id, action: 'dnc.remove', targetType: 'phone', targetId: phone, detail: { reason: row.reason } });
    });
    return { ok: true };
  });
}
