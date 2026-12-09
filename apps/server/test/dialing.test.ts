import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Callback, NextResult, Outcome, QueueEntry, StartCallResult } from '@npd/shared';
import { calls, campaignEntries, clients } from '../src/db/schema';
import { endCall, hearOutcome, syncTalkTime } from '../src/services/calls';
import type { Ctm } from '../src/services/ctm';
import { testServer } from './helpers';

const { t, env, call, user } = testServer({ transcribe: async (sound) => `${sound.type} ${await sound.text()}` });
let manager: { id: string; cookie: string };
let ann: { id: string; cookie: string };
let bob: { id: string; cookie: string };
let campaignId = '';
let outcomes: Outcome[] = [];
const outcome = (name: string) => outcomes.find((o) => o.name === name)!.id;

/** A fixed-offset time zone where it is now about this hour, so the tests pass at any time of day. */
function zoneAt(hour: number) {
  const ahead = (hour - new Date().getUTCHours() + 24) % 24;
  const offset = ahead <= 12 ? ahead : ahead - 24;
  // Etc/GMT signs are reversed: Etc/GMT-5 is five hours ahead of UTC.
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
}
const tz = zoneAt(12);
const nightZone = zoneAt(2);

async function addClient(name: string, phone: string, lapseDate?: string) {
  const res = await call('POST', '/api/entries', { cookie: manager.cookie, body: { campaignId, name, phone, lapseDate } });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}
const next = async (who: { cookie: string }, body: object = {}) =>
  (await call('POST', `/api/campaigns/${campaignId}/next`, { cookie: who.cookie, body })).json() as NextResult;
const dial = async (who: { cookie: string }, entryId: string, timeZone = tz) =>
  (await call('POST', '/api/calls', { cookie: who.cookie, body: { source: 'dialer', entryId, timeZone } })).json() as Extract<StartCallResult, { ok: true }>;
const end = (who: { cookie: string }, callId: string, talkSeconds: number) => call('PATCH', `/api/calls/${callId}`, { cookie: who.cookie, body: { talkSeconds } });
const save = (who: { cookie: string }, callId: string, name: string, extra: object = {}) =>
  call('POST', `/api/calls/${callId}/outcome`, { cookie: who.cookie, body: { outcomeId: outcome(name), ...extra } });
const queue = async () => (await call('GET', `/api/campaigns/${campaignId}/entries`, { cookie: manager.cookie })).json() as QueueEntry[];

beforeAll(async () => {
  manager = await user('mia@example.com', 'manager', 'Mia Manager');
  ann = await user('ann@example.com', 'agent', 'Ann Agent');
  bob = await user('bob@example.com', 'agent', 'Bob Agent');
  outcomes = (await call('GET', '/api/outcomes', { cookie: ann.cookie })).json();
});

describe('campaigns', () => {
  it('lets managers, not agents, create them', async () => {
    expect((await call('POST', '/api/campaigns', { cookie: ann.cookie, body: { name: 'Nope' } })).statusCode).toBe(403);
    const res = await call('POST', '/api/campaigns', { cookie: manager.cookie, body: { name: 'Aetna Dec' } });
    expect(res.statusCode).toBe(201);
    campaignId = res.json().id;
  });

  it('sorts the most urgent lapse first and refuses duplicates', async () => {
    await addClient('Late Lapse', '(555) 201-0003', '2026-12-30');
    await addClient('Soon Lapse', '555-201-0002', '2026-12-05');
    await addClient('No Date', '5552010001');
    await addClient('Fourth Person', '5552010004', '2026-12-31');
    expect((await call('POST', '/api/entries', { cookie: manager.cookie, body: { campaignId, name: 'Dup', phone: '5552010001' } })).statusCode).toBe(409);
    expect((await queue()).map((e) => e.name)).toEqual(['Soon Lapse', 'Late Lapse', 'Fourth Person', 'No Date']);
    const list = (await call('GET', '/api/campaigns', { cookie: ann.cookie })).json();
    expect(list[0]).toMatchObject({ name: 'Aetna Dec', total: 4, toCall: 4 });
  });
});

