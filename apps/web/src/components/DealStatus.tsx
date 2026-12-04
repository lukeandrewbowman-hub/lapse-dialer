import { formatCents, type Deal } from '@npd/shared';
import { daysUntil } from '../lib/format';
import { TONES } from '../lib/outcomeColors';

function standing(d: Deal): [string, keyof typeof TONES] {
  if (d.chargebackCents) return ['Charged back', 'red'];
  if (d.status === 'paid') return ['Went through', 'green'];
  if (d.status === 'failed') return ["Didn't go through", 'red'];
  if (d.underwriting) return ['Underwriting', 'yellow'];
  return d.postdate && daysUntil(d.postdate) > 0 ? ['Postdated', 'yellow'] : ['Pending', 'gray'];
}

/** Where a deal stands, in a few words. */
export function DealStatus({ deal }: { deal: Deal }) {
  const [text, tone] = standing(deal);
  return <span className={`inline-block max-w-full truncate rounded-full px-2.5 py-0.5 align-middle text-[12px] font-semibold ${TONES[tone].strong}`}>{text}</span>;
}

/** A commission, when its product has a rate. */
export const Earned = ({ cents }: { cents: number | null }) =>
  <span className="text-right font-mono">{cents === null ? <span className="text-ink-3" title="This product has no commission rate yet">No rate</span> : formatCents(cents)}</span>;
