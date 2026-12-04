import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { AuditRow, Callback, ClientFile, Dashboard, DncPage, NextResult, Outcome, QueueEntry, Tracker } from '@npd/shared';
import { clients } from '../src/db/schema';
import { testServer } from './helpers';

const { t, call, user } = testServer();
type Who = { id: string; cookie: string };
let admin: Who;
let ann: Who;
let campaignId = '';
let list: Outcome[] = [];
const outcomeId = (name: string) => list.find((o) => o.name === name)!.id;
const hourUtc = new Date().getUTCHours();
const zoneAt = (hour: number) => {
  const ahead = (hour - hourUtc + 24) % 24;
  const offset = ahead <= 12 ? ahead : ahead - 24;
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
};
const noon = zoneAt(12);

const get = async <T>(path: string, who = admin) => (await call('GET', path, { cookie: who.cookie })).json() as T;
async function add(name: string, phone: string, timezone = noon) {
  const { id } = (await call('POST', '/api/entries', { cookie: admin.cookie, body: { campaignId, name, phone } })).json();
  await t.database.db.update(clients).set({ timezone }).where(eq(clients.phone, phone));
  return id as string;
}
async function talk(who: Who, entryId: string, outcome: string, talkSeconds: number, extra: object = {}) {
  const { callId } = (await call('POST', '/api/calls', { cookie: who.cookie, body: { source: 'dialer', entryId, timeZone: noon } })).json();
  await call('PATCH', `/api/calls/${callId}`, { cookie: who.cookie, body: { talkSeconds } });
  const res = await call('POST', `/api/calls/${callId}/outcome`, { cookie: who.cookie, body: { outcomeId: outcomeId(outcome), ...extra } });
  expect(res.statusCode).toBe(200);
}

beforeAll(async () => {
  admin = await user('ada@example.com', 'admin', 'Ada Admin');
  ann = await user('ann@example.com', 'agent', 'Ann Agent');
  list = await get('/api/outcomes');
  campaignId = (await call('POST', '/api/campaigns', { cookie: admin.cookie, body: { name: 'Team test' } })).json().id;
});

