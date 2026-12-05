import { useQuery } from '@tanstack/react-query';
import { commission, formatCents, kindOf, STATES, toCents, type ChosenPolicy, type Product } from '@npd/shared';
import { productsQuery } from '../lib/queries';

/** A policy going on the deal. `from` is the client's policy it was picked from. */
export interface DealPolicy {
  from?: string;
  productId: string;
  premiumCents: number;
}

const keyOf = (p: ChosenPolicy) => p.id ?? `${p.name} ${p.premiumCents}`;
/** Our product for a policy in the carrier's file or TLD, when the name says which. */
export const productFor = (name: string, products: Product[]) => {
  const kind = kindOf(name);
  return products.find((p) => p.active && (p.name.toLowerCase() === name.toLowerCase() || (!!kind && kindOf(p.name) === kind)))?.id ?? '';
};

const row = 'grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_96px_84px] items-center gap-2';

/** Which of the client's policies the deal is for, with what each pays. */
export function DealPolicies({ known, value, onChange, state, setState }: { known: ChosenPolicy[]; value: DealPolicy[]; onChange(value: DealPolicy[]): void; state: string; setState(state: string): void }) {
  const products = useQuery(productsQuery).data ?? [];
  const change = (p: DealPolicy, set: Partial<DealPolicy>) => onChange(value.map((v) => (v === p ? { ...v, ...set } : v)));
  const agentPay = (p: DealPolicy) => {
    const product = products.find((x) => x.id === p.productId);
    const cents = product && p.premiumCents ? commission(product, p.premiumCents, state || null).agentCents : null;
    return <span className="text-right font-mono text-good">{cents === null || cents === undefined ? '' : formatCents(cents)}</span>;
  };
  const product = (p: DealPolicy) => (
    <select className="field" aria-label="Product" value={p.productId} onChange={(e) => change(p, { productId: e.target.value })}>
      <option value="">Pick a product</option>
      {products.filter((x) => x.active || x.id === p.productId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
    </select>
  );
  const premium = (p: DealPolicy) => (
    <input className="field text-right font-mono" aria-label="Monthly premium" placeholder="$ a month" inputMode="decimal" autoComplete="off"
      defaultValue={p.premiumCents ? (p.premiumCents / 100).toFixed(2) : ''} onChange={(e) => change(p, { premiumCents: toCents(e.target.value) ?? 0 })} />
  );
  const typed = value.filter((p) => !p.from);
  return (
    <div className="flex flex-col gap-2 rounded-[10px] bg-canvas p-3">
      <div className="flex items-center gap-2 font-medium">Which policies? They go on Deals as a new deal.
        <label className="ml-auto flex items-center gap-2 font-normal">State<select className="field w-20" value={state} onChange={(e) => setState(e.target.value)}><option value="">Pick</option>{STATES.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
      </div>
      {known.map((k) => {
        const p = value.find((v) => v.from === keyOf(k));
        return (
          <div key={keyOf(k)} className={`${row} min-h-9`}>
            <label className="flex min-w-0 cursor-pointer items-center gap-2.5">
              <input type="checkbox" className="size-4 accent-accent" checked={!!p}
                onChange={() => onChange(p ? value.filter((v) => v !== p) : [...value, { from: keyOf(k), productId: productFor(k.name, products), premiumCents: k.premiumCents }])} />
              <span className="truncate">{k.name}</span>
            </label>
            {p ? <>{product(p)}{premium(p)}{agentPay(p)}</> : <><span /><span className="text-right font-mono text-ink-2">{formatCents(k.premiumCents)}</span><span /></>}
          </div>
        );
      })}
      {typed.map((p, i) => (
        <div key={i} className={row}>
          <span className="flex items-center gap-1"><button type="button" className="cursor-pointer px-1 text-ink-3 hover:text-bad" aria-label="Remove policy" onClick={() => onChange(value.filter((v) => v !== p))}>✕</button>Another policy</span>
          {product(p)}{premium(p)}{agentPay(p)}
        </div>
      ))}
      <button type="button" className="cursor-pointer self-start font-medium text-accent hover:underline" onClick={() => onChange([...value, { productId: '', premiumCents: 0 }])}>+ Another policy</button>
    </div>
  );
}
