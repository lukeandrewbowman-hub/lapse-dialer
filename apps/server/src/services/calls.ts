import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  afterCall, applyOutcome, ASK_AFTER_SECONDS, hasRole, hourLabel, nextTryNumber, timeIn, withinCallingHours,
  type CallState, type endCallSchema, type EndCallResult, type OutcomeResult, type clientOutcomeSchema, type outcomeSchema, type startCallSchema, type StartCallResult, type User,
} from '@npd/shared';
import type { Db } from '../db';
import { auditLog, calls, campaignEntries as entries, campaigns, clientNotes, clients, doNotCall, outcomeLog, outcomes } from '../db/schema';
import { HttpError } from '../http';
import { callbackFor, keepFree, scheduleCallback } from './callbacks';
import type { Ctm } from './ctm';
import type { Listener } from './listener';
import { claim, heldByOthers, release, triesFor, tryWindow, withClaimLock, type Tx } from './queue';
import { priced } from './savings';
import { loadSettings } from './settings';
import { shareOutcome } from './sharing';

const DNC_MESSAGE = 'That number is on the Do Not Call list.';

export async function startCall(db: Db, userId: string, input: z.output<typeof startCallSchema>): Promise<StartCallResult> {
  const rules = await loadSettings(db);
  const blocked = async (tx: Db | Tx, phone: string) => (await tx.select().from(doNotCall).where(eq(doNotCall.phone, phone))).length > 0;

  if (input.source === 'softphone') {
    if (await blocked(db, input.phone)) return { ok: false, reason: 'dnc', message: DNC_MESSAGE };
    const [client] = await db.select({ id: clients.id }).from(clients).where(eq(clients.phone, input.phone));
    const [call] = await db.insert(calls).values({ clientId: client?.id, userId, direction: 'out', toNumber: input.phone, source: 'softphone' }).returning();
    return { ok: true, callId: call!.id, tryNo: 1, maxTries: 1 };
  }

  if (input.source === 'inbound') {
    const [client] = await db.select({ id: clients.id }).from(clients).where(eq(clients.phone, input.phone));
    const [call] = await db.insert(calls).values({ clientId: client?.id, userId, direction: 'in', fromNumber: input.phone, source: 'inbound' }).returning();
    return { ok: true, callId: call!.id, tryNo: 1, maxTries: 1 };
  }

  return withClaimLock(db, async (tx) => {
    const now = new Date();
    const [row] = await tx
      .select({ entry: entries, client: clients, maxTries: campaigns.maxTries })
      .from(entries)
      .innerJoin(clients, eq(clients.id, entries.clientId))
      .innerJoin(campaigns, eq(campaigns.id, entries.campaignId))
      .where(eq(entries.id, input.entryId));
    if (!row) throw new HttpError(404, 'That client is no longer in the list.');
    const { entry, client } = row;
    if (entry.status === 'dnc' || (await blocked(tx, client.phone))) return { ok: false, reason: 'dnc', message: DNC_MESSAGE } as const;
    const other = (await heldByOthers(tx, userId, now)).get(client.id);
    if (other) return { ok: false, reason: 'busy', message: `${other} is calling this client.` } as const;
    // The client's own time zone when we know it; until then, the agent's.
    const zone = client.timezone ?? input.timeZone;
    if (!withinCallingHours(zone, now, rules.callingHours)) {
      const { start, end } = rules.callingHours;
      return { ok: false, reason: 'hours', message: `It's ${timeIn(zone, now)} for this client. Calls are allowed ${hourLabel(start)}–${hourLabel(end)} their time.` } as const;
    }
    const tryNo = nextTryNumber(entry, tryWindow(rules), now);
    await claim(tx, entry.id, userId, rules.claimMinutes, now);
    await tx.update(entries).set({
      status: 'in_progress', tries: tryNo, lastDialedAt: now, callbackAt: null,
      streakStartedAt: tryNo === 1 ? now : entry.streakStartedAt,
    }).where(eq(entries.id, entry.id));
    const [call] = await tx.insert(calls).values({ entryId: entry.id, clientId: client.id, userId, direction: 'out', toNumber: client.phone, source: 'dialer', startedAt: now }).returning();
    return { ok: true, callId: call!.id, tryNo, maxTries: Math.max(tryNo, await triesFor(tx, userId, row.maxTries)) } as const;
  });
}

async function ownCall(db: Db, callId: string, userId: string) {
  const [call] = await db.select().from(calls).where(and(eq(calls.id, callId), eq(calls.userId, userId)));
  if (!call) throw new HttpError(404, 'No such call.');
  return call;
}