describe('calling hours where the client lives', () => {
  it('skips sleeping clients, says how many are left, and still says why if one is picked', async () => {
    const asleep = await add('Asleep Already', '5553010001', zoneAt(2));
    await add('Wide Awake', '5553010002');
    const next = async (body: object) => (await call('POST', `/api/campaigns/${campaignId}/next`, { cookie: ann.cookie, body })).json() as NextResult;
    const first = await next({ timeZone: noon });
    expect(first).toMatchObject({ kind: 'client', target: { name: 'Wide Awake', timezone: noon } });
    if (first.kind !== 'client') return;
    expect(await next({ timeZone: noon, afterEntryId: first.target.entryId })).toEqual({ kind: 'end', resting: 1 });
    const res = await call('POST', '/api/calls', { cookie: ann.cookie, body: { source: 'dialer', entryId: asleep, timeZone: noon } });
    expect(res.json()).toMatchObject({ ok: false, reason: 'hours' });
    expect(res.json().message).toMatch(/^It's [23]:\d\d AM for this client\. Calls are allowed 8 AM–9 PM their time\.$/);
  });
});

describe('dashboard and callbacks', () => {
  it("shows each agent's day, who is on a call, and callbacks waiting", async () => {
    await talk(ann, await add('Pat Paid', '5553010003'), 'Payment fixed', 90);
    await talk(ann, await add('Nora None', '5553010004'), 'No answer', 3);
    const later = new Date(Date.now() + 3_600_000).toISOString();
    await talk(ann, await add('Cal Back', '5553010005'), 'Callback scheduled', 40, { callbackAt: later, notes: 'After lunch' });
    await call('POST', '/api/calls', { cookie: ann.cookie, body: { source: 'softphone', phone: '5553010003' } });

    const board = await get<Dashboard>(`/api/dashboard?timeZone=${encodeURIComponent(noon)}`, ann);
    expect(board.results).toEqual([{ userId: ann.id, day: board.today, dials: 4, answered: 2, talkSeconds: 133, saved: 1 }]);
    expect(board.wins).toEqual([{ userId: ann.id, day: board.today, kind: outcomeId('Payment fixed'), cents: 0, postdated: false }]);
    expect(board.agents.find((a) => a.id === ann.id)).toMatchObject({ onCall: { name: 'Pat Paid', direction: 'out' }, callbacks: 1 });
    expect(board.agents.find((a) => a.id === admin.id)).toMatchObject({ onCall: null, lastCallAt: null, callbacks: 0 });

    expect(await get<Callback[]>('/api/callbacks', ann)).toMatchObject([
      { name: 'Cal Back', campaign: 'Team test', at: later, by: 'Ann Agent', notes: 'After lunch', timezone: noon },
    ]);
  });
});

describe('tracking', () => {
  it("counts each agent's results, also without a call, and a correction only once", async () => {
    const paid = await add('Sky Scheduled', '5553010040');
    await talk(ann, paid, 'Will pay', 60);
    const set = (id: string, name: string) => call('POST', `/api/entries/${id}/outcome`, { cookie: ann.cookie, body: { outcomeId: outcomeId(name) } });
    await set(paid, 'Payment fixed');
    await set(await add('Ria Renewed', '5553010041'), 'Renewal');
    await call('POST', '/api/clients/5553010042/outcome', { cookie: admin.cookie, body: { outcomeId: outcomeId('Marketplace transfer'), name: 'Max Market' } });
    const since = (ms: number) => `/api/tracker?since=${encodeURIComponent(new Date(Date.now() - ms).toISOString())}`;
    const board = await get<Tracker>(since(3_600_000), ann);
    expect(board.outcomes.map((o) => o.name)).toEqual(['Payment fixed', 'Renewal', 'Marketplace transfer']);
    const said = board.rows.map((r) => [r.client, board.outcomes.find((o) => o.id === r.outcomeId)!.name, board.agents.find((a) => a.id === r.userId)!.name, r.campaign]);
    expect(said).toEqual([
      ['Max Market', 'Marketplace transfer', 'Ada Admin', null], ['Ria Renewed', 'Renewal', 'Ann Agent', 'Team test'],
      ['Sky Scheduled', 'Payment fixed', 'Ann Agent', 'Team test'], ['Pat Paid', 'Payment fixed', 'Ann Agent', 'Team test'],
    ]);
    expect((await get<Tracker>(since(-3_600_000))).rows.every((r) => r.old && r.paid === null)).toBe(true);
  });

  it('keeps payments until someone says they went through, then asks about the new draft', async () => {
    const day = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
    await talk(ann, await add('Dee Dated', '5553010043'), 'Payment fixed', 60, { payments: [day(9), day(2)], nextDraft: day(-1) });
    // From a later period, so only those still to answer are listed.
    const found = async () => (await get<Tracker>(`/api/tracker?since=${encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString())}`)).rows.find((r) => r.client === 'Dee Dated');
    const due = (await found())!;
    expect(due).toMatchObject({ payments: [day(2), day(9)], paid: null, nextDraft: day(-1), userId: ann.id, old: true });
    const check = (body: object) => call('PATCH', `/api/payments/${due.id}`, { cookie: admin.cookie, body });
    // Next week's statement: still to answer, but not yet.
    await check({ paid: null, later: day(7) });
    expect(await found()).toMatchObject({ paid: null, later: day(7) });
    expect((await check({ paid: true })).statusCode).toBe(200);
    expect(await found()).toMatchObject({ paid: true, nextPaid: null, later: null });
    await check({ paid: true, draft: true });
    expect(await found()).toBeUndefined();
    await check({ paid: null });
    expect(await found()).toMatchObject({ paid: null });
    const file = await get<ClientFile>('/api/clients/5553010043');
    expect(file.calls[0]).toMatchObject({ payments: [day(2), day(9)], nextDraft: day(-1) });
  });
});
describe('correcting an outcome', () => {
  const edit = (id: string, name: string, who = ann) => call('PATCH', `/api/results/${id}`, { cookie: who.cookie, body: { outcomeId: outcomeId(name) } });
  const rows = async () => (await get<Tracker>(`/api/tracker?since=${encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString())}`)).rows;
  it('keeps the agent and the day, and puts the client back in the list', async () => {
    const before = (await rows()).find((r) => r.client === 'Ria Renewed')!;
    expect((await edit(before.id, 'Payment fixed', admin)).statusCode).toBe(200);
    const fixed = (await rows()).find((r) => r.client === 'Ria Renewed')!;
    expect(fixed).toMatchObject({ at: before.at, userId: ann.id, outcomeId: outcomeId('Payment fixed'), campaign: 'Team test' });
    expect((await edit(fixed.id, 'No answer')).statusCode).toBe(200);
    expect((await rows()).some((r) => r.client === 'Ria Renewed')).toBe(false);
    expect((await get<QueueEntry[]>(`/api/campaigns/${campaignId}/entries`)).find((e) => e.name === 'Ria Renewed')).toMatchObject({ status: 'in_progress', outcome: 'No answer' });
  });
  it("works from a call, but not on a teammate's", async () => {
    const file = await get<ClientFile>('/api/clients/5553010003');
    expect((await edit(file.calls.find((c) => c.outcome === 'Payment fixed')!.id, 'Renewal')).statusCode).toBe(200);
    expect((await rows()).filter((r) => r.client === 'Pat Paid')).toMatchObject([{ outcomeId: outcomeId('Renewal'), userId: ann.id }]);
    expect((await edit((await rows()).find((r) => r.client === 'Max Market')!.id, 'Renewal')).statusCode).toBe(403);
  });
});

describe('taking things back', () => {
  const remove = (path: string, who = ann) => call('DELETE', path, { cookie: who.cookie });
  it('deletes a result, and the client can be called again', async () => {
    const id = await add('Mia Mistake', '5553010050');
    await talk(ann, id, 'Payment fixed', 60);
    const rows = async () => (await get<Tracker>(`/api/tracker?since=${encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString())}`)).rows;
    const mine = (await rows()).find((r) => r.client === 'Mia Mistake')!;
    expect((await remove(`/api/results/${(await rows()).find((r) => r.client === 'Max Market')!.id}`)).statusCode).toBe(403);
    expect((await remove(`/api/results/${mine.id}`)).statusCode).toBe(200);
    expect((await rows()).some((r) => r.id === mine.id)).toBe(false);
    expect((await get<QueueEntry[]>(`/api/campaigns/${campaignId}/entries`)).find((e) => e.id === id)).toMatchObject({ status: 'new', outcome: null });
  });
  it('deletes a callback, and adds a second result on the same day', async () => {
    const callbackAt = new Date(Date.now() + 30 * 3_600_000).toISOString();
    const { entryId } = (await call('POST', '/api/callbacks', { cookie: ann.cookie, body: { name: 'Una Undone', phone: '5553010051', callbackAt } })).json();
    expect((await remove(`/api/callbacks/${entryId}`)).statusCode).toBe(200);
    expect((await get<Callback[]>('/api/callbacks')).some((c) => c.name === 'Una Undone')).toBe(false);
    expect((await remove(`/api/callbacks/${entryId}`)).statusCode).toBe(404);
    for (const name of ['Payment fixed', 'Marketplace transfer']) await call('POST', '/api/clients/5553010051/outcome', { cookie: ann.cookie, body: { outcomeId: outcomeId(name), extra: true } });
    const board = await get<Tracker>(`/api/tracker?since=${encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString())}`);
    expect(board.rows.filter((r) => r.phone === '5553010051')).toHaveLength(2);
  });
});

describe('Do Not Call list', () => {
  it('takes many numbers, keeps callbacks off, and only an admin removes one', async () => {
    const res = await call('POST', '/api/dnc', { cookie: ann.cookie, body: { phones: ['(555) 301-0005', '5553010005', '+1 555 301 0099'], reason: 'Asked by email' } });
    expect(res.json()).toEqual({ added: 2, already: 0 });
    expect((await call('POST', '/api/dnc', { cookie: ann.cookie, body: { phones: ['123'] } })).statusCode).toBe(400);
    expect(await get<Callback[]>('/api/callbacks')).toEqual([]);
    expect(await get<DncPage>('/api/dnc?q=cal')).toMatchObject({ total: 2, rows: [{ phone: '5553010005', name: 'Cal Back', reason: 'Asked by email', by: 'Ann Agent' }] });
    expect((await get<DncPage>('/api/dnc?q=301-0099')).rows).toHaveLength(1);
    expect((await call('DELETE', '/api/dnc/5553010005', { cookie: ann.cookie })).statusCode).toBe(403);
  });

  it('puts a removed number back in the queue', async () => {
    const id = await add('Oops Wrong', '5553010006');
    await talk(ann, id, 'Do not call', 30);
    const status = async () => (await get<QueueEntry[]>(`/api/campaigns/${campaignId}/entries`)).find((e) => e.id === id);
    expect(await status()).toMatchObject({ status: 'dnc', dnc: true });
    expect((await call('DELETE', '/api/dnc/5553010006', { cookie: admin.cookie })).statusCode).toBe(200);
    expect(await status()).toMatchObject({ status: 'new', tries: 0, dnc: false });
  });
});

describe('callbacks without a call', () => {
  const at = new Date(Date.now() + 7_200_000).toISOString();
  const after = new Date(Date.now() + 9_000_000).toISOString();
  const schedule = (body: object) => call('POST', '/api/callbacks', { cookie: ann.cookie, body: { callbackAt: at, ...body } });
  it('go on the list someone is in, or on a list of their own', async () => {
    expect((await schedule({ phone: '(555) 301-0004', notes: 'Second draft' })).json()).toMatchObject({ campaignId });
    // An agent's callbacks can't overlap; a teammate's don't matter, and someone's own callback can be moved.
    const taken = await schedule({ name: 'Walk In', phone: '5553010020' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().message).toContain('Nora None');
    expect((await schedule({ name: 'Walk In', phone: '5553010020', callbackAt: after })).statusCode).toBe(200);
    expect((await schedule({ name: 'Walk In', phone: '5553010020', callbackAt: after, notes: 'New time' })).statusCode).toBe(200);
    expect((await call('POST', `/api/entries/${await add('Overlap Person', '5553010044')}/outcome`, { cookie: ann.cookie, body: { outcomeId: outcomeId('Callback scheduled'), callbackAt: after } })).statusCode).toBe(409);
    const rows = await get<Callback[]>('/api/callbacks');
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Nora None', campaign: 'Team test', at, by: 'Ann Agent', notes: 'Second draft' }),
      expect.objectContaining({ name: 'Walk In', campaign: 'Callbacks', at: after, by: 'Ann Agent', notes: 'New time' }),
    ]));
  });
  it("can be changed, and stay the same agent's", async () => {
    const { entryId } = (await get<Callback[]>('/api/callbacks')).find((c) => c.name === 'Nora None')!;
    const move = (callbackAt: string) => call('PATCH', `/api/callbacks/${entryId}`, { cookie: admin.cookie, body: { callbackAt, notes: 'Moved' } });
    expect((await move(after)).statusCode).toBe(409);
    const later = new Date(Date.now() + 18_000_000).toISOString();
    expect((await move(later)).statusCode).toBe(200);
    expect((await get<Callback[]>('/api/callbacks')).find((c) => c.name === 'Nora None')).toMatchObject({ at: later, by: 'Ann Agent', notes: 'Moved' });
  });
  it('can be for a teammate, whose dialer is then the only one to call', async () => {
    const id = await add('Tag Along', '5553010045');
    const soon = new Date(Date.now() + 1000).toISOString();
    await call('POST', `/api/entries/${id}/outcome`, { cookie: ann.cookie, body: { outcomeId: outcomeId('Callback scheduled'), callbackAt: soon, callbackFor: admin.id, notes: 'Wants Ada' } });
    const found = async () => (await get<Callback[]>('/api/callbacks')).find((c) => c.name === 'Tag Along')!;
    expect(await found()).toMatchObject({ userId: admin.id, by: 'Ada Admin', notes: 'From Ann Agent: Wants Ada' });
    await new Promise((done) => setTimeout(done, 1100));
    const next = async (who: Who) => (await call('POST', `/api/campaigns/${campaignId}/next`, { cookie: who.cookie, body: { timeZone: noon } })).json();
    expect((await next(ann)).target?.name).not.toBe('Tag Along');
    expect((await next(admin)).target?.name).toBe('Tag Along');
    const later = new Date(Date.now() + 40 * 3_600_000).toISOString();
    expect((await call('PATCH', `/api/callbacks/${id}`, { cookie: admin.cookie, body: { callbackAt: later, callbackFor: ann.id, notes: 'Back to Ann' } })).statusCode).toBe(200);
    expect(await found()).toMatchObject({ userId: ann.id, notes: 'Back to Ann' });
    expect((await call('PATCH', `/api/callbacks/${id}`, { cookie: admin.cookie, body: { callbackAt: later, callbackFor: id } })).statusCode).toBe(400);
  });
  it('need a future time and a number we may call', async () => {
    expect((await schedule({ phone: '5553010004', callbackAt: new Date(Date.now() - 3_600_000).toISOString() })).statusCode).toBe(400);
    expect((await schedule({ phone: '5553010005' })).statusCode).toBe(409);
  });
});

