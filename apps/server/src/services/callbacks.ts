import { and, desc, eq, gt, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { CALLBACK_LIST, CALLBACK_MINUTES, type callbackEditSchema, type callbackSchema } from '@npd/shared';
import type { Db } from '../db';
import { auditLog, calls, campaignEntries as entries, campaigns, clientNotes, clients, doNotCall, outcomes, users } from '../db/schema';
import { HttpError } from '../http';
import { firstAndLast } from './people';
import { fullName, release, withClaimLock, type Tx } from './queue';
import { loadSettings } from './settings';
import { shareOutcome } from './sharing';

/** Who a callback is for. When that is a teammate, the note says who spoke to the client. */
export async function callbackFor(tx: Tx, userId: string, other: string | undefined, notes: string) {
  if (!other || other === userId) return { callbackBy: userId, callbackNote: notes || null };
  const people = await tx.select({ id: users.id, name: users.name, active: users.active }).from(users).where(inArray(users.id, [userId, other]));
  if (!people.find((p) => p.id === other)?.active) throw new HttpError(400, 'Pick who the callback is for.');
  return { callbackBy: other, callbackNote: [`From ${people.find((p) => p.id === userId)?.name}`, notes].filter(Boolean).join(': ') };
}

/** An agent can only call one person at a time. The same person's earlier callback is being replaced, so it doesn't count. */
export async function keepFree(tx: Tx, userId: string, at: Date, clientId: string | null) {
  const [me] = clientId ? await tx.select().from(clients).where(eq(clients.id, clientId)) : [];
  const name = me && firstAndLast(fullName(me));
  const near = await tx.select({ id: clients.id, firstName: clients.firstName, lastName: clients.lastName }).from(entries)
    .innerJoin(clients, eq(clients.id, entries.clientId)).innerJoin(campaigns, eq(campaigns.id, entries.campaignId)).leftJoin(doNotCall, eq(doNotCall.phone, clients.phone))
    .where(and(
      eq(entries.status, 'callback'), eq(entries.callbackBy, userId), isNull(campaigns.archivedAt), isNull(doNotCall.phone),
      gt(entries.callbackAt, new Date(at.getTime() - CALLBACK_MINUTES * 60_000)), lt(entries.callbackAt, new Date(at.getTime() + CALLBACK_MINUTES * 60_000)),
    ));
  const other = near.find((c) => c.id !== clientId && !(name && firstAndLast(fullName(c)) === name));
  if (other) throw new HttpError(409, `There is already a callback with ${fullName(other)} around then. Pick another time.`);
}

/** Changes a callback that is still waiting, in every campaign that lists it. It stays with its agent unless another is picked. */
export async function editCallback(db: Db, userId: string, entryId: string, { callbackAt, callbackFor: other, notes }: z.output<typeof callbackEditSchema>) {
  const at = new Date(callbackAt);
  if (at.getTime() < Date.now() - 60_000) throw new HttpError(400, 'Pick a callback time in the future.');
  return db.transaction(async (tx) => {
    const [entry] = await tx.select().from(entries).where(and(eq(entries.id, entryId), eq(entries.status, 'callback'))).for('update');
    if (!entry) throw new HttpError(404, 'That callback is no longer waiting.');
    // Before we kept who agreed a callback, it was the last caller.
    const [last] = entry.callbackBy ? [] : await tx.select({ userId: calls.userId }).from(calls).where(eq(calls.entryId, entryId)).orderBy(desc(calls.startedAt)).limit(1);
    const owner = entry.callbackBy ?? last?.userId ?? userId;
    const callbackBy = other && other !== owner ? (await callbackFor(tx, userId, other, notes)).callbackBy : owner;
    await keepFree(tx, callbackBy, at, entry.clientId);
    await tx.update(entries).set({ callbackAt: at, callbackBy, callbackNote: notes || null }).where(everyCopy(entry));
    return { ok: true };
  });
}

/** The same callback in every campaign that lists it. */
const everyCopy = (e: typeof entries.$inferSelect) =>
  or(eq(entries.id, e.id), e.outcomeAt && e.callbackAt ? and(eq(entries.status, 'callback'), eq(entries.outcomeAt, e.outcomeAt), eq(entries.callbackAt, e.callbackAt)) : undefined);

/** The client goes back among those to call, or off the list when it only had the callback. */
export async function deleteCallback(db: Db, userId: string, entryId: string) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ entry: entries, phone: clients.phone }).from(entries).innerJoin(clients, eq(clients.id, entries.clientId))
      .where(and(eq(entries.id, entryId), eq(entries.status, 'callback'))).for('update', { of: entries });
    if (!row) throw new HttpError(404, 'That callback is no longer waiting.');
    const freed = await tx.update(entries).set({ status: 'new', tries: 0, callbackAt: null, callbackBy: null, callbackNote: null, outcomeId: null, outcomeAt: null })
      .where(everyCopy(row.entry)).returning({ id: entries.id });
    await tx.delete(entries).where(and(
      inArray(entries.id, freed.map((e) => e.id)), inArray(entries.campaignId, tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.name, CALLBACK_LIST))),
    ));
    await tx.insert(auditLog).values({ userId, action: 'callback.delete', targetType: 'phone', targetId: row.phone, detail: { at: row.entry.callbackAt } });
    return { ok: true };
  });
}

