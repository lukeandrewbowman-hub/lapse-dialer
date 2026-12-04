import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type FormEvent } from 'react';
import { STATES, type Product } from '@npd/shared';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { productsQuery } from '../lib/queries';

const columns = 'grid grid-cols-[minmax(0,1fr)_72px_82px_64px_96px_84px] items-center gap-3 px-4';

/** A number that saves when you leave it. Empty means there is none. */
function Num({ label, value, unit, onSave, className = '' }: { label: string; value: number | null | undefined; unit?: '%' | '$'; onSave: (value: number | null) => void; className?: string }) {
  const shown = value == null ? '' : unit === '$' ? `$${value}` : `${value}${unit ?? ''}`;
  return (
    <input className={`field text-right font-mono ${className}`} inputMode="decimal" aria-label={label} key={shown} defaultValue={shown}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      onBlur={(e) => {
        const text = e.target.value.replace(/[%$\s]/g, '');
        const next = text === '' ? null : Number(text);
        if (Number.isNaN(next)) e.target.value = shown;
        else if (next !== (value ?? null)) onSave(next);
      }} />
  );
}

const unit = (p: Product) => (p.monthly ? '$' : '%');

/** What each product pays the business and its agent. */
export function Rates() {
  const client = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState('');
  const query = useQuery(productsQuery);
  const save = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: 'POST' | 'PATCH'; body: object }) => api(path, { method, body }),
    onError: (e) => toast(e.message),
    onSettled: () => Promise.all(['products', 'deals', 'pay'].map((key) => client.invalidateQueries({ queryKey: [key] }))),
  });
  const edit = (p: Product, body: Partial<Product>) => save.mutate({ path: `/products/${p.id}`, method: 'PATCH', body });
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    save.mutate({ path: '/products', method: 'POST', body: Object.fromEntries(new FormData(form)) }, { onSuccess: () => form.reset() });
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto pb-2">
      <form onSubmit={add} className="card mb-3.5 grid grid-cols-[1fr_auto] gap-3 p-4">
        <input className="field" name="name" placeholder="New product" aria-label="New product" maxLength={60} required />
        <button className="btn-primary">Add</button>
      </form>
      <div className="card overflow-hidden">
        <div className={`${columns} table-head`}>
          <span>Product</span><span className="text-right" title="Of one month's premium, or an amount for each deal">Agent</span><span className="text-right" title="Of each month the carrier advances, or an amount every month">Business</span>
          <span className="text-right" title="How many months the carrier advances">Months</span><span /><span />
        </div>
        {query.error && <p className="p-4 text-bad">{query.error.message}</p>}
        {query.data?.map((p) => (
          <Fragment key={p.id}>
            <div data-testid="product-row" className={`${columns} h-12 border-b border-line ${p.active ? '' : 'opacity-60'}`}>
              <input className="field" aria-label={`Name of ${p.name}`} key={p.name} defaultValue={p.name} maxLength={60} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  if (!name) e.target.value = p.name;
                  else if (name !== p.name) edit(p, { name });
                }} />
              <Num label={`Agent rate for ${p.name}`} unit={unit(p)} value={p.agentRate} onSave={(agentRate) => edit(p, { agentRate })} />
              <Num label={`Business rate for ${p.name}`} unit={unit(p)} value={p.businessRate} onSave={(businessRate) => edit(p, { businessRate })} />
              {p.monthly ? <span className="text-right text-ink-2">Monthly</span> : <Num label={`Months for ${p.name}`} value={p.months} onSave={(months) => edit(p, { months: months ?? 9 })} />}
              <button className="btn h-8 px-2" aria-label={`Details of ${p.name}`} aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? '' : p.id)}>Details</button>
              <button className="btn h-8 px-2" onClick={() => edit(p, { active: !p.active })}>{p.active ? 'Turn off' : 'Turn on'}</button>
            </div>
            {open === p.id && (
              <div className="border-b border-line bg-pane p-4">
                <div className="mb-3.5 grid grid-cols-2 gap-3">
                  <label className="flex items-center gap-2 whitespace-nowrap">Paid by
                    <input className="field" key={p.carrier} defaultValue={p.carrier} maxLength={30} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                      onBlur={(e) => {
                        const carrier = e.target.value.trim();
                        if (carrier && carrier !== p.carrier) edit(p, { carrier });
                      }} />
                  </label>
                  <select className="field" aria-label={`How ${p.name} pays`} value={p.monthly ? 'monthly' : 'upfront'} onChange={(e) => edit(p, { monthly: e.target.value === 'monthly' })}>
                    <option value="upfront">Upfront, a percentage of the premium</option>
                    <option value="monthly">Monthly, a set amount</option>
                  </select>
                </div>
                <p className="mb-3 text-ink-2">What the business earns in states where it differs:</p>
                <div className="grid grid-cols-9 gap-2">
                  {STATES.map((s) => (
                    <label key={s} className="flex items-center gap-1"><span className="w-6 shrink-0 font-medium">{s}</span>
                      <Num label={`${s} rate for ${p.name}`} unit={unit(p)} className="h-8 px-1.5" value={p.stateRates[s]} onSave={(rate) => {
                        const stateRates = { ...p.stateRates };
                        if (rate === null) delete stateRates[s];
                        else stateRates[s] = rate;
                        edit(p, { stateRates });
                      }} />
                    </label>
                  ))}
                </div>
              </div>
            )}
          </Fragment>
        ))}
      </div>
    </div>
  );
}
