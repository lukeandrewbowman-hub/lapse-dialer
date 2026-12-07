import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ClientFile, ImportBody, QueueEntry, TldFile } from '@npd/shared';
import { auditLog, campaignEntries, clients } from '../src/db/schema';
import { peopleIn, rowsOf, toFile } from '../src/services/tld';
import { testServer } from './helpers';

const lookups: string[] = [];
const smith = (n: number, first: string, state = 'FL') => ({ lead_first_name: first, lead_last_name: 'Smith / FE', lead_phone: `555301000${n}`, lead_state: state, product: 'Dental', date_sold: '2026-01-05' });
const tld = {
  people: async (_firstName: string, lastName: string) => (lastName === 'Smith' ? peopleIn([smith(2, 'Mary A'), smith(3, 'John Q'), smith(4, 'John', 'TX'), smith(5, 'William')]) : []),
  lookup: async (phone: string) => {
    lookups.push(phone);
    if (phone === '5552010009') return { leads: [{ first_name: 'Tess', last_name: 'Only', phone }], policies: [], notes: [] };
    if (phone !== '5552010001') return { leads: [], policies: [], notes: [] };
    return {
      leads: [{ lead_id: 9, first_name: 'Rosa', last_name: 'Diaz / FE', phone, state: 'FL', zip: '32501', date_modified: '2026-11-01' }, { lead_id: 4, phone, email: 'rosa@example.com' }],
      policies: [
        { product: 'AOBGFSL1', carrier: 'AETNA', premium: '42.10', face_amount: '10000', date_sold: '2026-01-05', date_converted: '2026-01-05', fee: '0.00', mode: 'Monthly' },
        { product: 'QUOTE1', premium: '99', date_sold: null },
      ],
      notes: [{ lead_id: 9, note: 'Draft from 123456789012', date_created: '2026-02-01 09:00', user_name: 'Sam' }],
    };
  },
};
const { t, call, user } = testServer({
  tld,
  matcher: {
    columns: async () => ({ matches: [{ field: 'premium', column: 2 }, { field: 'phone', column: 2 }, { field: 'city', column: 99 }], carrier: 'Aetna' }),
    person: async (wanted, options) => (wanted.name === 'Bill Smith' ? options.findIndex((p) => p.name === 'William Smith') + 1 : 0),
  },
});
let admin: { id: string; cookie: string };
let manager: { id: string; cookie: string };
let agent: { id: string; cookie: string };
beforeAll(async () => {
  admin = await user('ada@example.com', 'admin', 'Ada Admin');
  manager = await user('mia@example.com', 'manager', 'Mia Manager');
  agent = await user('ann@example.com', 'agent', 'Ann Agent');
});

const row = (phone: string, o: object = {}) => ({
  phone, firstName: 'Rosa', lastName: 'Diaz', email: null, address: null, city: null, state: 'TX', zip: null, dob: null, product: 'Cancer B',
  paidTo: '2026-11-15', lapseDate: null, premium: '$42.10', paymentStatus: 'NSF', lastPayment: null, raw: { Plan: 'Cancer B' }, ...o,
});
const body = (o: Partial<ImportBody> = {}): ImportBody => ({
  name: 'Aetna Dec', carrier: 'Aetna', folder: 'Aetna', fileName: 'aetna.csv', rowsIn: 4, mapping: { name: 0, phone: 1 },
  rows: [row('5552010001'), row('5552010002', { firstName: 'Ken', lastName: 'Ito', lapseDate: '2026-12-08' }), row('5552010001', { product: 'DVH', lapseDate: '2026-12-30' })], ...o,
});

