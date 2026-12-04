import { desc, eq, inArray } from 'drizzle-orm';
import { addDays, atRisk, STATEMENT_CARRIER, type ChosenPolicy, type PaidPolicy } from '@npd/shared';
import type { Db } from '../db';
import { campaignEntries as entries, campaigns, clients, entryPolicies, type outcomeLog, products } from '../db/schema';
import type { Tx } from './queue';

/** Aetna's policies are from Continental Life. Null means we don't know whose it is. */
const ours = (carrier: string | null | undefined) => !carrier || /aetna|continental/i.test(carrier);
const ratesOf = (db: Db | Tx) => db.select().from(products).where(eq(products.carrier, STATEMENT_CARRIER));

/** Policies in campaigns with the commission we lose if they end, newest campaign first. */
async function policiesAtRisk(db: Db, clientIds: string[]) {
  const [rows, rates] = await Promise.all([
    db.select({ policy: entryPolicies, client: clients, campaign: campaigns }).from(entryPolicies)
      .innerJoin(entries, eq(entries.id, entryPolicies.entryId)).innerJoin(clients, eq(clients.id, entries.clientId)).innerJoin(campaigns, eq(campaigns.id, entries.campaignId))
      .where(inArray(entries.clientId, clientIds)).orderBy(desc(campaigns.createdAt)),
    ratesOf(db),
  ]);
  const seen = new Set<string>();
  return rows.flatMap(({ policy, client, campaign }) => {
    const risk = ours(campaign.carrier) && atRisk(policy, rates, client.state);
    const number = Object.entries(policy.raw as Record<string, string>).find(([head]) => /^policy[ _]*(number|no|#)$/i.test(head))?.[1];
    const key = `${campaign.id} ${number ?? [client.phone, policy.productCode, policy.premiumCents].join('|')}`;
    // A statement can list the same policy more than once.
    if (!risk || seen.has(key)) return [];
    seen.add(key);
    return { ...risk, clientId: client.id, campaignId: campaign.id, since: campaign.createdAt };
  });
}

/** The commission each policy an agent picked keeps us from losing, at the rate of the client's state. */
export async function priced(db: Db | Tx, clientId: string, chosen: ChosenPolicy[]): Promise<PaidPolicy[]> {
  if (!chosen.length) return [];
  const ids = chosen.flatMap((p) => p.id ?? []);
  const [[client], rates, known] = await Promise.all([
    db.select({ state: clients.state }).from(clients).where(eq(clients.id, clientId)),
    ratesOf(db),
    ids.length ? db.select().from(entryPolicies).where(inArray(entryPolicies.id, ids)) : [],
  ]);
  return chosen.map((p) => {
    const file = known.find((k) => k.id === p.id);
    const policy = file ?? { productCode: p.name, productKind: null, lapseDate: null, paidTo: addDays(new Date().toISOString().slice(0, 10), -30 * p.months), raw: {} };
    const risk = ours(p.carrier) && atRisk({ ...policy, premiumCents: p.premiumCents, raw: { ...(p.sold && { ISSUEDATE: p.sold }), ...(policy.raw as object) } }, rates, client?.state ?? null);
    return { ...p, savedCents: risk ? risk.cents : null, takenBackOn: risk && file ? risk.on : null };
  });
}

type Log = typeof outcomeLog.$inferSelect;
/** The days an outcome's payments are for, soonest first. */
export const paymentsOf = (log: Log) => [...(log.paymentDate ? [log.paymentDate] : []), ...log.morePayments].sort();

/** What each payment keeps us from losing: on the policies picked, or else all those in the list the client was called in, or their latest one. */
export async function savingsOf(db: Db, results: Log[]) {
  const ids = [...new Set(results.filter((r) => !r.policies.length).map((r) => r.clientId))];
  const found = new Map<string, Awaited<ReturnType<typeof policiesAtRisk>>>();
  if (ids.length) for (const p of await policiesAtRisk(db, ids)) found.set(p.clientId, [...(found.get(p.clientId) ?? []), p]);
  return ({ clientId, campaignId, at, policies }: Log) => {
    const own = found.get(clientId) ?? [];
    const list = own.some((p) => p.campaignId === campaignId) ? campaignId : own.find((p) => p.since <= at)?.campaignId;
    const kept = policies.length
      ? policies.flatMap((p) => (p.savedCents === null ? [] : { cents: p.savedCents, on: p.takenBackOn }))
      : own.filter((p) => p.campaignId === list);
    return { savedCents: kept.length ? kept.reduce((n, p) => n + p.cents, 0) : null, takenBackOn: kept.flatMap((p) => p.on ?? []).sort()[0] ?? null };
  };
}
