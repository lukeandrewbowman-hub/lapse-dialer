import { formatCents, type Deal } from '@npd/shared';
import { daysUntil } from '../lib/format';
import { TONES } from '../lib/outcomeColors';

type Tone = keyof typeof TONES;
function standing(d: Deal): [string, Tone] {
  if (d.chargebackCents) return ['Charged back', 'red'];
  if (d.endedOn && daysUntil(d.endedOn) <= 0) return ['Ended', 'gray'];
  if (d.status === 'paid') return ['Went through', 'green'];
  if (d.status === 'failed') return ["Didn't go through", 'red'];
  if (d.underwriting) return ['Underwriting', 'yellow'];
  return d.postdate && daysUntil(d.postdate) > 0 ? ['Postdated', 'yellow'] : ['Pending', 'gray'];
}

/** Where a client's policies stand, in a few words. */
export function DealStatus({ deals }: { deals: Deal[] }) {
  const all = deals.map(standing);
  const same = all.every(([text]) => text === all[0]![0]);
  const [text, tone]: [string, Tone] = same ? all[0]! : [`${deals.filter((d) => d.status === 'paid').length} of ${deals.length} through`, 'yellow'];
  return <span title={same ? undefined : deals.map((d, i) => `${d.product}: ${all[i]![0]}`).join('\n')}
    className={`inline-block max-w-full truncate rounded-full px-2.5 py-0.5 align-middle text-[12px] font-semibold ${TONES[tone].strong}`}>{text}</span>;
}

/** Policies' commissions together. Those without a rate, or that didn't go through, don't count. */
export function Earned({ deals, of }: { deals: Deal[]; of: 'businessCents' | 'agentCents' }) {
  const add = (list: Deal[]) => list.reduce((n, d) => n + (d[of] ?? 0), 0);
  const alive = deals.filter((d) => d.status !== 'failed');
  const known = (alive.length ? alive : deals).filter((d) => d[of] !== null);
  if (!known.length) return <span className="text-ink-3" title="No commission rate yet">No rate</span>;
  if (of === 'agentCents') return <>{formatCents(add(known))}</>;
  const monthly = known.filter((d) => d.monthly);
  const upfront = known.filter((d) => !d.monthly);
  return <>{upfront.length > 0 && formatCents(add(upfront))}{monthly.length > 0 && <span className={upfront.length ? 'block text-[12px] whitespace-nowrap text-ink-2' : ''}>{upfront.length > 0 && '+'}{formatCents(add(monthly))}/mo</span>}</>;
}