describe('carrier file import', () => {
  let campaignId = '';
  it('is for managers', async () => expect((await call('POST', '/api/import', { cookie: agent.cookie, body: body() })).statusCode).toBe(403));

  it('creates a campaign with one queue place per client and every policy', async () => {
    await t.database.db.insert(clients).values({ phone: '5552010002', firstName: 'Kenji' });
    const res = await call('POST', '/api/import', { cookie: manager.cookie, body: body() });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ clients: 2, policies: 3 });
    campaignId = res.json().campaignId;
    const queue = (await call('GET', `/api/campaigns/${campaignId}/entries?sort=list`, { cookie: agent.cookie })).json() as QueueEntry[];
    // Paid to Nov 15 plus a 31-day grace period; a name we already had is kept.
    expect(queue.map((e) => [e.name, e.lapseDate, e.paidTo])).toEqual([['Rosa Diaz', '2026-12-16', '2026-11-15'], ['Kenji Ito', '2026-12-08', null]]);
    expect(queue[0]!.kinds.sort()).toEqual(['Cancer', 'Dental']);
    const [ken] = await t.database.db.select().from(clients).where(eq(clients.phone, '5552010002'));
    expect(ken!.timezone).toBe('America/Chicago');
    expect((await call('GET', '/api/folders', { cookie: agent.cookie })).json()).toMatchObject([{ name: 'Aetna' }]);
  });

  it('finds missing phone numbers in TLD by name, and leaves out anyone unsure', async () => {
    const who = (name: string, state = 'FL') => ({ name, state, product: null });
    const find = async (people: object[]) => (await call('POST', '/api/import/phones', { cookie: manager.cookie, body: { people } })).json();
    expect(await find([who('Mary Smith'), who('John Smith Jr', 'TX'), who('Bill Smith'), who('Zoe Smith')]))
      .toEqual({ off: false, phones: ['5553010002', '5553010004', '5553010005', null] });
    expect(await find([who('Ann Nobody')])).toEqual({ off: false, phones: [null] });
    expect((await call('POST', '/api/import/phones', { cookie: agent.cookie, body: { people: [who('Mary Smith')] } })).statusCode).toBe(403);
  });
  it('saves nothing when a row is bad', async () => {
    const before = (await call('GET', '/api/campaigns', { cookie: agent.cookie })).json().length;
    expect((await call('POST', '/api/import', { cookie: manager.cookie, body: body({ rows: [row('5552010009'), row('12')] }) })).statusCode).toBe(400);
    expect((await call('GET', '/api/campaigns', { cookie: agent.cookie })).json()).toHaveLength(before);
  });

  it('takes one client out of a campaign, unless a teammate is calling them', async () => {
    const res = await call('POST', '/api/import', { cookie: manager.cookie, body: body({ name: 'Remove test', rows: [row('5552010007', { firstName: 'Lu', lastName: 'Park' }), row('5552010008', { lastName: 'Park' })] }) });
    const id = res.json().campaignId;
    const queue = async () => (await call('GET', `/api/campaigns/${id}/entries?sort=list`, { cookie: agent.cookie })).json() as QueueEntry[];
    const [lu, other] = await queue();
    await t.database.db.update(campaignEntries).set({ claimedBy: manager.id, claimedUntil: new Date(Date.now() + 600_000) }).where(eq(campaignEntries.id, other!.id));
    expect((await call('DELETE', `/api/entries/${other!.id}`, { cookie: agent.cookie })).statusCode).toBe(409);
    expect((await call('DELETE', `/api/entries/${lu!.id}`, { cookie: agent.cookie })).statusCode).toBe(200);
    expect((await call('DELETE', `/api/entries/${lu!.id}`, { cookie: agent.cookie })).statusCode).toBe(404);
    expect((await queue()).map((e) => e.id)).toEqual([other!.id]);
    expect(await t.database.db.select().from(clients).where(eq(clients.phone, '5552010007'))).toHaveLength(1);
    const logged = await t.database.db.select().from(auditLog).where(eq(auditLog.action, 'entry.remove'));
    expect(logged).toMatchObject([{ userId: agent.id, targetId: '5552010007', detail: { campaign: 'Remove test', client: 'Lu Park' } }]);
  });

  it("only accepts Claude's matches for columns and fields that were asked about", async () => {
    const res = await call('POST', '/api/import/match', { cookie: manager.cookie, body: { fileName: 'x.csv', missing: ['premium', 'city'], columns: [{ index: 2, head: 'Amt', samples: ['42.10'] }] } });
    expect(res.json()).toEqual({ off: false, mapping: { premium: 2 }, carrier: 'Aetna' });
  });
});

