import { beforeAll, expect, it } from 'vitest';
import { addDays, atRisk, earnedIn, salesOf, statementOf, weekOf, type Deal, type DealPage, type PayWeek, type Product, type StatementLine, type Tracker } from '@npd/shared';
import { testServer } from './helpers';

const { call, user } = testServer();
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

it('counts upfront commissions once, and monthly ones from the next month until the policy ends', () => {
  const sold = { status: 'paid', soldOn: '2026-12-04', postdate: null, endedOn: null, businessCents: 2500, receivedCents: null, chargebackCents: null } as Deal;
  const over = (d: Partial<Deal>) => ['2026-12', '2027-01', '2027-02', '2027-03'].map((m) => earnedIn({ ...sold, ...d }, m));
  expect(over({ monthly: false, receivedCents: 3000, chargebackCents: 1000 })).toEqual([2000, 0, 0, 0]);
  expect(over({ monthly: true })).toEqual([0, 2500, 2500, 2500]);
  expect(over({ monthly: true, endedOn: '2027-02-10' })).toEqual([0, 2500, 2500, 0]);
  expect(over({ monthly: true, startsOn: '2027-02-01' })).toEqual([0, 0, 2500, 2500]);
  expect(over({ monthly: false, chargebackCents: 1000, chargedBackOn: '2027-01-05' })).toEqual([2500, -1000, 0, 0]);
  expect(over({ monthly: true, status: 'failed' })).toEqual([0, 0, 0, 0]);
});

it('knows its weeks', () => {
  expect(weekOf('2026-12-06')).toBe(monday);
  expect(weekOf(monday)).toBe(monday);
  expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
});

