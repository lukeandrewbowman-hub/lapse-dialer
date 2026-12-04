import { and, asc, eq, gt, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { nextTryNumber, pickNext, pickPrevious, withinCallingHours, type NextResult, type QueueItem, type QueuePick, type Sort } from '@npd/shared';
import type { Db } from '../db';
import { calls, campaignEntries as entries, campaigns, clients, doNotCall, entryPolicies, outcomes, users } from '../db/schema';
import { HttpError } from '../http';
import { loadSettings } from './settings';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const fullName = (c: { firstName: string | null; lastName: string | null }) =>
  [c.firstName, c.lastName].filter(Boolean).join(' ') || 'Client';

/**
 * Runs while holding the one claiming lock, so two agents can never be handed the same client,
 * even when that client sits in two campaigns. Each claim takes milliseconds.
 */
export function withClaimLock<T>(db: Db, work: (tx: Tx) => Promise<T>) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('npd.claim'))`);
    return work(tx);
  });
}

/** Clients (not just entries) that some other agent holds right now, with that agent's name. */
export async function heldByOthers(db: Db | Tx, userId: string, now: Date) {
  const rows = await db
    .select({ clientId: entries.clientId, by: users.name })
    .from(entries)
    .innerJoin(users, eq(users.id, entries.claimedBy))
    .where(and(isNotNull(entries.claimedBy), ne(entries.claimedBy, userId), gt(entries.claimedUntil, now)));
  return new Map(rows.map((r) => [r.clientId, r.by]));
}

export async function listQueue(db: Db | Tx, campaignId: string, sort: Sort, userId: string, now = new Date()) {
  const lapse = sql<string | null>`(select min(${entryPolicies.lapseDate}) from ${entryPolicies} where ${entryPolicies.entryId} = ${entries.id})`;
  const rows = await db
    .select({
      entry: entries,
      client: clients,
      outcome: outcomes.name,
      dnc: sql<boolean>`${doNotCall.phone} is not null`,
      lapseDate: lapse,
      paidTo: sql<string | null>`(select min(${entryPolicies.paidTo}) from ${entryPolicies} where ${entryPolicies.entryId} = ${entries.id})`,
    })
    .from(entries)
    .innerJoin(clients, eq(clients.id, entries.clientId))
    .leftJoin(outcomes, eq(outcomes.id, entries.outcomeId))
    .leftJoin(doNotCall, eq(doNotCall.phone, clients.phone))
    .where(eq(entries.campaignId, campaignId))
    .orderBy(...(sort === 'urgent' ? [sql`${lapse} asc nulls last`, asc(entries.position)] : [asc(entries.position)]));
  const held = await heldByOthers(db, userId, now);
  return rows.map((r) => ({ ...r, claimedBy: held.get(r.client.id) ?? null }));
}

/** The last moment a date can hold. */
const NEVER = new Date(8.64e15);
const toItem = (r: Awaited<ReturnType<typeof listQueue>>[number]): QueueItem => ({
  id: r.entry.id, status: r.entry.status, tries: r.entry.tries, callbackAt: r.entry.callbackAt, dnc: r.dnc, claimedBy: r.claimedBy,
});

export async function queueEntries(db: Db, campaignId: string, sort: Sort, userId: string, since: Date) {
  const rows = await listQueue(db, campaignId, sort, userId);
  const ids = rows.map((r) => r.entry.id);
  if (!ids.length) return [];
  const [policies, dials] = await Promise.all([
    db.select({ entryId: entryPolicies.entryId, kind: entryPolicies.productKind, code: entryPolicies.productCode })
      .from(entryPolicies).where(inArray(entryPolicies.entryId, ids)),
    db.select({
      clientId: calls.clientId,
      all: sql<number>`count(*)::int`,
      today: sql<number>`(count(*) filter (where ${calls.startedAt} >= ${since.toISOString()}))::int`,
    }).from(calls).where(and(eq(calls.direction, 'out'), inArray(calls.clientId, rows.map((r) => r.client.id)))).groupBy(calls.clientId),
  ]);
  const kinds = new Map<string, Set<string>>();
  for (const p of policies) {
    const label = p.kind || p.code;
    if (label) kinds.set(p.entryId, (kinds.get(p.entryId) ?? new Set()).add(label));
  }
  const byClient = new Map(dials.map((d) => [d.clientId, d]));
  return rows.map((r) => ({
    id: r.entry.id, clientId: r.client.id, name: fullName(r.client), phone: r.client.phone, timezone: r.client.timezone,
    status: r.entry.status, tries: r.entry.tries, outcome: r.outcome,
    callbackAt: r.entry.callbackAt?.toISOString() ?? null, dnc: r.dnc, claimedBy: r.claimedBy,
    kinds: [...(kinds.get(r.entry.id) ?? [])], lapseDate: r.lapseDate, paidTo: r.paidTo,
    dials: byClient.get(r.client.id)?.all ?? 0, today: byClient.get(r.client.id)?.today ?? 0,
  }));
}

/** How many times this agent calls each client: their own choice, or else the campaign's. */
export async function triesFor(db: Db | Tx, userId: string | null, campaignTries: number) {
  const [user] = userId ? await db.select({ own: users.maxTries }).from(users).where(eq(users.id, userId)) : [];
  return user?.own ?? campaignTries;
}

/** An agent holds one client at a time. */
export async function claim(tx: Tx, entryId: string, userId: string, minutes: number, now: Date) {
  await tx.update(entries).set({ claimedBy: null, claimedUntil: null }).where(and(eq(entries.claimedBy, userId), ne(entries.id, entryId)));
  await tx.update(entries).set({ claimedBy: userId, claimedUntil: new Date(now.getTime() + minutes * 60_000) }).where(eq(entries.id, entryId));
}

export const release = (db: Db | Tx, entryId: string, userId: string) =>
  db.update(entries).set({ claimedBy: null, claimedUntil: null }).where(and(eq(entries.id, entryId), eq(entries.claimedBy, userId)));

export async function takeFromQueue(
  db: Db,
  campaignId: string,
  userId: string,
  sort: Sort,
  timeZone: string | undefined,
  how: { startEntryId?: string; afterEntryId?: string } | { beforeEntryId: string },
): Promise<NextResult> {
  const rules = await loadSettings(db);
  return withClaimLock(db, async (tx) => {
    const [campaign] = await tx.select().from(campaigns).where(eq(campaigns.id, campaignId));
    if (!campaign) throw new HttpError(404, 'No such campaign.');
    const maxTries = await triesFor(tx, userId, campaign.maxTries);
    const now = new Date();
    const rows = await listQueue(tx, campaignId, sort, userId, now);
    // A callback waits for the agent it is for, as long as they work here.
    const team = new Set((await tx.select({ id: users.id }).from(users).where(and(eq(users.active, true), ne(users.id, userId)))).map((u) => u.id));
    const items = rows.map((r) => {
      const zone = r.client.timezone ?? timeZone;
      const theirs = r.entry.status === 'callback' && !!r.entry.callbackBy && team.has(r.entry.callbackBy);
      return { ...toItem(r), ...(theirs && { callbackAt: NEVER }), resting: !!zone && !withinCallingHours(zone, now, rules.callingHours) };
    });
    const picked: QueuePick = 'beforeEntryId' in how
      ? pickPrevious(items, how.beforeEntryId)
      : pickNext(items, { maxTries, now, startId: how.startEntryId, afterId: how.afterEntryId });
    if (picked.kind === 'end') return picked;
    const row = rows.find((r) => r.entry.id === picked.item.id)!;
    const who = { entryId: row.entry.id, name: fullName(row.client) };
    if (picked.kind === 'busy') return { kind: 'busy', ...who, by: picked.by };
    if (picked.kind === 'blocked') return { kind: 'blocked', ...who };
    await claim(tx, row.entry.id, userId, rules.claimMinutes, now);
    const tryNo = picked.callback || 'beforeEntryId' in how ? 1 : nextTryNumber(row.entry, rules.streakMinutes, now);
    return { kind: 'client', target: { ...who, phone: row.client.phone, tryNo, callback: picked.callback, timezone: row.client.timezone } };
  });
}
