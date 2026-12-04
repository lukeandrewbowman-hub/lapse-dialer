import { and, asc, desc, eq, gte, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  addDays, basePaySchema, commission, dealRange, dealResultSchema, dueWeek, payWeekQuery, productSchema, saleSchema, STATEMENT_CARRIER, statementOf, statementRange,
  type Deal, type DealPage, type PayWeek, type Product, type StatementLine, type User,
} from '@npd/shared';
import type { Db } from '../db';
import { auditLog, basePay, campaigns, clients, deals, outcomeLog, outcomes, products, users } from '../db/schema';
import { HttpError, type Guard } from '../http';
import { paymentsOf, policiesAtRisk } from '../services/savings';

const params = z.object({ id: z.uuid() });

/** Agents log their own deals. Admins see everyone's, mark what went through, and see the pay. */
export function dealRoutes(app: FastifyInstance, db: Db, requireUser: Guard) {
  const audit = (userId: string, action: string, detail: object) => db.insert(auditLog).values({ userId, action, targetType: 'deal', detail });

  async function listDeals(where: SQL | undefined): Promise<Deal[]> {
    const rows = await db.select({ d: deals, p: products, agent: users.name }).from(deals)
      .innerJoin(products, eq(products.id, deals.productId)).innerJoin(users, eq(users.id, deals.userId))
      .where(where).orderBy(desc(deals.soldOn), desc(deals.createdAt), asc(products.sortOrder));
    const phones = [...new Set(rows.flatMap((r) => r.d.phone ?? []))];
    const results = phones.length
      ? await db.selectDistinctOn([clients.phone], { phone: clients.phone, log: outcomeLog, name: outcomes.name }).from(outcomeLog)
          .innerJoin(clients, eq(clients.id, outcomeLog.clientId)).innerJoin(outcomes, eq(outcomes.id, outcomeLog.outcomeId))
          .where(and(eq(outcomes.tracked, true), inArray(clients.phone, phones))).orderBy(clients.phone, desc(outcomeLog.at))
      : [];
    const latest = new Map(results.map((r) => [r.phone, r]));
    return rows.map(({ d, p, agent }) => {
      const estimate = commission(p, d.premiumCents, d.state);
      const r = latest.get(d.phone ?? '');
      const since = r && r.log.at.toISOString().slice(0, 10) > d.soldOn ? (r.log.paid === null ? r.name : `${r.name}, ${r.log.paid ? 'went through' : "didn't go through"}`) : null;
      return {
        id: d.id, userId: d.userId, agent, client: d.client, phone: d.phone, state: d.state, productId: d.productId, product: p.name, carrier: p.carrier, monthly: p.monthly, endedOn: d.endedOn, premiumCents: d.premiumCents,
        soldOn: d.soldOn, underwriting: d.underwriting, postdate: d.postdate, startsOn: d.startsOn, paidTo: d.paidTo, notes: d.notes, status: d.status, payWeek: d.payWeek,
        businessCents: d.businessCents ?? estimate.businessCents, agentCents: d.agentCents ?? estimate.agentCents,
        receivedCents: d.receivedCents, chargebackCents: d.chargebackCents, chargedBackOn: d.chargedBackOn, since,
      };
    });
  }

  async function productOf(id: string) {
    const [row] = await db.select().from(products).where(eq(products.id, id));
    if (!row) throw new HttpError(400, 'Pick a product.');
    return row;
  }

  /** Someone else's deal looks the same as none at all. Once it has been paid out, only an admin can change it. */
  async function editable(user: User, id: string) {
    const [deal] = await db.select().from(deals).where(eq(deals.id, id));
    if (!deal || (deal.userId !== user.id && user.role !== 'admin')) throw new HttpError(404, 'That deal is no longer listed.');
    if (deal.status !== 'pending' && user.role !== 'admin') throw new HttpError(403, 'This deal is already settled. Ask an admin to change it.');
    return deal;
  }

  const productList = (): Promise<Product[]> =>
    db.select({
      id: products.id, name: products.name, carrier: products.carrier, monthly: products.monthly, agentRate: products.agentRate, businessRate: products.businessRate,
      months: products.months, stateRates: products.stateRates, active: products.active,
    }).from(products).orderBy(asc(products.sortOrder), asc(products.name));

  app.get('/api/products', async (req) => {
    await requireUser(req);
    return productList();
  });

  app.post('/api/products', async (req, reply) => {
    const user = await requireUser(req, 'admin');
    const { name } = productSchema.required({ name: true }).parse(req.body);
    const [row] = await db.insert(products).values({ name, sortOrder: await db.$count(products) }).onConflictDoNothing().returning();
    if (!row) throw new HttpError(409, 'There is already a product with that name.');
    await audit(user.id, 'product.create', { name });
    reply.status(201);
    return { id: row.id };
  });

  app.patch('/api/products/:id', async (req) => {
    const user = await requireUser(req, 'admin');
    const { id } = params.parse(req.params);
    const change = productSchema.parse(req.body);
    const old = await productOf(id);
    if (change.name && (await db.select().from(products).where(eq(products.name, change.name))).some((p) => p.id !== id)) {
      throw new HttpError(409, 'There is already a product with that name.');
    }
    if (Object.keys(change).length) await db.update(products).set(change).where(eq(products.id, id));
    await audit(user.id, 'product.update', { name: old.name, ...(change.name && { to: change.name }) });
    return { ok: true };
  });

  app.get('/api/deals', async (req): Promise<DealPage> => {
    const user = await requireUser(req);
    const { since, until } = dealRange.parse(req.query);
    const everyone = user.role === 'admin';
    return {
      deals: await listDeals(and(gte(deals.soldOn, since), until ? lte(deals.soldOn, until) : undefined, everyone ? undefined : eq(deals.userId, user.id))),
      agents: everyone ? await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.active, true)).orderBy(asc(users.name)) : [],
    };
  });

  /** Logs, changes and removes a client's policies in one go. */
  app.post('/api/deals', async (req) => {
    const user = await requireUser(req);
    const admin = user.role === 'admin';
    const { policies, removed, userId, ...shared } = saleSchema.parse(req.body);
    const sale = { ...shared, notes: shared.notes || null };
    const old = new Map<string, typeof deals.$inferSelect>();
    for (const id of [...removed, ...policies.flatMap((p) => p.id ?? [])]) old.set(id, await editable(user, id));
    const rates = new Map<string, Awaited<ReturnType<typeof productOf>>>();
    for (const p of policies) rates.set(p.productId, await productOf(p.productId));
    const owner = admin ? userId : undefined;
    await db.transaction(async (tx) => {
      if (removed.length) await tx.delete(deals).where(inArray(deals.id, removed));
      for (const { id, money, ...policy } of policies) {
        const was = id && old.get(id);
        if (!was) {
          await tx.insert(deals).values({ ...sale, ...policy, userId: owner ?? user.id });
          continue;
        }
        const priced = policy.productId !== was.productId || policy.premiumCents !== was.premiumCents || sale.state !== was.state;
        const estimate = commission(rates.get(policy.productId)!, policy.premiumCents, sale.state);
        await tx.update(deals).set({
          ...sale,
          ...policy,
          ...(owner && { userId: owner }),
          ...(was.status === 'paid' && priced && { businessCents: estimate.businessCents, agentCents: estimate.agentCents ?? 0 }),
          // A new payment date decides the week again.
          ...(was.status === 'pending' && policy.postdate !== was.postdate && { payWeek: null }),
          ...(admin && money),
        }).where(eq(deals.id, was.id));
      }
    });
    for (const id of removed) await audit(user.id, 'deal.delete', { client: old.get(id)!.client, premiumCents: old.get(id)!.premiumCents });
    return { ok: true };
  });

  /** What the carrier's next statements should say: new deals, commission it takes back, and commission that returns. */
  app.get('/api/statements', async (req): Promise<StatementLine[]> => {
    await requireUser(req, 'admin');
    const { since, until, timeZone } = statementRange.parse(req.query);
    const from = addDays(since, -4);
    const recent = new Date(Date.parse(since) - 120 * 864e5);
    const [listed, policies, fixes] = await Promise.all([
      listDeals(or(sql`coalesce(${deals.postdate}, ${deals.soldOn}) between ${from}::date and ${until}::date`, gte(deals.chargedBackOn, from))),
      policiesAtRisk(db, gte(campaigns.createdAt, recent)),
      db.select({ log: outcomeLog }).from(outcomeLog).innerJoin(outcomes, eq(outcomes.id, outcomeLog.outcomeId))
        .where(and(gte(outcomeLog.at, recent), eq(outcomes.movesTo, 'converted'))).orderBy(asc(outcomeLog.at)),
    ]);
    const dayOf = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
    const lines: StatementLine[] = [];
    const add = (line: Omit<StatementLine, 'statement'>) => {
      const statement = statementOf(line.date);
      if (statement >= since && statement <= until) lines.push({ statement, ...line });
    };
    const charged = new Set<string | null>();
    for (const d of listed) {
      if (d.monthly || d.carrier !== STATEMENT_CARRIER) continue;
      const { client, phone } = d;
      const waiting = d.underwriting && d.status === 'pending';
      if (d.status !== 'failed') add({ kind: 'deal', date: d.postdate ?? d.soldOn, client, phone, detail: waiting ? `${d.product}, in underwriting` : d.product, cents: waiting ? null : (d.receivedCents ?? d.businessCents) });
      if (!d.chargebackCents || !d.chargedBackOn) continue;
      add({ kind: 'back', date: d.chargedBackOn, client, phone, detail: d.product, cents: -d.chargebackCents });
      charged.add(phone);
    }
    const seen = new Set<string>();
    for (const p of policies) {
      if (!p.on || seen.has(p.key) || charged.has(p.phone) || /already paid/i.test(p.outcome ?? '')) continue;
      seen.add(p.key);
      const fix = fixes.find(({ log }) => log.clientId === p.clientId && log.at >= p.since && log.paid !== false && log.nextPaid !== false)?.log;
      // Several payments only bring a policy up to date with the last one.
      const paidOn = fix && (paymentsOf(fix).at(-1) ?? dayOf(fix.at));
      if (paidOn && paidOn <= p.on) continue;
      const line = { client: p.client, phone: p.phone, detail: p.campaign };
      add({ ...line, kind: 'back', date: p.on, cents: -p.cents });
      if (paidOn) add({ ...line, kind: 'saved', date: paidOn, cents: p.cents });
    }
    return lines.sort((a, b) => a.statement.localeCompare(b.statement) || a.kind.localeCompare(b.kind) || a.client.localeCompare(b.client));
  });

  app.get('/api/pay', async (req): Promise<PayWeek> => {
    await requireUser(req, 'admin');
    const { week } = payWeekQuery.parse(req.query);
    const [listed, people, pay] = await Promise.all([
      listDeals(or(eq(deals.status, 'pending'), eq(deals.payWeek, week))),
      db.select({ id: users.id, name: users.name, active: users.active }).from(users).orderBy(asc(users.name)),
      db.selectDistinctOn([basePay.userId]).from(basePay).where(lte(basePay.startsOn, week)).orderBy(basePay.userId, desc(basePay.startsOn)),
    ]);
    const due = listed.filter((d) => d.status !== 'pending' || dueWeek(d) <= week);
    const base = new Map(pay.map((p) => [p.userId, p.weeklyCents]));
    return {
      deals: due,
      agents: people.filter((p) => p.active || due.some((d) => d.userId === p.id)).map(({ id, name }) => ({ id, name, baseCents: base.get(id) ?? 0 })),
    };
  });

  app.patch('/api/pay/deals/:id', async (req) => {
    await requireUser(req, 'admin');
    const { week, result } = dealResultSchema.parse(req.body);
    const [deal] = await db.select().from(deals).where(eq(deals.id, params.parse(req.params).id));
    if (!deal) throw new HttpError(404, 'That deal is no longer listed.');
    const estimate = commission(await productOf(deal.productId), deal.premiumCents, deal.state);
    await db.update(deals).set({
      status: result === 'later' ? 'pending' : result,
      payWeek: result === 'later' ? addDays(week, 7) : result === 'pending' ? null : week,
      businessCents: result === 'paid' ? estimate.businessCents : null,
      agentCents: result === 'paid' ? (estimate.agentCents ?? 0) : null,
    }).where(eq(deals.id, deal.id));
    return { ok: true };
  });

  /** From this week on, so past weeks keep what they were. */
  app.patch('/api/pay/base', async (req) => {
    const user = await requireUser(req, 'admin');
    const { userId, week, weeklyCents } = basePaySchema.parse(req.body);
    const [person] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
    if (!person) throw new HttpError(404, 'No such user.');
    await db.insert(basePay).values({ userId, startsOn: week, weeklyCents }).onConflictDoUpdate({ target: [basePay.userId, basePay.startsOn], set: { weeklyCents } });
    await audit(user.id, 'pay.base', { name: person.name, weeklyCents, week });
    return { ok: true };
  });
}
