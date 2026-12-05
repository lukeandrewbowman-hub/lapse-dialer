import { beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { addDays, atRisk, salesOf, weekOf, type ClientFile, type Deal, type DealPage, type PayWeek, type Product, type Tracker } from '@npd/shared';
import { products as productTable } from '../src/db/schema';
import { testServer } from './helpers';

const { t, call, user } = testServer();
type Who = { id: string; cookie: string };
let admin: Who;
let ann: Who;
let bob: Who;
let products: Product[] = [];
const product = (name: string) => products.find((p) => p.name.startsWith(name))!.id;
const get = async <T>(path: string, who = admin) => (await call('GET', path, { cookie: who.cookie })).json() as T;
const send = (method: 'POST' | 'PATCH', path: string, body?: object, who = admin) => call(method, path, { cookie: who.cookie, body });

const monday = '2026-11-30';
const deal = { client: 'Rosa Diaz', phone: '(555) 301-0001', state: 'TX', soldOn: '2026-12-01', underwriting: false, notes: '' };
const deals = async (who = admin) => (await get<DealPage>('/api/deals?since=2026-11-01', who)).deals;
const pay = (week = monday) => get<PayWeek>(`/api/pay?week=${week}`);
const inWeek = async (week: string) => (await pay(week)).deals.map((d) => d.client);

beforeAll(async () => {
  admin = await user('cam@example.com', 'admin', 'Cameron');
  ann = await user('ann@example.com', 'agent', 'Ann Agent');
  bob = await user('bob@example.com', 'agent', 'Bob Agent');
  products = await get('/api/products');
});

it('knows its weeks', () => {
  expect(weekOf('2026-12-06')).toBe(monday);
  expect(weekOf(monday)).toBe(monday);
  expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
});

it('estimates what each policy earns, with the rate of its state', async () => {
  const heart = product('Heart');
  expect(products.find((p) => p.id === heart)!.stateRates).toMatchObject({ TX: 112, WY: 102 });
  const policies = [{ productId: heart, premiumCents: 5000 }, { productId: product('Option 1'), premiumCents: 4000 }, { productId: product('Private'), premiumCents: 1000 }, { productId: product('Marketplace'), premiumCents: 0 }];
  expect((await send('POST', '/api/deals', { ...deal, policies }, ann)).statusCode).toBe(200);
  const own = await deals(ann);
  const earned = (name: string) => own.find((d) => d.productId === product(name));
  expect(earned('Heart')).toMatchObject({ agent: 'Ann Agent', phone: '5553010001', businessCents: 50400, agentCents: 5000, status: 'pending' });
  expect(earned('Option 1')).toMatchObject({ businessCents: 21600, agentCents: 2000 });
  expect(earned('Private')).toMatchObject({ businessCents: null, agentCents: null });
  expect(earned('Marketplace')).toMatchObject({ businessCents: 2500, agentCents: 2000, monthly: true });
  expect(salesOf(own)).toHaveLength(1);
  expect(await deals(bob)).toEqual([]);
  const without = { ...deal, policies: own.filter((d) => ['Heart', 'Option 1'].some((n) => d.productId === product(n))), removed: [earned('Private')!.id, earned('Marketplace')!.id] };
  expect((await send('POST', '/api/deals', without, bob)).statusCode).toBe(404);
  expect((await send('POST', '/api/deals', without, ann)).statusCode).toBe(200);
  expect(await deals(ann)).toHaveLength(2);
});

it('counts the commission on what went through, at the rate of that day', async () => {
  expect((await call('GET', `/api/pay?week=${monday}`, { cookie: ann.cookie })).statusCode).toBe(403);
  const [a, b] = (await pay()).deals as [Deal, Deal];
  const mark = (id: string, result: string, week = monday) => send('PATCH', `/api/pay/deals/${id}`, { week, result });
  await mark(a.id, 'paid');
  await mark(b.id, 'later');
  const now = await pay();
  expect(now.deals).toMatchObject([{ id: a.id, status: 'paid', agentCents: a.agentCents }]);
  // New rates leave this week as it was.
  await t.database.db.update(productTable).set({ agentRate: 10 }).where(eq(productTable.id, a.productId));
  expect((await pay()).deals[0]!.agentCents).toBe(a.agentCents);
  const next = await pay(addDays(monday, 7));
  expect(next.deals.map((d) => d.id)).toEqual([b.id]);
  // Settled deals are the owner's to change.
  const edit = (money?: object) => ({ ...deal, policies: [{ id: a.id, productId: a.productId, premiumCents: a.premiumCents, money }] });
  expect((await send('POST', '/api/deals', edit(), ann)).statusCode).toBe(403);
  expect((await send('POST', '/api/deals', edit({ receivedCents: 1234, chargebackCents: null }))).statusCode).toBe(200);
  expect((await deals()).find((d) => d.id === a.id)).toMatchObject({ receivedCents: 1234, chargebackCents: null, agentCents: a.agentCents });
  await mark(a.id, 'pending');
  expect((await pay()).deals).toMatchObject([{ id: a.id, status: 'pending' }]);
});

it('keeps a postdated deal for the week its payment is in, and unanswered ones until someone answers', async () => {
  await send('POST', '/api/deals', { ...deal, client: 'Pat Postdated', policies: [{ productId: product('Cancer'), premiumCents: 3000, postdate: '2026-12-16', startsOn: '2027-01-01', paidTo: '2027-02-01' }] }, bob);
  expect((await deals()).find((x) => x.client === 'Pat Postdated')).toMatchObject({ postdate: '2026-12-16', startsOn: '2027-01-01', paidTo: '2027-02-01' });
  expect(await inWeek(monday)).not.toContain('Pat Postdated');
  expect(await inWeek('2026-12-14')).toContain('Pat Postdated');
  expect(await inWeek('2026-12-21')).toContain('Pat Postdated');
});

it('logs reinstated policies as a new deal with its own commission, and keeps them marked when edited', async () => {
  const policies = [{ productId: product('Cancer'), premiumCents: 3000 }];
  await send('POST', '/api/deals', { ...deal, client: 'Rita Reinstated', reinstated: true, policies }, ann);
  const [d] = (await deals(ann)).filter((x) => x.client === 'Rita Reinstated');
  expect(d).toMatchObject({ reinstated: true, status: 'pending' });
  expect(d!.agentCents).toBeGreaterThan(0);
  await send('POST', '/api/deals', { ...deal, client: 'Rita Reinstated', reinstated: d!.reinstated, policies: [{ id: d!.id, ...policies[0]!, premiumCents: 3500 }] }, ann);
  expect((await deals(ann)).find((x) => x.id === d!.id)).toMatchObject({ reinstated: true, premiumCents: 3500 });
  const outcomes = await get<{ name: string; logsDeal: boolean; movesTo: string | null }[]>('/api/outcomes', ann);
  expect(outcomes.find((o) => o.name === 'Reinstated')).toMatchObject({ logsDeal: true, movesTo: 'converted' });
});

it('shows what has happened to the client since', async () => {
  const outcomes = await get<{ id: string; name: string }[]>('/api/outcomes');
  const soldOn = addDays(new Date().toISOString().slice(0, 10), -10);
  await send('POST', '/api/deals', { ...deal, client: 'Old Deal', phone: '5553010077', soldOn, policies: [{ productId: product('Cancer'), premiumCents: 3000 }] }, bob);
  await send('POST', '/api/clients/5553010077/outcome', { outcomeId: outcomes.find((o) => o.name === 'Payment fixed')!.id, name: 'Old Deal' });
  expect((await get<DealPage>('/api/deals?since=2020-01-01')).deals.find((d) => d.client === 'Old Deal')!.since).toBe('Payment fixed');
});

it('works out what the carrier takes back, like its statements do', () => {
  const policy = { productCode: 'CHASPLUS', productKind: null, premiumCents: 5000, lapseDate: null, paidTo: null };
  const summary = (from: string, to: string) => atRisk({ ...policy, lapseDate: '2026-11-28', raw: { ORIGEFFDATE: from, PAIDTODATE: to } }, products, 'TX');
  expect(summary('2026-10-14', '2026-10-14')).toEqual({ cents: 50400, on: '2026-11-28' }); // 9 months at 112%
  expect(summary('2026-09-14', '2026-10-14')?.cents).toBe(44800);
  expect(summary('2025-01-14', '2026-10-14')).toBeNull();
  const statement = { ...policy, productCode: 'DVH FLX Option 1', productKind: 'Dental', raw: { EFFECTIVEDATE: '07/17/2026', PREMIUMDUEDATE: '12/17/2026' } };
  expect(atRisk(statement, products, 'FL')?.cents).toBe(12500); // 4 months were paid: 5 left at 50%
  expect(atRisk({ ...policy, productCode: 'Hospital', raw: {} }, products, 'TX')).toBeNull();
});

it('works out the commission saved on the policies picked, in the state the client lives in', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const phone = '5553010088';
  const row = { phone, firstName: 'Lara', lastName: 'Lapse', email: null, address: null, city: null, state: 'FL', zip: null, dob: null, product: 'CHASPLUS', paidTo: null, lapseDate: addDays(today, 7), premium: '50', paymentStatus: null, lastPayment: null, raw: { POLICYNUMBER: 'X1' } };
  expect((await send('POST', '/api/import', { name: 'Aetna lapses', carrier: 'Aetna', folder: null, fileName: 'a.xlsx', rowsIn: 1, mapping: {}, rows: [row] })).statusCode).toBe(201);
  const outcomes = await get<{ id: string; name: string }[]>('/api/outcomes');
  const outcomeId = outcomes.find((o) => o.name === 'Payment fixed')!.id;
  const fix = (body: object) => send('POST', `/api/clients/${phone}/outcome`, { outcomeId, ...body });
  const saved = async () => (await get<Tracker>(`/api/tracker?since=${encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString())}`)).rows.filter((r) => r.phone === phone);
  // Nobody said which, so it is everything in the carrier's file.
  await fix({ nextDraft: addDays(today, 30) });
  expect(await saved()).toMatchObject([{ nextDraft: addDays(today, 30), savedCents: 48150, takenBackOn: addDays(today, 7), policies: [] }]);
  const { policies } = await get<ClientFile>(`/api/clients/${phone}`);
  const cancer = { id: policies[0]!.id, name: 'Cancer', premiumCents: 5000, months: 2 };
  await fix({ policies: [cancer], state: 'TX' });
  expect(await saved()).toMatchObject([{ savedCents: 50400, takenBackOn: addDays(today, 7), policies: [cancer] }]);
  // One only TLD knows about has earned its commission after 9 months; a new one hasn't.
  const other = { name: 'Dental', premiumCents: 4000, months: 1, carrier: 'AETNA' };
  await fix({ policies: [cancer, { ...other, sold: '2020-01-05' }] });
  expect(await saved()).toMatchObject([{ savedCents: 50400 }]);
  await fix({ policies: [cancer, { ...other, carrier: 'Mutual' }] });
  expect(await saved()).toMatchObject([{ savedCents: 50400 }]);
  await fix({ policies: [cancer, other] });
  expect((await saved())[0]!.savedCents).toBeGreaterThan(50400);
});