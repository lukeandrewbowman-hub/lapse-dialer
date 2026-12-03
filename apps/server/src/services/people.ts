import type { FindPhonesBody } from '@npd/shared';
import type { Matcher } from './matcher';
import type { Person, Tld } from './tld';

export type Wanted = FindPhonesBody['people'][number];

const SUFFIX = /^(jr|sr|ii|iii|iv)\.?$/i;
/** First and last name only: files and TLD disagree on middle initials. */
function firstAndLast(name: string) {
  const words = name.toLowerCase().replace(/['’.]/g, '').split(/[^a-z]+/).filter((w) => w.length > 1 && !SUFFIX.test(w));
  return words.length > 1 ? `${words[0]} ${words.at(-1)}` : '';
}

/** A client's phone number from TLD, or null unless we're sure it's them. Claude settles the unclear ones. */
export async function findPhone(tld: Tld, matcher: Matcher | null, wanted: Wanted): Promise<string | null> {
  const holder = wanted.policyNumber ? await tld.holder(wanted.policyNumber) : null;
  if (holder) return holder.phone;
  const lastName = wanted.name.trim().split(/\s+/).filter((w) => !SUFFIX.test(w)).at(-1) ?? '';
  const people = lastName.length > 1 ? await tld.people(lastName) : [];
  const key = firstAndLast(wanted.name);
  const inState = (p: Person) => !wanted.state || !p.state || p.state === wanted.state;
  const same = people.filter((p) => key && firstAndLast(p.name) === key && inState(p));
  if (same.length === 1) return same[0]!.phone;
  const options = (same.length ? same : [...people].sort((a, b) => Number(inState(b)) - Number(inState(a)))).slice(0, 40);
  if (!matcher || !options.length) return null;
  const choice = await matcher.person(wanted, options).catch(() => 0);
  return options[choice - 1]?.phone ?? null;
}