async function ownList(tx: Tx, userId: string, maxTries: number) {
  const [found] = await tx.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.name, CALLBACK_LIST), isNull(campaigns.archivedAt))).limit(1);
  if (found) return found.id;
  const [made] = await tx.insert(campaigns).values({ name: CALLBACK_LIST, maxTries, createdBy: userId }).returning();
  await tx.insert(auditLog).values({ userId, action: 'campaign.create', targetType: 'campaign', targetId: made!.id, detail: { name: CALLBACK_LIST } });
  return made!.id;
}

/** Schedules a callback without a call. It goes on the client's place in their newest list, or in a list of its own. */
export async function scheduleCallback(db: Db, userId: string, input: z.output<typeof callbackSchema>) {
  const callbackAt = new Date(input.callbackAt);
  const now = new Date();
  if (callbackAt.getTime() < now.getTime() - 60_000) throw new HttpError(400, 'Pick a callback time in the future.');
  const { maxTries } = await loadSettings(db);
  // The lock keeps two agents from each making the list.
  return withClaimLock(db, async (tx) => {
    if ((await tx.select().from(doNotCall).where(eq(doNotCall.phone, input.phone))).length) throw new HttpError(409, 'That number is on the Do Not Call list.');
    const [firstName, ...rest] = input.name.split(/\s+/);
    const [client] = await tx.insert(clients).values({ phone: input.phone, firstName: firstName || null, lastName: rest.join(' ') || null })
      .onConflictDoUpdate({ target: clients.phone, set: { firstName: sql`coalesce(clients.first_name, excluded.first_name)`, lastName: sql`coalesce(clients.last_name, excluded.last_name)` } })
      .returning({ id: clients.id });
    const clientId = client!.id;
    const whose = await callbackFor(tx, userId, input.callbackFor, input.notes);
    await keepFree(tx, whose.callbackBy, callbackAt, clientId);
    const [entry] = await tx.select({ id: entries.id, campaignId: entries.campaignId, outcomeAt: entries.outcomeAt }).from(entries).innerJoin(campaigns, eq(campaigns.id, entries.campaignId))
      .where(and(eq(entries.clientId, clientId), isNull(campaigns.archivedAt), input.entryId ? eq(entries.id, input.entryId) : notInArray(entries.status, ['converted', 'dnc'])))
      .orderBy(desc(campaigns.createdAt)).limit(1);
    const [outcome] = await tx.select({ id: outcomes.id }).from(outcomes).where(and(eq(outcomes.needsCallbackTime, true), eq(outcomes.active, true))).orderBy(outcomes.sortOrder).limit(1);
    const callback = {
      status: 'callback' as const, tries: 0, callbackAt, ...whose, outcomeId: outcome?.id ?? null, outcomeAt: now,
    };
    let place = entry;
    if (place) await tx.update(entries).set(callback).where(eq(entries.id, place.id));
    else {
      const campaignId = await ownList(tx, userId, maxTries);
      const [{ last }] = (await tx.select({ last: sql<number>`coalesce(max(${entries.position}), 0)::int` }).from(entries).where(eq(entries.campaignId, campaignId))) as [{ last: number }];
      [place] = await tx.insert(entries).values({ campaignId, clientId, position: last + 1, ...callback })
        .onConflictDoUpdate({ target: [entries.campaignId, entries.clientId], set: callback }).returning({ id: entries.id, campaignId: entries.campaignId, outcomeAt: entries.outcomeAt });
    }
    await shareOutcome(tx, userId, { ...place!, clientId }, { name: '', isFinal: true, movesTo: null }, callback);
    await release(tx, place!.id, userId);
    if (input.notes) await tx.insert(clientNotes).values({ clientId, userId, body: input.notes });
    return { entryId: place!.id, campaignId: place!.campaignId };
  });
}
