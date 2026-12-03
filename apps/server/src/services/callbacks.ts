import { and, desc, eq, isNull, notInArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { callbackSchema } from '@npd/shared';
import type { Db } from '../db';
import { auditLog, campaignEntries as entries, campaigns, clientNotes, clients, doNotCall, outcomes } from '../db/schema';
import { HttpError } from '../http';
import { release, withClaimLock, type Tx } from './queue';
import { loadSettings } from './settings';
import { shareOutcome } from './sharing';

/** Holds callbacks for people who aren't in any other list. */
const OWN_LIST = 'Callbacks';

async function ownList(tx: Tx, userId: string, maxTries: number) {
  const [found] = await tx.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.name, OWN_LIST), isNull(campaigns.archivedAt))).limit(1);
  if (found) return found.id;
  const [made] = await tx.insert(campaigns).values({ name: OWN_LIST, maxTries, createdBy: userId }).returning();
  await tx.insert(auditLog).values({ userId, action: 'campaign.create', targetType: 'campaign', targetId: made!.id, detail: { name: OWN_LIST } });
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
    const [entry] = await tx.select({ id: entries.id, campaignId: entries.campaignId, outcomeAt: entries.outcomeAt }).from(entries).innerJoin(campaigns, eq(campaigns.id, entries.campaignId))
      .where(and(eq(entries.clientId, clientId), isNull(campaigns.archivedAt), input.entryId ? eq(entries.id, input.entryId) : notInArray(entries.status, ['converted', 'dnc'])))
      .orderBy(desc(campaigns.createdAt)).limit(1);
    const [outcome] = await tx.select({ id: outcomes.id }).from(outcomes).where(and(eq(outcomes.needsCallbackTime, true), eq(outcomes.active, true))).orderBy(outcomes.sortOrder).limit(1);
    const callback = {
      status: 'callback' as const, tries: 0, callbackAt, callbackBy: userId, callbackNote: input.notes || null, outcomeId: outcome?.id ?? null, outcomeAt: now,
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