describe('client files', () => {
  const get = async (path: string) => (await call('GET', path, { cookie: agent.cookie })).json();

  it('finds clients by name or number', async () => {
    expect(await get('/api/clients?q=diaz')).toEqual([{ phone: '5552010001', name: 'Rosa Diaz', state: 'TX' }]);
    expect(await get('/api/clients?q=201-0002')).toMatchObject([{ name: 'Kenji Ito' }]);
    expect(await get('/api/clients?q=%25%25')).toEqual([]);
  });

  it('shows policies from TLD, marks quotes, hides long numbers, and asks TLD once', async () => {
    const file = (await get('/api/clients/5552010001/tld')) as Extract<TldFile, { state: 'found' }>;
    expect(file.client).toMatchObject({ name: 'Rosa Diaz', email: 'rosa@example.com', state: 'FL' });
    expect(file.policies).toEqual([
      { code: 'AOBGFSL1', carrier: 'AETNA', premiumCents: 4210, faceCents: 1_000_000, sold: '2026-01-05', quoted: false, extra: [['Mode', 'Monthly']] },
      { code: 'QUOTE1', carrier: '', premiumCents: 9900, faceCents: null, sold: '', quoted: true, extra: [] },
    ]);
    expect(file.notes).toMatchObject([{ body: 'Draft from ••••9012', masked: true, by: 'Sam', at: '2026-02-01' }]);
    const shown = await call('POST', `/api/clients/5552010001/notes/${file.notes[0]!.id}/reveal`, { cookie: agent.cookie, body: {} });
    expect(shown.json()).toEqual({ body: 'Draft from 123456789012' });
    expect(await t.database.db.select().from(auditLog).where(eq(auditLog.action, 'note.reveal'))).toMatchObject([{ userId: agent.id, detail: { phone: '5552010001' } }]);
    expect(lookups).toEqual(['5552010001']);
    expect(await get('/api/clients/5550000000/tld')).toEqual({ state: 'missing' });
    // Someone only TLD knows: their name and earlier calls show up once they are looked up.
    const { callId } = (await call('POST', '/api/calls', { cookie: agent.cookie, body: { source: 'softphone', phone: '5552010009' } })).json();
    await get('/api/clients/5552010009/tld');
    expect(await get('/api/clients/5552010009')).toMatchObject({ client: { name: 'Tess Only' }, calls: [{ id: callId }] });
  });

  it('keeps notes on a caller we had no file for, and hides numbers in them too', async () => {
    expect((await call('POST', '/api/clients/5559990000/notes', { cookie: agent.cookie, body: { body: 'acct 99887766' } })).statusCode).toBe(201);
    const file = (await get('/api/clients/5559990000')) as ClientFile;
    expect(file.notes).toMatchObject([{ body: 'acct ••••7766', masked: true, by: 'Ann Agent' }]);
    expect((await call('POST', `/api/clients/5552010001/notes/${file.notes[0]!.id}/reveal`, { cookie: agent.cookie, body: {} })).statusCode).toBe(404);
  });

  it('logs an answered inbound call', async () => {
    const started = await call('POST', '/api/calls', { cookie: agent.cookie, body: { source: 'inbound', phone: '5552010001' } });
    await call('PATCH', `/api/calls/${started.json().callId}`, { cookie: agent.cookie, body: { talkSeconds: 33 } });
    expect((await get('/api/activity'))[0]).toMatchObject({ direction: 'in', name: 'Rosa Diaz', phone: '5552010001', talkSeconds: 33 });
    const since = encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString());
    expect(await get(`/api/stats/me?since=${since}`)).toMatchObject({ inbound: 1, talkSeconds: 33 });
  });

  it('lets admins rename products for everyone', async () => {
    const rename = (who: { cookie: string }, name: string) => call('POST', '/api/product-names', { cookie: who.cookie, body: { code: 'aobgfsl1', name } });
    expect((await rename(manager, 'Nope')).statusCode).toBe(403);
    await rename(admin, 'Final expense');
    expect(await get('/api/product-names')).toEqual({ AOBGFSL1: 'Final expense' });
    await rename(admin, '');
    expect(await get('/api/product-names')).toEqual({});
  });
});

describe("TLD's answer shapes", () => {
  it('reads them all as rows', () => {
    const a = { lead_id: 1 };
    for (const shape of [[a], { response: [a] }, { response: { results: [a] } }, { response: { results: { 1: a } } }, a]) expect(rowsOf(shape)).toEqual([a]);
    expect(rowsOf({ response: false })).toEqual([]);
    expect(toFile({ leads: [], policies: [], notes: [] })).toEqual({ state: 'missing' });
  });
});