/** Sets the queue status that follows from talk time, unless an outcome has already decided it. */
async function settle(db: Db, call: typeof calls.$inferSelect, talkSeconds: number) {
  const rules = await loadSettings(db);
  const none = afterCall(talkSeconds, 1, 1, rules.answeredTalkSeconds);
  if (!call.entryId || call.outcomeId) return { answered: none.answered, lastTry: false };
  const [row] = await db.select({ entry: entries, maxTries: campaigns.maxTries }).from(entries)
    .innerJoin(campaigns, eq(campaigns.id, entries.campaignId)).where(eq(entries.id, call.entryId));
  if (!row) return { answered: none.answered, lastTry: false };
  const own = await triesFor(db, call.userId, row.maxTries);
  // An agent who makes fewer tries than the campaign allows leaves the rest to their teammates.
  const result = afterCall(talkSeconds, row.entry.tries, Math.max(own, row.maxTries), rules.answeredTalkSeconds);
  // Only the latest dial of a client may move it, and never once someone has decided its outcome.
  const latest = row.entry.lastDialedAt?.getTime() === call.startedAt.getTime();
  const undecided = !row.entry.outcomeAt || row.entry.outcomeAt < call.startedAt;
  if (latest && undecided && ['in_progress', 'answered', 'done'].includes(row.entry.status)) {
    await db.update(entries).set({ status: result.status }).where(eq(entries.id, row.entry.id));
  }
  return { answered: result.answered, lastTry: row.entry.tries >= own };
}

/** `listens`: short calls get their outcome from the recording, so the agent isn't asked. */
export async function endCall(db: Db, userId: string, callId: string, input: z.output<typeof endCallSchema>, listens: boolean): Promise<EndCallResult> {
  const call = await ownCall(db, callId, userId);
  const talkSeconds = input.voicemail ? 0 : call.ctmCallId ? (call.talkSeconds ?? 0) : input.talkSeconds;
  const now = new Date();
  const rules = await loadSettings(db);
  await db.update(calls).set({
    endedAt: call.endedAt ?? now,
    talkSeconds,
    answeredAt: talkSeconds >= rules.answeredTalkSeconds ? new Date(now.getTime() - talkSeconds * 1000) : null,
  }).where(eq(calls.id, callId));
  const result = await settle(db, call, talkSeconds);
  // With an outcome on the call, CTM's talk time can't turn the greeting into an answered call later.
  if (input.voicemail && !result.lastTry) {
    await db.update(calls).set({ outcomeId: sql`(select id from ${outcomes} where ${outcomes.autoSave} limit 1)` }).where(eq(calls.id, callId));
  }
  const auto = listens && !!call.entryId && !call.outcomeId && !input.ask && !input.movedOn && talkSeconds < ASK_AFTER_SECONDS && (result.answered || result.lastTry);
  if (auto && !result.answered) {
    // Stands unless the recording says otherwise.
    const [noAnswer] = await db.select({ id: outcomes.id }).from(outcomes).where(eq(outcomes.autoSave, true));
    if (noAnswer) await decide(db, userId, call, { outcomeId: noAnswer.id, notes: '', payments: [], policies: [] });
  }
  if ((input.movedOn || auto) && call.entryId) await release(db, call.entryId, userId);
  return { ...result, talkSeconds, auto };
}

export async function callState(db: Db, userId: string, callId: string): Promise<CallState> {
  const call = await ownCall(db, callId, userId);
  const rules = await loadSettings(db);
  return { talkSeconds: call.talkSeconds, answered: (call.talkSeconds ?? 0) >= rules.answeredTalkSeconds, synced: call.ctmCallId !== null };
}

/** Replaces the time measured in the page with CTM's own. False means CTM hasn't logged the call yet. */
export async function syncTalkTime(db: Db, ctm: Ctm, callId: string): Promise<boolean> {
  const [call] = await db.select().from(calls).where(eq(calls.id, callId));
  const number = call?.direction === 'in' ? call.fromNumber : call?.toNumber;
  if (!call || call.ctmCallId || !number) return true;
  const found = await ctm.findTalkTime(number, call.startedAt);
  if (!found) return false;
  const taken = await db.select({ id: calls.id }).from(calls).where(eq(calls.ctmCallId, found.ctmCallId));
  if (taken.length) return false;
  await db.update(calls).set({ ctmCallId: found.ctmCallId, talkSeconds: found.talkSeconds }).where(and(eq(calls.id, callId), isNull(calls.ctmCallId)));
  await settle(db, call, found.talkSeconds);
  return true;
}

