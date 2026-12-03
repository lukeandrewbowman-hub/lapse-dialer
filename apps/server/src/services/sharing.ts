import { and, eq, inArray, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import { auditLog, campaignEntries as entries, campaigns, clients, doNotCall, type outcomes } from '../db/schema';
import { firstAndLast } from './people';
import { fullName, type Tx } from './queue';

type Client = typeof clients.$inferSelect;
type Entry = Pick<typeof entries.$inferSelect, 'id' | 'clientId' | 'outcomeAt'>;
type Outcome = Pick<typeof outcomes.$inferSelect, 'name' | 'isFinal' | 'movesTo'>;

/** These say something about a phone number, so they don't follow the person to another one. */
const ABOUT_NUMBER = /number|service|disconnect/i;

/** Names repeat, so birth date, zip code and state must not differ, and at least one must match. */
function agree(a: Client, b: Client) {
  const facts = [[a.dob, b.dob], [a.zip?.slice(0, 5), b.zip?.slice(0, 5)], [a.state, b.state]].filter(([x, y]) => x && y);
  return facts.length > 0 && facts.every(([x, y]) => x === y);
}

/** The same person under another phone number. */
async function otherNumbers(tx: Tx, clientId: string) {
  const [me] = await tx.select().from(clients).where(eq(clients.id, clientId));
  const name = me && firstAndLast(fullName(me));
  if (!name) return [];
  const alike = await tx.select().from(clients).where(and(
    ne(clients.id, clientId),
    sql`regexp_replace(lower(concat_ws(' ', ${clients.firstName}, ${clients.lastName})), '[^a-z ]', '', 'g') like ${`${name.replace(' ', '%')}%`}`,
  ));
  return alike.filter((c) => firstAndLast(fullName(c)) === name && agree(me, c));
}

/**
 * Puts a decision about someone on their places in the other campaigns too, so nobody calls them again there.
 * Unanswered calls stay in their own list. Copies keep the same `outcomeAt`, which is how a later change finds them.
 */
export async function shareOutcome(tx: Tx, userId: string, entry: Entry, outcome: Outcome, set: Partial<typeof entries.$inferInsert>) {
  if (!outcome.isFinal && !entry.outcomeAt) return;
  const others = ABOUT_NUMBER.test(outcome.name) ? [] : await otherNumbers(tx, entry.clientId);
  if (outcome.movesTo === 'dnc') {
    for (const { phone } of others) {
      const added = await tx.insert(doNotCall).values({ phone, reason: outcome.name, addedBy: userId }).onConflictDoNothing().returning();
      if (added.length) await tx.insert(auditLog).values({ userId, action: 'dnc.add', targetType: 'phone', targetId: phone });
    }
  }
  await tx.update(entries).set(set).where(and(
    ne(entries.id, entry.id),
    inArray(entries.clientId, [entry.clientId, ...others.map((c) => c.id)]),
    inArray(entries.campaignId, tx.select({ id: campaigns.id }).from(campaigns).where(isNull(campaigns.archivedAt))),
    or(
      entry.outcomeAt ? eq(entries.outcomeAt, entry.outcomeAt) : undefined,
      outcome.isFinal ? notInArray(entries.status, ['converted', 'dnc']) : undefined,
    ),
  ));
}
