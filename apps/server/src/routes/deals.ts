import { and, asc, desc, eq, gte, inArray, lte, or, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addDays, commission, dealRange, dealResultSchema, dueWeek, payWeekQuery, saleSchema, type Deal, type DealPage, type PayWeek, type Product, type User } from '@npd/shared';
import type { Db } from '../db';
import { auditLog, clients, deals, outcomeLog, outcomes, products, users } from '../db/schema';
import { HttpError, type Guard } from '../http';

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
        soldOn: d.soldOn, underwriting: d.underwriting, postdate: d.postdate, startsOn: d.startsOn, paidTo: d.paidTo, notes: d.notes, reinstated: d.reinstated, status: d.status, payWeek: d.payWeek,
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

  app.get('/api/pay', async (req): Promise<PayWeek> => {
    await requireUser(req, 'admin');
    const { week } = payWeekQuery.parse(req.query);
    const [listed, people] = await Promise.all([
      listDeals(or(eq(deals.status, 'pending'), eq(deals.payWeek, week))),
      db.select({ id: users.id, name: users.name, active: users.active }).from(users).orderBy(asc(users.name)),
    ]);
    const due = listed.filter((d) => d.status !== 'pending' || dueWeek(d) <= week);
    return {
      deals: due,
      agents: people.filter((p) => p.active || due.some((d) => d.userId === p.id)).map(({ id, name }) => ({ id, name })),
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
}