/** The call, if it is still the client's latest and nobody has picked an outcome since. */
async function undecided(db: Db, callId: string) {
  const [row] = await db.select({ call: calls, entry: entries, unanswered: outcomes.autoSave }).from(calls)
    .innerJoin(entries, eq(entries.id, calls.entryId)).leftJoin(outcomes, eq(outcomes.id, entries.outcomeId)).where(eq(calls.id, callId));
  if (!row || !['in_progress', 'answered', 'done'].includes(row.entry.status)) return null;
  const { call, entry } = row;
  if (entry.lastDialedAt?.getTime() !== call.startedAt.getTime()) return null;
  return !entry.outcomeAt || entry.outcomeAt < call.startedAt || row.unanswered ? call : null;
}

/** Picks a short call's outcome from its recording. False means CTM has no recording yet. */
export async function hearOutcome(db: Db, ctm: Ctm, listener: Listener, callId: string): Promise<boolean> {
  const call = await undecided(db, callId);
  if (!call?.ctmCallId) return true;
  const recording = await ctm.recording(call.ctmCallId);
  if (!recording) return false;
  // A callback needs a time, which only the agent knows.
  const choices = await db.select({ id: outcomes.id, name: outcomes.name }).from(outcomes)
    .where(and(eq(outcomes.active, true), eq(outcomes.needsCallbackTime, false))).orderBy(asc(outcomes.sortOrder));
  const choice = choices[(await listener.outcome(recording, choices.map((o) => o.name))) - 1];
  // Listening takes a few seconds, in which the agent may have picked one.
  const still = choice && (await undecided(db, callId));
  if (still?.userId) await decide(db, still.userId, still, { outcomeId: choice!.id, notes: '', payments: [], policies: [] });
  return true;
}

type Outcome = z.output<typeof outcomeSchema>;
type Called = Pick<typeof calls.$inferSelect, 'entryId' | 'clientId' | 'direction' | 'fromNumber' | 'toNumber' | 'notes'> & { id: string | null };

export const saveOutcome = async (db: Db, userId: string, callId: string, input: Outcome) => decide(db, userId, await ownCall(db, callId, userId), input);

/** This agent's last call with someone: from their place in a list, or from anywhere in the past day. */
async function lastCall(db: Db, userId: string, phone: string, entryId?: string) {
  const lately = and(or(eq(calls.toNumber, phone), eq(calls.fromNumber, phone)), gt(calls.startedAt, new Date(Date.now() - 864e5)));
  const [last] = await db.select().from(calls)
    .where(and(eq(calls.userId, userId), entryId ? or(eq(calls.entryId, entryId), lately) : lately)).orderBy(desc(calls.startedAt)).limit(1);
  return last ?? { id: null, direction: 'out' as const, fromNumber: null, toNumber: phone, notes: null };
}

/** An outcome for a number: on the callback it settles, or else the client's newest list. People in no list only get it on their call. */
export async function setClientOutcome(db: Db, userId: string, phone: string, { name, ...input }: z.output<typeof clientOutcomeSchema>): Promise<OutcomeResult> {
  if ((await db.select().from(doNotCall).where(eq(doNotCall.phone, phone))).length) throw new HttpError(409, DNC_MESSAGE);
  const [entry] = await db.select({ id: entries.id }).from(entries)
    .innerJoin(clients, eq(clients.id, entries.clientId)).innerJoin(campaigns, eq(campaigns.id, entries.campaignId))
    .where(and(eq(clients.phone, phone), isNull(campaigns.archivedAt)))
    .orderBy(desc(sql`${entries.status} = 'callback'`), asc(entries.callbackAt), desc(campaigns.createdAt)).limit(1);
  if (entry) return setOutcome(db, userId, entry.id, input);
  const [outcome] = await db.select().from(outcomes).where(eq(outcomes.id, input.outcomeId));
  if (outcome?.needsCallbackTime && input.callbackAt) {
    const { entryId } = await scheduleCallback(db, userId, { name, phone, callbackAt: input.callbackAt, callbackFor: input.callbackFor, notes: '' });
    return setOutcome(db, userId, entryId, input);
  }
  return decide(db, userId, { ...(await lastCall(db, userId, phone)), entryId: null, clientId: await clientFor(db, phone, name) }, input);
}

async function clientFor(db: Db, phone: string, name = '') {
  const [firstName, ...rest] = name.split(/\s+/);
  await db.insert(clients).values({ phone, firstName: firstName || null, lastName: rest.join(' ') || null }).onConflictDoNothing();
  const [client] = await db.select({ id: clients.id }).from(clients).where(eq(clients.phone, phone));
  return client!.id;
}