describe('claiming', () => {
  it('never hands two agents the same client, even when they ask at once', async () => {
    const [a, b] = await Promise.all([next(ann), next(bob)]);
    expect(a.kind).toBe('client');
    expect(b.kind).toBe('client');
    if (a.kind !== 'client' || b.kind !== 'client') return;
    expect(a.target.entryId).not.toBe(b.target.entryId);
    expect((await queue()).filter((e) => e.claimedBy).length).toBe(2);
  });

  it('tells an agent who already has the client', async () => {
    const held = await next(ann);
    if (held.kind !== 'client') throw new Error('expected a client');
    const res = await next(bob, { startEntryId: held.target.entryId });
    expect(res).toMatchObject({ kind: 'busy', by: 'Ann Agent' });
    const blocked = await dial(bob, held.target.entryId);
    expect(blocked).toMatchObject({ ok: false, reason: 'busy' });
  });

  it('frees the client when the agent releases it', async () => {
    const mine = (await t.database.db.select().from(campaignEntries).where(eq(campaignEntries.claimedBy, ann.id)))[0]!;
    await call('POST', `/api/entries/${mine.id}/release`, { cookie: ann.cookie, body: {} });
    expect(await next(bob, { startEntryId: mine.id })).toMatchObject({ kind: 'client' });
    await call('POST', `/api/entries/${mine.id}/release`, { cookie: bob.cookie, body: {} });
  });
});

describe('the dial loop', () => {
  let entryId = '';

  it('counts tries and redials after no answer', async () => {
    const first = await next(ann, { startEntryId: (await queue())[0]!.id });
    if (first.kind !== 'client') throw new Error('expected a client');
    entryId = first.target.entryId;
    expect(first.target).toMatchObject({ name: 'Soon Lapse', phone: '5552010002', tryNo: 1 });
    const c1 = await dial(ann, entryId);
    expect(c1).toMatchObject({ ok: true, tryNo: 1, maxTries: 3 });
    expect((await end(ann, c1.callId, 4)).json()).toMatchObject({ answered: false, lastTry: false });
    expect((await save(ann, c1.callId, 'No answer')).json()).toEqual({ action: 'redial', movedTo: null });
    const c2 = await dial(ann, entryId);
    expect(c2).toMatchObject({ ok: true, tryNo: 2 });
    await end(ann, c2.callId, 0);
    await save(ann, c2.callId, 'Left voicemail');
    const c3 = await dial(ann, entryId);
    expect(c3.tryNo).toBe(3);
    await end(ann, c3.callId, 0);
    expect((await save(ann, c3.callId, 'No answer')).json().action).toBe('next');
    expect((await queue()).find((e) => e.id === entryId)).toMatchObject({ status: 'done', tries: 3, dials: 3, claimedBy: null });
  });

  it('skips finished clients and continues below the last one', async () => {
    const res = await next(ann, { afterEntryId: entryId });
    expect(res).toMatchObject({ kind: 'client', target: { name: 'Late Lapse' } });
  });

  it('refuses dials outside calling hours in the time zone given', async () => {
    const [entry] = await queue();
    expect(await dial(ann, entry!.id, nightZone)).toMatchObject({ ok: false, reason: 'hours' });
  });

  it('brings a callback back to the top once due', async () => {
    const [, late] = await queue();
    const c = await dial(ann, late!.id);
    await end(ann, c.callId, 45);
    const past = await save(ann, c.callId, 'Callback scheduled', { callbackAt: new Date(Date.now() - 3_600_000).toISOString() });
    expect(past.statusCode).toBe(400);
    const soon = new Date(Date.now() + 1000).toISOString();
    expect((await save(ann, c.callId, 'Callback scheduled', { callbackAt: soon })).json().action).toBe('next');
    await new Promise((r) => setTimeout(r, 1100));
    expect(await next(ann, {})).toMatchObject({ kind: 'client', target: { name: 'Late Lapse', callback: true, tryNo: 1 } });
  });

  it('moves a saved client to converted, and a do-not-call number off every list', async () => {
    const entries = await queue();
    const fourth = entries.find((e) => e.name === 'Fourth Person')!;
    const c = await dial(ann, fourth.id);
    await end(ann, c.callId, 120);
    expect((await save(ann, c.callId, 'Payment fixed', { notes: 'Paid by card' })).json()).toEqual({ action: 'next', movedTo: 'converted' });

    const noDate = entries.find((e) => e.name === 'No Date')!;
    const d = await dial(ann, noDate.id);
    await end(ann, d.callId, 30);
    await save(ann, d.callId, 'Do not call');
    expect(await dial(bob, noDate.id)).toMatchObject({ ok: false, reason: 'dnc' });
    const soft = await call('POST', '/api/calls', { cookie: bob.cookie, body: { source: 'softphone', phone: '+1 555 201 0001' } });
    expect(soft.json()).toMatchObject({ ok: false, reason: 'dnc' });

    const after = await queue();
    expect(after.find((e) => e.name === 'Fourth Person')).toMatchObject({ status: 'converted', outcome: 'Payment fixed' });
    expect(after.find((e) => e.name === 'No Date')).toMatchObject({ status: 'dnc', dnc: true });
    const file = (await call('GET', '/api/clients/5552010004', { cookie: bob.cookie })).json();
    expect(file.notes[0]).toMatchObject({ body: 'Paid by card', by: 'Ann Agent' });
    expect(file.calls[0]).toMatchObject({ outcome: 'Payment fixed', talkSeconds: 120 });
  });

  it("keeps each agent's calls to themselves", async () => {
    const [mine] = (await call('GET', '/api/activity', { cookie: ann.cookie })).json();
    expect((await call('GET', `/api/calls/${mine.id}`, { cookie: bob.cookie })).statusCode).toBe(404);
    expect((await save(bob, mine.id, 'Other')).statusCode).toBe(404);
  });

  it("counts today's stats", async () => {
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const stats = (await call('GET', `/api/stats/me?since=${encodeURIComponent(since)}`, { cookie: ann.cookie })).json();
    expect(stats).toMatchObject({ dials: 6, answered: 3 });
    expect(stats.talkSeconds).toBe(4 + 45 + 120 + 30);
  });
});