it('estimates what each policy earns, with the rate of its state', async () => {
  const heart = product('Heart');
  expect((await send('PATCH', `/api/products/${heart}`, { stateRates: { TX: 110 } }, ann)).statusCode).toBe(403);
  expect(products.find((p) => p.id === heart)!.stateRates).toMatchObject({ TX: 112, WY: 102 });
  expect((await send('PATCH', `/api/products/${heart}`, { stateRates: { TX: 110 } })).statusCode).toBe(200);
  const policies = [{ productId: heart, premiumCents: 5000 }, { productId: product('Option 1'), premiumCents: 4000 }, { productId: product('Private'), premiumCents: 1000 }, { productId: product('Marketplace'), premiumCents: 0 }];
  expect((await send('POST', '/api/deals', { ...deal, policies }, ann)).statusCode).toBe(200);
  const own = await deals(ann);
  const earned = (name: string) => own.find((d) => d.productId === product(name));
  expect(earned('Heart')).toMatchObject({ agent: 'Ann Agent', phone: '5553010001', businessCents: 49500, agentCents: 5000, status: 'pending' });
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

it('pays for what went through, plus base pay', async () => {
  expect((await call('GET', `/api/pay?week=${monday}`, { cookie: ann.cookie })).statusCode).toBe(403);
  const [a, b] = (await pay()).deals as [Deal, Deal];
  const mark = (id: string, result: string, week = monday) => send('PATCH', `/api/pay/deals/${id}`, { week, result });
  await mark(a.id, 'paid');
  await mark(b.id, 'later');
  await send('PATCH', '/api/pay/base', { userId: ann.id, week: monday, weeklyCents: 40000 });
  const now = await pay();
  expect(now.deals).toMatchObject([{ id: a.id, status: 'paid', agentCents: a.agentCents }]);
  expect(now.agents.find((p) => p.id === ann.id)!.baseCents).toBe(40000);
  // A raise and new rates leave this week as it was.
  await send('PATCH', '/api/pay/base', { userId: ann.id, week: addDays(monday, 7), weeklyCents: 50000 });
  await send('PATCH', `/api/products/${a.productId}`, { agentRate: 10 });
  expect((await pay()).agents.find((p) => p.id === ann.id)!.baseCents).toBe(40000);
  expect((await pay()).deals[0]!.agentCents).toBe(a.agentCents);
  const next = await pay(addDays(monday, 7));
  expect(next.deals.map((d) => d.id)).toEqual([b.id]);
  expect(next.agents.find((p) => p.id === ann.id)!.baseCents).toBe(50000);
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

it('shows what has happened to the client since', async () => {
  const outcomes = await get<{ id: string; name: string }[]>('/api/outcomes');
  const soldOn = addDays(new Date().toISOString().slice(0, 10), -10);
  await send('POST', '/api/deals', { ...deal, client: 'Old Deal', phone: '5553010077', soldOn, policies: [{ productId: product('Cancer'), premiumCents: 3000 }] }, bob);
  await send('POST', '/api/clients/5553010077/outcome', { outcomeId: outcomes.find((o) => o.name === 'Payment fixed')!.id, name: 'Old Deal' });
  expect((await get<DealPage>('/api/deals?since=2020-01-01')).deals.find((d) => d.client === 'Old Deal')!.since).toBe('Payment fixed');
});

it('knows which statement a payment is on', () => {
  // Monday to Sunday.
  expect(['11-30', '12-01', '12-02', '12-03', '12-04', '12-05', '12-06'].map((d) => statementOf(`2026-${d}`))).toEqual([
    '2026-12-03', '2026-12-03', '2026-12-03', '2026-12-07', '2026-12-07', '2026-12-07', '2026-12-10',
  ]);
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

it('expects deals, take-backs and fixed payments on the right statements', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const lapse = addDays(today, 7);
  const phone = '5553010088';
  const row = { phone, firstName: 'Lara', lastName: 'Lapse', email: null, address: null, city: null, state: 'FL', zip: null, dob: null, product: 'CHASPLUS', paidTo: null, lapseDate: lapse, premium: '50', paymentStatus: null, lastPayment: null, raw: { POLICYNUMBER: 'X1' } };
  expect((await send('POST', '/api/import', { name: 'Aetna lapses', carrier: 'Aetna', folder: null, fileName: 'a.xlsx', rowsIn: 1, mapping: {}, rows: [row] })).statusCode).toBe(201);
  const path = `/api/statements?since=${today}&until=${addDays(today, 35)}&timeZone=UTC`;
  expect((await call('GET', path, { cookie: ann.cookie })).statusCode).toBe(403);
  await send('POST', '/api/deals', { ...deal, client: 'New Deal', phone, soldOn: today, policies: [{ productId: product('Cancer'), premiumCents: 1000, postdate: addDays(today, 3) }] });
  const lines = async () => (await get<StatementLine[]>(path)).filter((l) => l.phone === phone).map((l) => [l.kind, l.statement, l.cents]);
  const sold = ['deal', statementOf(addDays(today, 3)), 10080];
  const back = ['back', statementOf(lapse), -48150];
  expect(await lines()).toHaveLength(2);
  expect(await lines()).toEqual(expect.arrayContaining([sold, back]));

  const outcomes = await get<{ id: string; name: string }[]>('/api/outcomes');
  const fix = (paymentDate: string) => send('POST', `/api/clients/${phone}/outcome`, { outcomeId: outcomes.find((o) => o.name === 'Payment scheduled')!.id, paymentDate, nextDraft: addDays(today, 30) });
  await fix(addDays(lapse, 10));
  expect(await lines()).toEqual(expect.arrayContaining([sold, back, ['saved', statementOf(addDays(lapse, 10)), 48150]]));
  await fix(addDays(today, 2));
  expect(await lines()).toEqual([sold]);

  // The back payment and the draft after it are checked separately.
  const board = async () => get<Tracker>(`/api/tracker?since=${encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString())}`);
  const { drafts } = await board();
  expect(drafts).toMatchObject([{ phone, nextDraft: addDays(today, 30), savedCents: 48150, takenBackOn: lapse }]);
  await send('PATCH', `/api/payments/${drafts[0]!.id}`, { draft: true, paid: true });
  const after = await board();
  expect(after.drafts).toEqual([]);
  expect(after.payments.filter((p) => p.phone === phone)).toHaveLength(1);
});