/**
 * Corrects an outcome, however old. The result stays with its agent and its day. `id` is the result's or the call's.
 * The client's place in the list only follows if nothing has happened there since.
 */
export async function editOutcome(db: Db, user: User, id: string, input: Outcome): Promise<OutcomeResult> {
  const [log] = await db.select().from(outcomeLog).where(or(eq(outcomeLog.id, id), eq(outcomeLog.callId, id))).orderBy(desc(outcomeLog.at)).limit(1);
  const callId = log ? log.callId : id;
  const [call] = callId ? await db.select().from(calls).where(eq(calls.id, callId)) : [];
  const owner = log?.userId ?? call?.userId;
  const at = log?.at ?? call?.endedAt ?? call?.startedAt;
  if (!owner || !at) throw new HttpError(404, 'That outcome is no longer listed.');
  if (owner !== user.id && !hasRole(user.role, 'manager')) throw new HttpError(403, "Only a manager can change someone else's outcome.");
  const number = call && (call.direction === 'in' ? call.fromNumber : call.toNumber);
  const clientId = log?.clientId ?? call?.clientId ?? (number ? await clientFor(db, number) : null);
  if (!clientId) throw new HttpError(404, 'That outcome is no longer listed.');
  const [client] = await db.select({ phone: clients.phone, dnc: doNotCall.phone }).from(clients).leftJoin(doNotCall, eq(doNotCall.phone, clients.phone)).where(eq(clients.id, clientId));
  if (client?.dnc) throw new HttpError(409, `${DNC_MESSAGE} An admin has to take it off first.`);
  const place = log?.campaignId ? and(eq(entries.campaignId, log.campaignId), eq(entries.clientId, clientId)) : call?.entryId ? eq(entries.id, call.entryId) : undefined;
  const [entry] = place ? await db.select().from(entries).where(place) : [];
  const started = call?.startedAt ?? at;
  const current = entry && (!entry.lastDialedAt || entry.lastDialedAt <= started || entry.lastDialedAt <= at)
    && (!entry.outcomeAt || entry.outcomeAt < started || entry.outcomeId === (log?.outcomeId ?? call?.outcomeId));
  const called = call ?? { id: null, direction: 'out' as const, fromNumber: null, toNumber: client!.phone, notes: null };
  return decide(db, owner, { ...called, entryId: current ? entry.id : null, clientId }, input, { by: user.id, at, log, campaignId: entry?.campaignId });
}

/** Takes back a result saved by mistake. Wherever it finished the client, they can be called again. */
export async function deleteOutcome(db: Db, user: User, id: string) {
  return db.transaction(async (tx) => {
    const [log] = await tx.select().from(outcomeLog).where(eq(outcomeLog.id, id));
    if (!log) throw new HttpError(404, 'That outcome is no longer listed.');
    if (log.userId !== user.id && !hasRole(user.role, 'manager')) throw new HttpError(403, "Only a manager can delete someone else's outcome.");
    await tx.delete(outcomeLog).where(eq(outcomeLog.id, id));
    if (log.callId) await tx.update(calls).set({ outcomeId: null }).where(eq(calls.id, log.callId));
    await tx.update(entries).set({ status: 'new', tries: 0, outcomeId: null, outcomeAt: null })
      .where(and(eq(entries.clientId, log.clientId), eq(entries.outcomeId, log.outcomeId), inArray(entries.status, ['converted', 'answered', 'done'])));
    const [client] = await tx.select({ phone: clients.phone }).from(clients).where(eq(clients.id, log.clientId));
    const [outcome] = await tx.select({ name: outcomes.name }).from(outcomes).where(eq(outcomes.id, log.outcomeId));
    await tx.insert(auditLog).values({ userId: user.id, action: 'result.delete', targetType: 'phone', targetId: client!.phone, detail: { name: outcome!.name } });
    return { ok: true };
  });
}

/** An outcome set from the list, without calling. It also goes on this agent's last call to the client, if there was one. */
export async function setOutcome(db: Db, userId: string, entryId: string, input: Outcome): Promise<OutcomeResult> {
  const [row] = await db.select({ clientId: clients.id, phone: clients.phone, dnc: doNotCall.phone }).from(entries)
    .innerJoin(clients, eq(clients.id, entries.clientId)).leftJoin(doNotCall, eq(doNotCall.phone, clients.phone)).where(eq(entries.id, entryId));
  if (!row) throw new HttpError(404, 'That client is no longer in the list.');
  if (row.dnc) throw new HttpError(409, DNC_MESSAGE);
  return decide(db, userId, { ...(await lastCall(db, userId, row.phone, entryId)), entryId, clientId: row.clientId }, input);
}