describe('an outcome without a call', () => {
  const set = (entryId: string, name: string) => call('POST', `/api/entries/${entryId}/outcome`, { cookie: ann.cookie, body: { outcomeId: outcome(name), notes: 'Forgot to save this' } });
  it('updates the client without counting a dial', async () => {
    const id = await addClient('Fifth Person', '5552010005');
    expect((await set(id, 'Not interested')).json()).toEqual({ action: 'next', movedTo: null });
    expect((await queue()).find((e) => e.id === id)).toMatchObject({ outcome: 'Not interested', dials: 0 });
    expect((await call('GET', '/api/clients/5552010005', { cookie: ann.cookie })).json().notes).toMatchObject([{ body: 'Forgot to save this' }]);
  });
  it('leaves Do Not Call clients alone', async () => {
    expect((await set((await queue()).find((e) => e.name === 'No Date')!.id, 'Will pay')).statusCode).toBe(409);
  });
});

describe('talk time from CTM', () => {
  it("replaces the page's measured time and decides answered from it", async () => {
    const [entry] = (await queue()).filter((e) => e.name === 'Soon Lapse');
    await t.database.db.update(campaignEntries).set({ status: 'new', tries: 0 }).where(eq(campaignEntries.id, entry!.id));
    const c = await dial(ann, entry!.id);
    await end(ann, c.callId, 2); // the page thought it barely connected
    const [row] = await t.database.db.select().from(calls).where(eq(calls.id, c.callId));
    const fake: Ctm = {
      phoneAccess: async () => ({}), directory: async () => ({ numbers: [], agents: [] }), liveCalls: async () => [],
      findTalkTime: async () => ({ ctmCallId: 'ctm-1', talkSeconds: 95 }), recording: async () => null,
    };
    expect(await syncTalkTime(t.database.db, fake, row!.id)).toBe(true);
    expect((await call('GET', `/api/calls/${c.callId}`, { cookie: ann.cookie })).json()).toEqual({ talkSeconds: 95, answered: true, synced: true });
    expect((await queue()).find((e) => e.id === entry!.id)!.status).toBe('answered');
    const [client] = await t.database.db.select().from(clients).where(eq(clients.phone, '5552010002'));
    expect(client).toBeTruthy();
  });
});

