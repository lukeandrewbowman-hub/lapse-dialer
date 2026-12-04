import type { ReactNode } from 'react';
import type { IconName } from './Icon';

/** The icon of each tracked outcome, in their order. */
const ICONS = ['shield', 'repeat', 'star'] as const satisfies IconName[];
export const iconOf = (index: number) => ICONS[index % ICONS.length]!;

/** "Payment fixed" becomes "Payment fixes". */
export const pluralOf = (outcome: string) => (/^payment fixed$/i.test(outcome) ? 'Payment fixes' : /s$/i.test(outcome) ? outcome : `${outcome}s`);

/** The page's totals, in one quiet line. */
export function Figures({ totals }: { totals: Record<string, ReactNode> }) {
  return (
    <div className="grid shrink-0 auto-cols-fr grid-flow-col gap-4 border-b border-line px-4 py-3">
      {Object.entries(totals).map(([label, value]) => <div key={label} className="min-w-0"><b className="block font-mono text-[17px] leading-6 font-semibold">{value}</b><span className="block truncate text-[12px] text-ink-2">{label}</span></div>)}
    </div>
  );
}
