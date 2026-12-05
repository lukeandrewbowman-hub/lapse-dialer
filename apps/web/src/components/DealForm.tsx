import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { commission, formatCents, formatPhone, STATES, toCents, type Deal, type Sale } from '@npd/shared';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { celebrate } from '../lib/celebrate';
import { dayOf } from '../lib/format';
import { productsQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block min-w-0"><span className="mb-1 block text-[12.5px] text-ink-2">{label}</span>{children}</label>
);
const dollars = (cents: number | null) => (cents === null ? '' : (cents / 100).toFixed(2));

/** A policy as typed. `was` is the deal it came from. */
interface Policy {
  was?: Deal;
  productId: string;
  premium: string;
  agent: string;
  received: string;
  back: string;
  backOn: string;
  ended: string;
  /** Empty means the sign-up date. */
  draft: string;
  starts: string;
  paidTo: string;
}
const blank: Policy = { productId: '', premium: '', agent: '', received: '', back: '', backOn: '', ended: '', draft: '', starts: '', paidTo: '' };
const typed = (d: Deal): Policy => ({
  was: d, productId: d.productId, premium: dollars(d.premiumCents), agent: dollars(d.agentCents), received: dollars(d.receivedCents), back: dollars(d.chargebackCents), backOn: d.chargedBackOn ?? '', ended: d.endedOn ?? '',
  draft: d.postdate ?? '', starts: d.startsOn ?? '', paidTo: d.paidTo ?? '',
});