describe('voicemail', () => {
  it('turns the sound of a call into text, for signed-in agents', async () => {
    const hear = (cookie: string) => t.server.app.inject({
      method: 'POST', url: '/api/voicemail', payload: Buffer.from('leave a message'), headers: { origin: env.APP_URL, 'content-type': 'audio/webm', cookie },
    });
    expect((await hear(ann.cookie)).json()).toEqual({ said: 'audio/webm leave a message', who: 'nobody', sure: true });
    expect((await hear('')).statusCode).toBe(401);
    expect((await call('GET', '/api/voicemail', { cookie: ann.cookie })).json()).toEqual({ on: true });
  });

  it('counts as a try nobody answered, however long the greeting was', async () => {
    const id = await addClient('Gus Greeting', '5552010079');
    const { callId } = await dial(ann, id);
    const ended = await call('PATCH', `/api/calls/${callId}`, { cookie: ann.cookie, body: { talkSeconds: 24, voicemail: true } });
    expect(ended.json()).toMatchObject({ answered: false, lastTry: false });
    const fake: Ctm = {
      phoneAccess: async () => ({}), directory: async () => ({ numbers: [], agents: [] }), liveCalls: async () => [],
      findTalkTime: async () => ({ ctmCallId: 'ctm-vm', talkSeconds: 24 }), recording: async () => null,
    };
    await syncTalkTime(t.database.db, fake, callId);
    expect((await queue()).find((e) => e.id === id)).toMatchObject({ status: 'in_progress', outcome: null });
    expect(await dial(ann, id)).toMatchObject({ ok: true, tryNo: 2 });
  });
});

describe('outcomes from recordings', () => {
  const ctm = (id: string, recording: Blob | null = new Blob(['x'])): Ctm => ({
    phoneAccess: async () => ({}), directory: async () => ({ numbers: [], agents: [] }), liveCalls: async () => [],
    findTalkTime: async () => ({ ctmCallId: id, talkSeconds: 40 }), recording: async () => recording,
  });
  const hears = (name: string) => ({ outcome: async (_: Blob, choices: string[]) => choices.indexOf(name) + 1 });
  const finish = (callId: string, talkSeconds: number, ask = false) => endCall(t.database.db, ann.id, callId, { talkSeconds, movedOn: false, ask }, true);
  const entry = async (id: string) => (await queue()).find((e) => e.id === id)!;

  it('decides short calls, and leaves the rest to the agent', async () => {
    const { db } = t.database;
    const id = await addClient('Vera Voicemail', '5552010050');
    const c = await dial(ann, id);
    expect(await finish(c.callId, 40)).toMatchObject({ auto: true });
    expect(await entry(id)).toMatchObject({ status: 'answered', outcome: null, claimedBy: null });
    await syncTalkTime(db, ctm('rec-1'), c.callId);
    expect(await hearOutcome(db, ctm('rec-1', null), hears('Left voicemail'), c.callId)).toBe(false);
    await hearOutcome(db, ctm('rec-1'), hears('Callback scheduled'), c.callId); // not a choice: it needs a time
    expect((await entry(id)).outcome).toBeNull();
    await hearOutcome(db, ctm('rec-1'), hears('Left voicemail'), c.callId);
    expect(await entry(id)).toMatchObject({ status: 'in_progress', outcome: 'Left voicemail' });
    // The agent's own choice is never changed.
    await save(ann, c.callId, 'Will pay');
    await hearOutcome(db, ctm('rec-1'), hears('Wrong number'), c.callId);
    expect((await entry(id)).outcome).toBe('Will pay');

    const long = await dial(ann, await addClient('Lou Long', '5552010051'));
    expect(await finish(long.callId, 120)).toMatchObject({ auto: false });
    const pressed = await dial(ann, await addClient('Pam Pressed', '5552010052'));
    expect(await finish(pressed.callId, 40, true)).toMatchObject({ auto: false });
  });

  it('saves no answer after the last try, until the recording says more', async () => {
    const id = await addClient('Dee Disconnected', '5552010053');
    expect(await finish((await dial(ann, id)).callId, 3)).toMatchObject({ auto: false, lastTry: false });
    expect(await finish((await dial(ann, id)).callId, 3)).toMatchObject({ auto: false });
    const last = await dial(ann, id);
    expect(await finish(last.callId, 3)).toMatchObject({ auto: true });
    expect(await entry(id)).toMatchObject({ status: 'done', outcome: 'No answer' });
    await syncTalkTime(t.database.db, ctm('rec-2'), last.callId);
    await hearOutcome(t.database.db, ctm('rec-2'), hears('Not in service'), last.callId);
    expect((await entry(id)).outcome).toBe('Not in service');
  });
});