describe('settings', () => {
  const patch = (path: string, body: object, who = admin) => call('PATCH', path, { cookie: who.cookie, body });

  it('keeps calling hours inside the legal ones, and logs the change', async () => {
    expect((await patch('/api/rules', { maxTries: 2 }, ann)).statusCode).toBe(403);
    expect((await patch('/api/rules', { callingHours: { start: 7, end: 22 } })).statusCode).toBe(400);
    expect((await patch('/api/rules', { callingHours: { start: 9, end: 20 }, maxTries: 3 })).json()).toMatchObject({ callingHours: { start: 9, end: 20 } });
    await patch('/api/rules', { callingHours: { start: 9, end: 20 } }); // nothing new, so nothing logged
    const log = await get<{ rows: AuditRow[] }>('/api/audit');
    expect(log.rows[0]).toMatchObject({ by: 'Ada Admin', action: 'setting.update', target: 'callingHours', detail: { from: { start: 8, end: 21 }, to: { start: 9, end: 20 } } });
    expect(log.rows.filter((r) => r.action === 'setting.update')).toHaveLength(1);
    expect((await call('GET', '/api/audit', { cookie: ann.cookie })).statusCode).toBe(403);
  });

  it('adds, renames, reorders and turns off outcomes', async () => {
    const { id } = (await call('POST', '/api/outcomes', { cookie: admin.cookie, body: { name: 'Left with spouse', kind: 'retry' } })).json();
    expect((await call('POST', '/api/outcomes', { cookie: admin.cookie, body: { name: 'no ANSWER', kind: 'done' } })).statusCode).toBe(409);
    const ids = [id, ...list.map((o) => o.id)];
    await call('POST', '/api/outcomes/order', { cookie: admin.cookie, body: { ids } });
    expect((await get<Outcome[]>('/api/outcomes', ann))[0]).toMatchObject({ name: 'Left with spouse', isFinal: false });
    await patch(`/api/outcomes/${id}`, { active: false });
    expect((await get<Outcome[]>('/api/outcomes', ann)).some((o) => o.id === id)).toBe(false);
    expect((await get<Outcome[]>('/api/outcomes/all')).at(-1)).toMatchObject({ id, active: false });
  });

  it('keeps the outcomes the dialer cannot work without', async () => {
    const none = outcomeId('No answer');
    expect((await patch(`/api/outcomes/${none}`, { active: false })).statusCode).toBe(400);
    expect((await patch(`/api/outcomes/${none}`, { name: 'Nobody picked up' })).statusCode).toBe(200);
    expect((await get<Outcome[]>('/api/outcomes')).find((o) => o.autoSave)).toMatchObject({ id: none, name: 'Nobody picked up' });
    expect((await patch(`/api/outcomes/${outcomeId('Do not call')}`, { kind: 'done' })).statusCode).toBe(400);
  });
});