/** Logs what one client bought, or changes what was logged. */
export function DealForm({ sale, agents, close }: { sale?: Deal[]; agents: { id: string; name: string }[]; close: () => void }) {
  const me = useSuspenseQuery(meQuery).data!;
  const toast = useToast();
  const client = useQueryClient();
  const products = useQuery(productsQuery).data ?? [];
  const deal = sale?.[0];
  const [policies, setPolicies] = useState(() => sale?.map(typed) ?? [blank]);
  const [state, setState] = useState(deal?.state ?? '');
  const [soldOn, setSoldOn] = useState(deal?.soldOn ?? dayOf(new Date()));
  const admin = me.role === 'admin';
  const save = useMutation({
    mutationFn: (body: Sale) => api('/deals', { method: 'POST', body }),
    onSuccess: (_, body) => {
      void client.invalidateQueries({ queryKey: ['deals'] });
      void client.invalidateQueries({ queryKey: ['pay'] });
      void client.invalidateQueries({ queryKey: ['dashboard'] });
      if (!deal) celebrate();
      toast(!body.policies.length ? 'Deal deleted' : deal ? 'Deal changed' : `Deal written! ${sum('agentCents')} commission`);
      close();
    },
    onError: (e) => toast(e.message),
  });
  const change = (i: number, set: Partial<Policy>) => setPolicies(policies.map((p, n) => (n === i ? { ...p, ...set } : p)));
  const estimates = policies.flatMap((p) => {
    const product = products.find((x) => x.id === p.productId);
    return product ? { ...commission(product, toCents(p.premium) ?? 0, state || null), monthly: product.monthly } : [];
  });
  const sum = (key: 'businessCents' | 'agentCents', list = estimates) => {
    const known = list.flatMap((e) => e[key] ?? []);
    return known.length || !list.length ? formatCents(known.reduce((n, x) => n + x, 0)) : '–';
  };
  const monthly = estimates.filter((e) => e.monthly);
  const upfront = estimates.filter((e) => !e.monthly);
  const business = [(upfront.length > 0 || !monthly.length) && sum('businessCents', upfront), monthly.length > 0 && `${sum('businessCents', monthly)} a month`].filter(Boolean).join(' + ');

  function submit(event: FormEvent<HTMLFormElement>, remove = false) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const text = (name: string) => String(f.get(name) ?? '').trim();
    if (!remove && policies.some((p) => toCents(p.premium) === null)) return toast('Enter the monthly premium');
    const kept = remove ? [] : policies;
    save.mutate({
      client: text('client'), phone: text('phone') || null, state: state || null, soldOn, underwriting: text('underwriting') === 'yes', notes: text('notes'), userId: text('userId') || undefined, reinstated: deal?.reinstated ?? false,
      removed: (sale ?? []).filter((d) => !kept.some((p) => p.was?.id === d.id)).map((d) => d.id),
      policies: kept.map((p) => ({
        id: p.was?.id, productId: p.productId, premiumCents: toCents(p.premium)!,
        postdate: p.draft && p.draft !== soldOn ? p.draft : null, startsOn: p.starts || null, paidTo: p.paidTo || null,
        money: admin && p.was?.status === 'paid' ? {
          // Left alone, a changed premium works it out again.
          ...(p.agent !== dollars(p.was.agentCents) && { agentCents: toCents(p.agent) ?? 0 }),
          receivedCents: toCents(p.received), chargebackCents: toCents(p.back), chargedBackOn: toCents(p.back) ? p.backOn || dayOf(new Date()) : null, endedOn: p.ended || null,
        } : undefined,
      })),
    });
  }
  const amount = (i: number, key: 'agent' | 'received' | 'back', label: string) => (
    <Field label={label}><input className="field h-8 text-right font-mono" inputMode="decimal" autoComplete="off" value={policies[i]![key]} onChange={(e) => change(i, { [key]: e.target.value })} /></Field>
  );
  const date = (i: number, key: 'draft' | 'starts' | 'paidTo' | 'backOn' | 'ended', label: string, shown = policies[i]![key]) => (
    <Field label={label}><input type="date" className="field h-8 px-2" value={shown} onChange={(e) => change(i, { [key]: e.target.value })} /></Field>
  );
  return (
    <div className="fixed inset-0 z-30 grid place-items-center bg-navy-2/45 backdrop-blur-[3px]">
      <form role="dialog" aria-label={deal ? 'Edit deal' : 'Log a deal'} onKeyDown={(e) => e.key === 'Escape' && !(e.target instanceof HTMLOptionElement) && close()}
        onSubmit={(e) => {
          const remove = (e.nativeEvent as SubmitEvent).submitter?.dataset.remove === 'yes';
          if (remove && !confirm(`Delete ${deal!.client}'s deal?`)) return e.preventDefault();
          submit(e, remove);
        }}
        className="flex max-h-[95vh] w-[720px] max-w-[95vw] flex-col gap-3.5 overflow-auto rounded-2xl bg-card p-5 shadow-pop">
        <div className="text-[16px] font-semibold">{deal ? 'Edit deal' : 'Log a deal'}</div>
        <div className="grid grid-cols-[1.4fr_1fr_90px] gap-2.5">
          <Field label="Client"><input className="field" name="client" required maxLength={100} autoFocus autoComplete="off" defaultValue={deal?.client} /></Field>
          <Field label="Phone"><input className="field" name="phone" inputMode="tel" autoComplete="off" defaultValue={deal?.phone ? formatPhone(deal.phone) : ''} /></Field>
          <Field label="State"><select className="field" value={state} onChange={(e) => setState(e.target.value)}><option value="">Pick</option>{STATES.map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
        </div>
        <div className={`grid gap-2.5 ${admin ? 'grid-cols-3' : 'grid-cols-2'}`}>
          <Field label="Sign-up date"><input type="date" className="field px-2" required value={soldOn} onChange={(e) => setSoldOn(e.target.value)} /></Field>
          <Field label="Approval"><select className="field" name="underwriting" defaultValue={deal?.underwriting ? 'yes' : 'no'}><option value="no">Right away</option><option value="yes">Underwriting</option></select></Field>
          {admin && (
            <Field label="Agent">
              <select className="field" name="userId" defaultValue={deal?.userId ?? me.id}>
                {deal && !agents.some((a) => a.id === deal.userId) && <option value={deal.userId}>{deal.agent}</option>}
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
          )}
        </div>
        <div className="rounded-[10px] bg-canvas p-3">
          {policies.map((p, i) => (
            <div key={p.was?.id ?? i} className="mb-2">
              <div className="flex items-center gap-2">
                <select className="field flex-1" aria-label="Product" required value={p.productId} onChange={(e) => change(i, { productId: e.target.value })}>
                  <option value="">Pick a product</option>
                  {products.filter((x) => x.active || x.id === p.productId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
                <input className="field max-w-32 text-right font-mono" aria-label="Monthly premium" placeholder="$ a month" inputMode="decimal" required autoComplete="off" value={p.premium} onChange={(e) => change(i, { premium: e.target.value })} />
                {policies.length > 1 && <button type="button" className="size-8 cursor-pointer rounded-lg text-ink-2 hover:bg-card" aria-label="Remove policy" onClick={() => setPolicies(policies.filter((_, n) => n !== i))}>✕</button>}
              </div>
              <div className="mt-1.5 mb-3 grid grid-cols-3 gap-2">
                {date(i, 'draft', 'First draft', p.draft || soldOn)}
                {date(i, 'starts', 'Coverage starts')}
                {date(i, 'paidTo', 'Paid up to')}
                {admin && p.was?.status === 'paid' && <>
                  {amount(i, 'agent', "Agent's commission")}
                  {p.was.monthly ? date(i, 'ended', 'Policy ended') : amount(i, 'received', 'Carrier paid us')}
                  <div className="grid grid-cols-2 gap-2">{amount(i, 'back', 'Charged back')}{date(i, 'backOn', 'On')}</div>
                </>}
              </div>
            </div>
          ))}
          <div className="flex min-h-6 items-center">
            {policies.length < 10 && <button type="button" className="cursor-pointer font-medium text-accent hover:underline" onClick={() => setPolicies([...policies, blank])}>+ Add another policy</button>}
            <span className="ml-auto text-ink-2" data-testid="estimate">Business <b className="text-ink">{business}</b> · Agent <b className="text-ink">{sum('agentCents')}</b></span>
          </div>
        </div>
        <Field label="Notes"><input className="field" name="notes" maxLength={2000} autoComplete="off" defaultValue={deal?.notes ?? ''} /></Field>
        <div className="flex flex-row-reverse gap-2">
          <button className="btn-primary" disabled={save.isPending}>Save</button>
          <button type="button" className="btn" onClick={close}>Cancel</button>
          {deal && <button className="btn mr-auto text-bad" formNoValidate data-remove="yes" disabled={save.isPending}>Delete</button>}
        </div>
      </form>
    </div>
  );
}