interface Correction {
  by: string;
  at: Date;
  log?: typeof outcomeLog.$inferSelect;
  campaignId?: string;
}

async function decide(db: Db, userId: string, call: Called, input: Outcome, edit?: Correction): Promise<OutcomeResult> {
  const [outcome] = await db.select().from(outcomes).where(and(eq(outcomes.id, input.outcomeId), eq(outcomes.active, true)));
  if (!outcome) throw new HttpError(400, 'Pick an outcome.');
  const now = new Date();
  const callbackAt = outcome.needsCallbackTime && input.callbackAt ? new Date(input.callbackAt) : null;
  if (outcome.needsCallbackTime && (!callbackAt || callbackAt.getTime() < now.getTime() - 60_000)) {
    throw new HttpError(400, 'Pick a callback time in the future.');
  }
  return db.transaction(async (tx) => {
    const callback = callbackAt ? await callbackFor(tx, userId, input.callbackFor, input.notes) : { callbackBy: null, callbackNote: null };
    if (callbackAt && callback.callbackBy) await keepFree(tx, callback.callbackBy, callbackAt, call.clientId);
    if (call.id) await tx.update(calls).set({ outcomeId: outcome.id, notes: input.notes || call.notes }).where(eq(calls.id, call.id));
    if (input.notes && call.clientId) await tx.insert(clientNotes).values({ clientId: call.clientId, userId: edit?.by ?? userId, body: input.notes });
    if (call.clientId) {
      if (input.state) await tx.update(clients).set({ state: input.state }).where(eq(clients.id, call.clientId));
      // Changing an outcome within a day corrects it; later, it is a new result unless it is being edited.
      if (edit?.log) await tx.delete(outcomeLog).where(eq(outcomeLog.id, edit.log.id));
      else if (!edit) await tx.delete(outcomeLog).where(and(
        eq(outcomeLog.userId, userId), eq(outcomeLog.clientId, call.clientId), gt(outcomeLog.at, new Date(now.getTime() - 864e5)),
        call.id ? eq(outcomeLog.callId, call.id) : isNull(outcomeLog.callId), input.extra ? eq(outcomeLog.outcomeId, outcome.id) : undefined,
      ));
      const [place] = call.entryId ? await tx.select({ campaignId: entries.campaignId }).from(entries).where(eq(entries.id, call.entryId)) : [];
      if (outcome.isFinal) await tx.insert(outcomeLog).values({
        userId, clientId: call.clientId, outcomeId: outcome.id, callId: call.id, campaignId: place?.campaignId ?? edit?.campaignId, at: edit?.at ?? now,
        ...(outcome.needsPaymentDate && { paymentDate: input.payments[0], morePayments: input.payments.slice(1), nextDraft: input.nextDraft, policies: await priced(tx, call.clientId, input.policies) }),
        ...(edit?.log?.outcomeId === outcome.id && { paid: edit.log.paid, paidAt: edit.log.paidAt, nextPaid: input.nextDraft ? edit.log.nextPaid : null }),
      });
    }
    const number = call.direction === 'in' ? call.fromNumber : call.toNumber;
    if (outcome.movesTo === 'dnc' && number) {
      await tx.insert(doNotCall).values({ phone: number, reason: outcome.name, addedBy: userId }).onConflictDoNothing();
      await tx.insert(auditLog).values({ userId, action: 'dnc.add', targetType: 'phone', targetId: number });
    }
    if (!call.entryId) return { action: 'next', movedTo: outcome.movesTo } as const;
    const [row] = await tx.select({ entry: entries, maxTries: campaigns.maxTries }).from(entries)
      .innerJoin(campaigns, eq(campaigns.id, entries.campaignId)).where(eq(entries.id, call.entryId)).for('update', { of: entries });
    if (!row) return { action: 'next', movedTo: outcome.movesTo } as const;
    const own = await triesFor(tx, userId, row.maxTries);
    const { action: queued, ...place } = applyOutcome(outcome, row.entry.tries, Math.max(own, row.maxTries));
    const action = row.entry.tries >= own ? 'next' : queued;
    const set = { ...place, callbackAt, ...callback, outcomeId: outcome.id, outcomeAt: now };
    await tx.update(entries).set(set).where(eq(entries.id, row.entry.id));
    await shareOutcome(tx, userId, row.entry, outcome, set);
    if (action === 'next') await release(tx, row.entry.id, userId);
    return { action, movedTo: outcome.movesTo };
  });
}
