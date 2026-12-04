import type { ClientFile, TldPolicy } from './api';

/** Heart attack, Cancer or Dental, when a product's name or code gives it away. */
export function kindOf(text: unknown): string | null {
  const t = String(text ?? '');
  if (/heart|stroke|cardi|hosplus/i.test(t)) return 'Heart attack';
  if (/chas|cancer|onco/i.test(t)) return 'Cancer';
  if (/dental|vision|hearing|\bdvh\b/i.test(t)) return 'Dental';
  return null;
}

/** What agents see for a product: the team's own name for its code, then its kind, then the code itself. */
export const productLabel = (code: string | null | undefined, names: Record<string, string>, kind?: string | null): string =>
  names[(code ?? '').toUpperCase()] ?? kind ?? kindOf(code) ?? (code || 'Policy');

/**
 * Agents sometimes leave a sold policy marked as quoted in TLD. When the carrier's file has the policy, it was sold:
 * it moves to `active`, at the price the carrier charges.
 */
export function splitQuotes(tld: TldPolicy[], carrier: Pick<ClientFile['policies'][number], 'code' | 'kind' | 'premiumCents'>[], names: Record<string, string>) {
  const active = tld.filter((p) => !p.quoted);
  let quoted = tld.filter((p) => p.quoted);
  for (const c of carrier) {
    const label = productLabel(c.code, names, c.kind);
    /** 0 for another policy; higher is surer. Codes differ between the two, so the price can settle it. */
    const match = (p: TldPolicy) => {
      const other = productLabel(p.code, names);
      const samePrice = !!c.premiumCents && c.premiumCents === p.premiumCents;
      if ((kindOf(label) ?? label).toLowerCase() === (kindOf(other) ?? other).toLowerCase()) return samePrice ? 3 : 2;
      return samePrice && !(kindOf(label) && kindOf(other)) ? 1 : 0;
    };
    if (active.some(match)) continue;
    const best = quoted.filter(match).sort((a, b) => match(b) - match(a))[0];
    if (!best) continue;
    quoted = quoted.filter((p) => p !== best);
    active.push({ ...best, quoted: false, premiumCents: c.premiumCents || best.premiumCents });
  }
  return { active, quoted };
}