describe('someone in two campaigns', () => {
  it('gets the same outcome in both, under another number too, but namesakes do not', async () => {
    const other = (await call('POST', '/api/campaigns', { cookie: manager.cookie, body: { name: 'Cigna Dec' } })).json().id as string;
    const here = await addClient('Avion Armstrong', '5552010030');
    const there: string[] = [];
    for (const [phone, state] of [['5552010030', 'FL'], ['5552010031', 'FL'], ['5552010032', 'TX']]) {
      there.push((await call('POST', '/api/entries', { cookie: manager.cookie, body: { campaignId: other, name: 'AVION T ARMSTRONG', phone } })).json().id);
      await t.database.db.update(clients).set({ state }).where(eq(clients.phone, phone!));
    }
    const decide = (name: string, extra: object = {}) => call('POST', `/api/entries/${here}/outcome`, { cookie: ann.cookie, body: { outcomeId: outcome(name), ...extra } });
    const found = async () => {
      const list = (await call('GET', `/api/campaigns/${other}/entries`, { cookie: ann.cookie })).json() as QueueEntry[];
      return there.map((id) => list.find((e) => e.id === id)!.outcome);
    };
    await decide('No answer');
    expect(await found()).toEqual([null, null, null]);
    await decide('Wrong number');
    expect(await found()).toEqual(['Wrong number', null, null]);
    await decide('Payment fixed');
    expect(await found()).toEqual(['Payment fixed', 'Payment fixed', null]);
    await decide('Callback scheduled', { callbackAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(await found()).toEqual(['Callback scheduled', 'Callback scheduled', null]);
    const waiting = async () => ((await call('GET', '/api/callbacks', { cookie: ann.cookie })).json() as Callback[]).filter((c) => /avion/i.test(c.name));
    expect(await waiting()).toHaveLength(1);
    await decide('No answer');
    expect(await waiting()).toHaveLength(0);

    // Outcomes saved before this worked are carried over once.
    await decide('Will pay');
    await t.database.db.update(campaignEntries).set({ status: 'new', outcomeId: null, outcomeAt: null }).where(eq(campaignEntries.id, there[0]!));
    const steps = readFileSync(new URL('../src/db/migrations/0006_own_tries.sql', import.meta.url), 'utf8').split('--> statement-breakpoint');
    await t.database.db.execute(sql.raw(steps[1]!));
    expect((await found())[0]).toBe('Will pay');
  });
});

describe("an outcome from the client's page", () => {
  const set = (phone: string, name: string, extra: object = {}) => call('POST', `/api/clients/${phone}/outcome`, { cookie: ann.cookie, body: { outcomeId: outcome(name), ...extra } });
  const callbackFor = async (phone: string) => ((await call('GET', '/api/callbacks', { cookie: ann.cookie })).json() as Callback[]).find((c) => c.phone === phone);
  const callbackAt = new Date(Date.now() + 3_600_000).toISOString();

  it('settles their callback and goes on the call just made from the dial pad', async () => {
    const phone = '5552010060';
    const id = await addClient('Cal Back', phone);
    await call('POST', '/api/callbacks', { cookie: ann.cookie, body: { entryId: id, phone, callbackAt } });
    expect(await callbackFor(phone)).toBeTruthy();
    const { callId } = (await call('POST', '/api/calls', { cookie: ann.cookie, body: { source: 'softphone', phone } })).json();
    await end(ann, callId, 600);
    expect((await set(phone, 'Payment fixed')).json()).toMatchObject({ movedTo: 'converted' });
    expect(await callbackFor(phone)).toBeUndefined();
    expect((await queue()).find((e) => e.id === id)).toMatchObject({ status: 'converted', outcome: 'Payment fixed' });
    expect((await call('GET', `/api/clients/${phone}`, { cookie: ann.cookie })).json().calls[0]).toMatchObject({ id: callId, outcome: 'Payment fixed' });
  });

  it('works for someone in no list, also for a callback', async () => {
    expect((await set('5552010061', 'Will pay', { name: 'New Person', notes: 'Friday' })).statusCode).toBe(200);
    expect((await call('GET', '/api/clients/5552010061', { cookie: ann.cookie })).json()).toMatchObject({ client: { name: 'New Person' }, notes: [{ body: 'Friday' }] });
    expect((await set('5552010062', 'Callback scheduled', { name: 'Later Person', callbackAt, notes: 'Has a question' })).statusCode).toBe(200);
    expect(await callbackFor('5552010062')).toMatchObject({ name: 'Later Person', notes: 'Has a question', campaign: 'Callbacks' });
  });
});

describe('own number of tries', () => {
  it('moves on sooner for that agent and leaves the rest to teammates', async () => {
    const set = (maxTries: number | null) => call('PATCH', '/api/me', { cookie: ann.cookie, body: { maxTries } });
    expect((await set(9)).statusCode).toBe(400);
    expect((await set(1)).json()).toMatchObject({ maxTries: 1 });
    expect((await call('PATCH', '/api/me', { cookie: ann.cookie, body: { outcomeAutoSaveSeconds: 60 } })).json()).toMatchObject({ maxTries: 1, outcomeAutoSaveSeconds: 60 });
    const id = await addClient('Once Only', '5552010040');
    const c = await dial(ann, id);
    expect(c).toMatchObject({ tryNo: 1, maxTries: 1 });
    expect((await end(ann, c.callId, 0)).json()).toMatchObject({ lastTry: true });
    expect((await save(ann, c.callId, 'No answer')).json().action).toBe('next');
    expect((await queue()).find((e) => e.id === id)).toMatchObject({ status: 'in_progress', tries: 1, claimedBy: null });
    expect(await dial(bob, id)).toMatchObject({ tryNo: 2, maxTries: 3 });
    await set(null);
  });
});

describe('CTM phone sign-in', () => {
  it('needs a session and says plainly when CTM is not set up', async () => {
    expect((await call('POST', '/api/ctm/phone-access', { body: {} })).statusCode).toBe(401);
    const res = await call('POST', '/api/ctm/phone-access', { cookie: ann.cookie, body: { email: 'boss@example.com' } });
    expect(res.json()).toMatchObject({ status: 'error' });
  });
});

describe('who the dialer leaves alone', () => {
  it('skips someone a teammate is on the phone with, and anyone dialed in the last hour', async () => {
    campaignId = (await call('POST', '/api/campaigns', { cookie: manager.cookie, body: { name: 'Overlap' } })).json().id;
    const tina = await addClient('Talking Tina', '5552019901');
    const rick = await addClient('Recent Rick', '5552019902');
    await addClient('Zed Zero', '5552019903');
    // Bob is talking to Tina from the dial pad, and has just tried Rick once.
    expect((await call('POST', '/api/calls', { cookie: bob.cookie, body: { source: 'softphone', phone: '5552019901' } })).json()).toMatchObject({ ok: true });
    const r = await dial(bob, rick);
    await call('PATCH', `/api/calls/${r.callId}`, { cookie: bob.cookie, body: { talkSeconds: 0, movedOn: true } });
    expect(await next(ann)).toMatchObject({ kind: 'client', target: { name: 'Zed Zero' } });
    expect(await next(ann, { afterEntryId: (await queue()).at(-1)!.id })).toEqual({ kind: 'end', resting: 1 });
    // Start on someone being talked to is refused; Start on someone called lately is the agent's choice.
    expect(await next(ann, { startEntryId: tina })).toMatchObject({ kind: 'busy', by: 'Bob Agent' });
    expect(await dial(ann, tina)).toMatchObject({ ok: false, reason: 'busy' });
    expect(await next(ann, { startEntryId: rick })).toMatchObject({ kind: 'client', target: { name: 'Recent Rick', tryNo: 2 } });
  });

  it('brings back clients who ran out of tries after the wait, but never a final outcome', async () => {
    campaignId = (await call('POST', '/api/campaigns', { cookie: manager.cookie, body: { name: 'Come back' } })).json().id;
    const nora = await addClient('No-answer Nora', '5552019911');
    const nick = await addClient('Not-interested Nick', '5552019912');
    const ago = (m: number) => new Date(Date.now() - m * 60_000);
    const set = (id: string, name: string, m: number) => t.database.db.update(campaignEntries)
      .set({ status: 'done', tries: 3, outcomeId: outcome(name), lastDialedAt: ago(m) }).where(eq(campaignEntries.id, id));
    await set(nora, 'No answer', 30);
    await set(nick, 'Not interested', 120);
    const [n1] = await queue();
    expect(n1).toMatchObject({ status: 'done', tries: 3 });
    expect(new Date(n1!.backAt!).getTime()).toBeCloseTo(ago(-30).getTime(), -4);
    expect(await next(ann)).toEqual({ kind: 'end', resting: 1 });
    await set(nora, 'No answer', 90);
    expect((await queue()).map((e) => [e.name, e.status, e.tries, e.backAt])).toEqual([['No-answer Nora', 'new', 0, null], ['Not-interested Nick', 'done', 3, null]]);
    expect(await next(ann)).toMatchObject({ kind: 'client', target: { name: 'No-answer Nora', tryNo: 1 } });
  });
});
