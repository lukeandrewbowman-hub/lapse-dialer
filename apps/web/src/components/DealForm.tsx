import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { commission, formatCents, formatPhone, STATES, toCents, type Deal, type DealEdit, type NewDeals } from '@npd/shared';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { dayOf } from '../lib/format';
import { productsQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block min-w-0"><span className="mb-1 block text-[12.5px] text-ink-2">{label}</span>{children}</label>
);
const dollars = (cents: number | null) => (cents === null ? '' : (cents / 100).toFixed(2));
const blank = { productId: '', premium: '' };

/** Logs what one client bought, or changes a deal already logged. */
export function DealForm({ deal, agents, close }: { deal?: Deal; agents: { id: string; name: string }[]; close: () => void }) {
  const me = useSuspenseQuery(meQuery).data!;
  const toast = useToast();
  const client = useQueryClient();
  const products = useQuery(productsQuery).data ?? [];
  const [policies, setPolicies] = useState(deal ? [{ productId: deal.productId, premium: dollars(deal.premiumCents) }] : [blank]);
  const [state, setState] = useState(deal?.state ?? '');
  const [postdated, setPostdated] = useState(!!deal?.postdate);
  const save = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: 'POST' | 'PATCH' | 'DELETE'; body?: NewDeals | DealEdit }) => api(path, { method, body }),
    onSuccess: (_, { method }) => {
      void client.invalidateQueries({ queryKey: ['deals'] });
      void client.invalidateQueries({ queryKey: ['pay'] });
      toast(method === 'DELETE' ? 'Deal deleted' : deal ? 'Deal changed' : 'Deal logged');
      close();
    },
    onError: (e) => toast(e.message),
  });
  const change = (i: number, set: Partial<typeof blank>) => setPolicies(policies.map((p, n) => (n === i ? { ...p, ...set } : p)));
  const estimates = policies.flatMap((p) => {
    const product = products.find((x) => x.id === p.productId);
    return product ? commission(product, toCents(p.premium) ?? 0, state || null) : [];
  });
  const sum = (key: 'businessCents' | 'agentCents') => {
    const known = estimates.flatMap((e) => e[key] ?? []);
    return known.length || !estimates.length ? formatCents(known.reduce((n, x) => n + x, 0)) : 'no rate yet';
  };

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const text = (name: string) => String(f.get(name) ?? '').trim();
    const sold = policies.map((p) => ({ productId: p.productId, premiumCents: toCents(p.premium) ?? -1 }));
    if (sold.some((p) => p.premiumCents < 0)) return toast('Enter the monthly premium');
    const body = {
      client: text('client'), phone: text('phone') || null, state: state || null, soldOn: text('soldOn'), underwriting: text('underwriting') === 'yes',
      postdate: postdated ? text('postdate') : null, notes: text('notes'), userId: text('userId') || undefined,
    };
    if (!deal) return save.mutate({ path: '/deals', method: 'POST', body: { ...body, policies: sold } });
    const agentCents = toCents(text('agentCents')) ?? 0;
    const money = f.has('agentCents') ? {
      // Left alone, a changed premium works it out again.
      ...(agentCents !== deal.agentCents && { agentCents }),
      receivedCents: toCents(text('receivedCents')), chargebackCents: toCents(text('chargebackCents')),
    } : undefined;
    save.mutate({ path: `/deals/${deal.id}`, method: 'PATCH', body: { ...body, ...sold[0]!, money } });
  }
  return (
    <div className="fixed inset-0 z-30 grid place-items-center bg-navy-2/45 backdrop-blur-[3px]">
      <form role="dialog" aria-label={deal ? 'Edit deal' : 'Log a deal'} onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && !(e.target instanceof HTMLOptionElement) && close()}
        className="flex max-h-[95vh] w-[680px] max-w-[95vw] flex-col gap-3.5 overflow-auto rounded-2xl bg-white p-5 shadow-pop">
        <div className="text-[16px] font-semibold">{deal ? 'Edit deal' : 'Log a deal'}</div>
        <div className="grid grid-cols-[1.4fr_1fr_90px] gap-2.5">
          <Field label="Client"><input className="field" name="client" required maxLength={100} autoFocus autoComplete="off" defaultValue={deal?.client} /></Field>
          <Field label="Phone"><input className="field" name="phone" inputMode="tel" autoComplete="off" defaultValue={deal?.phone ? formatPhone(deal.phone) : ''} /></Field>
          <Field label="State"><select className="field" value={state} onChange={(e) => setState(e.target.value)}><option value="">Pick</option>{STATES.map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
        </div>
        <div className="grid grid-cols-4 gap-2.5">
          <Field label="Sign-up date"><input type="date" className="field px-2" name="soldOn" required defaultValue={deal?.soldOn ?? dayOf(new Date())} /></Field>
          <Field label="Approval"><select className="field" name="underwriting" defaultValue={deal?.underwriting ? 'yes' : 'no'}><option value="no">Right away</option><option value="yes">Underwriting</option></select></Field>
          <Field label="First payment"><select className="field" value={postdated ? 'later' : 'now'} onChange={(e) => setPostdated(e.target.value === 'later')}><option value="now">Paid today</option><option value="later">Postdated</option></select></Field>
          {postdated && <Field label="Payment date"><input type="date" className="field px-2" name="postdate" required defaultValue={deal?.postdate ?? ''} /></Field>}
        </div>
        <div className="rounded-[10px] bg-canvas p-3">
          {policies.map((p, i) => (
            <div key={i} className="mb-2 flex items-center gap-2">
              <select className="field flex-1" aria-label="Product" required value={p.productId} onChange={(e) => change(i, { productId: e.target.value })}>
                <option value="">Pick a product</option>
                {products.filter((x) => x.active || x.id === p.productId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
              <input className="field max-w-32 text-right font-mono" aria-label="Monthly premium" placeholder="$ a month" inputMode="decimal" required autoComplete="off" value={p.premium} onChange={(e) => change(i, { premium: e.target.value })} />
              {policies.length > 1 && <button type="button" className="size-8 cursor-pointer rounded-lg text-ink-2 hover:bg-white" aria-label="Remove policy" onClick={() => setPolicies(policies.filter((_, n) => n !== i))}>✕</button>}
            </div>
          ))}
          <div className="flex min-h-6 items-center">
            {!deal && policies.length < 10 && <button type="button" className="cursor-pointer font-medium text-accent hover:underline" onClick={() => setPolicies([...policies, blank])}>+ Add another policy</button>}
            <span className="ml-auto text-ink-2" data-testid="estimate">Business <b className="text-ink">{sum('businessCents')}</b> · Agent <b className="text-ink">{sum('agentCents')}</b></span>
          </div>
        </div>
        {me.role === 'admin' && (
          <div className="grid grid-cols-4 gap-2.5">
            <Field label="Agent">
              <select className="field" name="userId" defaultValue={deal?.userId ?? me.id}>
                {deal && !agents.some((a) => a.id === deal.userId) && <option value={deal.userId}>{deal.agent}</option>}
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
            {deal?.status === 'paid' && <>
              <Field label="Agent's commission"><input className="field text-right font-mono" name="agentCents" inputMode="decimal" defaultValue={dollars(deal.agentCents)} /></Field>
              <Field label="Carrier paid us"><input className="field text-right font-mono" name="receivedCents" inputMode="decimal" defaultValue={dollars(deal.receivedCents)} /></Field>
              <Field label="Charged back"><input className="field text-right font-mono" name="chargebackCents" inputMode="decimal" defaultValue={dollars(deal.chargebackCents)} /></Field>
            </>}
          </div>
        )}
        <textarea className="field h-16 shrink-0 resize-none py-2" name="notes" placeholder="Notes (optional)" aria-label="Notes" defaultValue={deal?.notes ?? ''} />
        <div className="flex justify-end gap-2">
          {deal && <button type="button" className="btn mr-auto text-bad" onClick={() => confirm(`Delete ${deal.client}'s deal?`) && save.mutate({ path: `/deals/${deal.id}`, method: 'DELETE' })}>Delete</button>}
          <button type="button" className="btn" onClick={close}>Cancel</button>
          <button className="btn-primary" disabled={save.isPending}>Save</button>
        </div>
      </form>
    </div>
  );
}
