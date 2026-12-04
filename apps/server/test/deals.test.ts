import { beforeAll, expect, it } from 'vitest';
import { addDays, weekOf, type Deal, type DealPage, type PayWeek, type Product } from '@npd/shared';
import { testServer } from './helpers';

const { call, user } = testServer();
type Who = { id: string; cookie: string };
let admin: Who;
let ann: Who;
let bob: Who;
let products: Product[] = [];
const product = (name: string) => products.find((p) => p.name.startsWith(name))!.id;
const get = async <T>(path: string, who = admin) => (await call('GET', path, { cookie: who.cookie })).json() as T;
const send = (method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: object, who = admin) => call(method, path, { cookie: who.cookie, body });

const monday = '2026-11-30';
const deal = { client: 'Rosa Diaz', phone: '(555) 301-0001', state: 'TX', soldOn: '2026-12-01', underwriting: false, postdate: null as string | null, notes: '' };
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
  expect((await send('PATCH', `/api/products/${heart}`, { stateRates: { TX: 112 } }, ann)).statusCode).toBe(403);
  expect((await send('PATCH', `/api/products/${heart}`, { stateRates: { TX: 112 } })).statusCode).toBe(200);
  const policies = [{ productId: heart, premiumCents: 5000 }, { productId: product('Option 1'), premiumCents: 4000 }, { productId: product('Marketplace'), premiumCents: 1000 }];
  expect((await send('POST', '/api/deals', { ...deal, policies }, ann)).statusCode).toBe(201);
  const own = await deals(ann);
  const earned = (name: string) => own.find((d) => d.productId === product(name));
  expect(earned('Heart')).toMatchObject({ agent: 'Ann Agent', phone: '5553010001', businessCents: 50400, agentCents: 5000, status: 'pending' });
  expect(earned('Option 1')).toMatchObject({ businessCents: 21600, agentCents: 2000 });
  expect(earned('Marketplace')).toMatchObject({ businessCents: null, agentCents: null });
  expect(await deals(bob)).toEqual([]);
  expect((await send('DELETE', `/api/deals/${own[0]!.id}`, undefined, bob)).statusCode).toBe(404);
  expect((await send('DELETE', `/api/deals/${earned('Marketplace')!.id}`, undefined, ann)).statusCode).toBe(200);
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
  const edit = { ...deal, productId: a.productId, premiumCents: a.premiumCents };
  expect((await send('PATCH', `/api/deals/${a.id}`, edit, ann)).statusCode).toBe(403);
  expect((await send('PATCH', `/api/deals/${a.id}`, { ...edit, money: { receivedCents: 1234, chargebackCents: null } })).statusCode).toBe(200);
  expect((await deals()).find((d) => d.id === a.id)).toMatchObject({ receivedCents: 1234, chargebackCents: null, agentCents: a.agentCents });
  await mark(a.id, 'pending');
  expect((await pay()).deals).toMatchObject([{ id: a.id, status: 'pending' }]);
});

it('keeps a postdated deal for the week its payment is in, and unanswered ones until someone answers', async () => {
  await send('POST', '/api/deals', { ...deal, client: 'Pat Postdated', postdate: '2026-12-16', policies: [{ productId: product('Cancer'), premiumCents: 3000 }] }, bob);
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
