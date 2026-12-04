import { desc, eq, inArray, type SQL } from 'drizzle-orm';
import { atRisk, STATEMENT_CARRIER } from '@npd/shared';
import type { Db } from '../db';
import { campaignEntries as entries, campaigns, clients, entryPolicies, type outcomeLog, outcomes, products } from '../db/schema';
import { fullName } from './queue';

/** Policies in campaigns with the commission we lose if they end, newest campaign first. */
export async function policiesAtRisk(db: Db, where: SQL | undefined) {
  const [rows, rates] = await Promise.all([
    db.select({ policy: entryPolicies, client: clients, campaign: campaigns, outcome: outcomes.name }).from(entryPolicies)
      .innerJoin(entries, eq(entries.id, entryPolicies.entryId)).innerJoin(clients, eq(clients.id, entries.clientId))
      .innerJoin(campaigns, eq(campaigns.id, entries.campaignId)).leftJoin(outcomes, eq(outcomes.id, entries.outcomeId))
      .where(where).orderBy(desc(campaigns.createdAt)),
    db.select().from(products).where(eq(products.carrier, STATEMENT_CARRIER)),
  ]);
  const seen = new Set<string>();
  return rows.flatMap(({ policy, client, campaign, outcome }) => {
    // Aetna's policies are from Continental Life.
    if (campaign.carrier && !/aetna|continental/i.test(campaign.carrier)) return [];
    const risk = atRisk(policy, rates, client.state);
    const number = Object.entries(policy.raw as Record<string, string>).find(([head]) => /^policy[ _]*(number|no|#)$/i.test(head))?.[1];
    const key = number ?? [client.phone, policy.productCode, policy.premiumCents].join('|');
    // A statement can list the same policy more than once.
    if (!risk || seen.has(`${campaign.id} ${key}`)) return [];
    seen.add(`${campaign.id} ${key}`);
    return { ...risk, key, clientId: client.id, client: fullName(client), phone: client.phone, campaignId: campaign.id, campaign: campaign.name, since: campaign.createdAt, outcome };
  });
}

/** The days an outcome's payments are for, soonest first. */
export const paymentsOf = (log: typeof outcomeLog.$inferSelect) => [...(log.paymentDate ? [log.paymentDate] : []), ...log.morePayments].sort();

interface Result {
  clientId: string;
  campaignId: string | null;
  at: Date;
}
/** What each fixed payment keeps us from losing, from the list the client was called in or else their latest one. */
export async function savingsOf(db: Db, results: Result[]) {
  const ids = [...new Set(results.map((r) => r.clientId))];
  const found = new Map<string, Awaited<ReturnType<typeof policiesAtRisk>>>();
  if (ids.length) for (const p of await policiesAtRisk(db, inArray(entries.clientId, ids))) found.set(p.clientId, [...(found.get(p.clientId) ?? []), p]);
  return ({ clientId, campaignId, at }: Result) => {
    const own = found.get(clientId) ?? [];
    const list = own.some((p) => p.campaignId === campaignId) ? campaignId : own.find((p) => p.since <= at)?.campaignId;
    const policies = own.filter((p) => p.campaignId === list);
    return { savedCents: policies.length ? policies.reduce((n, p) => n + p.cents, 0) : null, takenBackOn: policies.flatMap((p) => p.on ?? []).sort()[0] ?? null };
  };
}
