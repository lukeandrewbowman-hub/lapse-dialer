import { useQuery } from '@tanstack/react-query';
import { formatCents, productLabel, splitQuotes, STATES, toCents, type ChosenPolicy, type ClientFile, type TldFile } from '@npd/shared';
import { clientQuery, productNamesQuery, productsQuery, tldQuery } from '../lib/queries';

const keyOf = (p: ChosenPolicy) => p.id ?? `${p.name} ${p.premiumCents}`;

/** The policies we know a client has, from the carrier's files and TLD. */
function policiesOf(file: ClientFile | undefined, tld: TldFile | undefined, names: Record<string, string>): ChosenPolicy[] {
  const listed = file?.policies ?? [];
  const sold = tld?.state === 'found' ? splitQuotes(tld.policies, listed, names).active.map((p) => ({ ...p, name: productLabel(p.code, names) })) : [];
  // The same policy can be in several files: the newest counts.
  const inFiles = [...new Map(listed.flatMap((p) => (p.premiumCents ? [[`${p.code} ${p.kind} ${p.premiumCents}`, p] as const] : []))).values()].map((p): ChosenPolicy => {
    const name = productLabel(p.code, names, p.kind);
    const match = sold.findIndex((s) => s.premiumCents === p.premiumCents || s.name === name);
    const [twin] = match < 0 ? [] : sold.splice(match, 1);
    return { id: p.id, name, premiumCents: p.premiumCents!, months: 1, ...(twin?.sold && { sold: twin.sold.slice(0, 10) }) };
  });
  return [...inFiles, ...sold.flatMap((p): ChosenPolicy[] => (p.premiumCents ? [{ name: p.name, premiumCents: p.premiumCents, months: 1, carrier: p.carrier, ...(p.sold && { sold: p.sold.slice(0, 10) }) }] : []))];
}

/** Which policies a payment was for. Until someone chooses, it is those in the carrier's file. */
export function usePaidPolicies(phone: string, on: boolean) {
  const file = useQuery({ ...clientQuery(phone), enabled: on && !!phone }).data;
  const tld = useQuery({ ...tldQuery(phone), enabled: on && !!phone }).data;
  const names = useQuery(productNamesQuery).data ?? {};
  const known = policiesOf(file, tld, names);
  return {
    known, usual: known.filter((p) => p.id),
    state: (tld?.state === 'found' && tld.client.state) || file?.client?.state || '',
    name: (tld?.state === 'found' && tld.client.name) || file?.client?.name || '',
  };
}

const row = 'grid grid-cols-[minmax(0,1fr)_92px_112px_76px] items-center gap-2';

export function PaidPolicies({ known, value, onChange, state, setState }: { known: ChosenPolicy[]; value: ChosenPolicy[]; onChange(value: ChosenPolicy[]): void; state: string; setState(state: string): void }) {
  const products = useQuery(productsQuery).data ?? [];
  const typed = value.filter((p) => !known.some((k) => keyOf(k) === keyOf(p)));
  const change = (p: ChosenPolicy, set: Partial<ChosenPolicy>) => onChange(value.map((v) => (v === p ? { ...v, ...set } : v)));
  const months = (p: ChosenPolicy) => (
    <select className="field" aria-label={`Months paid for ${p.name}`} value={p.months} onChange={(e) => change(p, { months: Number(e.target.value) })}>
      {Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i ? `${i + 1} months` : '1 month'}</option>)}
    </select>
  );
  const total = (p: ChosenPolicy) => <b className="text-right font-mono font-semibold">{formatCents(p.premiumCents * p.months)}</b>;
  return (
    <div className="flex flex-col gap-2 rounded-[10px] bg-canvas p-3">
      <div className="flex items-center gap-2 font-medium">Which policies were fixed?
        <label className="ml-auto flex items-center gap-2 font-normal">State<select className="field w-20" value={state} onChange={(e) => setState(e.target.value)}><option value="">Pick</option>{STATES.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
      </div>
      {known.map((k) => {
        const p = value.find((v) => keyOf(v) === keyOf(k));
        return (
          <div key={keyOf(k)} className={`${row} min-h-9`}>
            <label className="flex min-w-0 cursor-pointer items-center gap-2.5"><input type="checkbox" className="size-4 accent-accent" checked={!!p} onChange={() => onChange(p ? value.filter((v) => v !== p) : [...value, k])} /><span className="truncate">{k.name}</span></label>
            <span className="text-right font-mono text-ink-2">{formatCents(k.premiumCents)}</span>{p ? <>{months(p)}{total(p)}</> : <span />}
          </div>
        );
      })}
      {typed.map((p, i) => (
        <div key={i} className={row}>
          <select className="field" aria-label="Policy" value={p.name} onChange={(e) => change(p, { name: e.target.value })}>
            {!products.some((x) => x.name === p.name) && <option>{p.name}</option>}
            {products.filter((x) => x.active && !x.monthly).map((x) => <option key={x.id}>{x.name}</option>)}
          </select>
          <input className="field text-right font-mono" aria-label="Monthly premium" placeholder="$ a month" inputMode="decimal" autoComplete="off" defaultValue={p.premiumCents ? (p.premiumCents / 100).toFixed(2) : ''} onChange={(e) => change(p, { premiumCents: toCents(e.target.value) ?? 0 })} />
          {months(p)}
          <span className="flex items-center justify-end gap-1">{total(p)}<button type="button" className="cursor-pointer px-1 text-ink-3 hover:text-bad" aria-label={`Remove ${p.name}`} onClick={() => onChange(value.filter((v) => v !== p))}>✕</button></span>
        </div>
      ))}
      <button type="button" className="cursor-pointer self-start font-medium text-accent hover:underline" onClick={() => onChange([...value, { name: 'Cancer', premiumCents: 0, months: 1 }])}>+ Another policy</button>
    </div>
  );
}
