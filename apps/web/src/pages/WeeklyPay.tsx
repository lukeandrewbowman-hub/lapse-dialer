import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type ReactNode } from 'react';
import { addDays, formatCents, productParts, salesOf, toCents, weekOf, type Deal, type DealStatus as Status, type PayWeek } from '@npd/shared';
import { DealForm } from '../components/DealForm';
import { DealStatus, Earned } from '../components/DealStatus';
import { Title } from '../components/Title';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { dayOf, monthDay } from '../lib/format';

const people = 'grid grid-cols-[minmax(0,1fr)_100px_110px_120px_110px] items-center gap-3 px-4';
const list = 'grid grid-cols-[minmax(0,1.3fr)_minmax(0,.8fr)_84px_80px_84px_224px] items-center gap-3 px-4';

/** The owner says which deals went through, and each agent's pay follows. */
export function WeeklyPay() {
  const [week, setWeek] = useState(() => weekOf(dayOf(new Date())));
  const [agent, setAgent] = useState('');
  /** The client whose policies are answered one by one. */
  const [open, setOpen] = useState('');
  const [editing, setEditing] = useState<Deal[] | null>(null);
  const client = useQueryClient();
  const toast = useToast();
  const query = useQuery({ queryKey: ['pay', week], queryFn: () => api<PayWeek>(`/pay?week=${week}`), placeholderData: keepPreviousData });
  const save = useMutation({
    mutationFn: (changes: { path: string; body: object }[]) => Promise.all(changes.map(({ path, body }) => api(path, { method: 'PATCH', body: { week, ...body } }))),
    onError: (e) => toast(e.message),
    onSettled: () => Promise.all(['pay', 'deals'].map((key) => client.invalidateQueries({ queryKey: [key] }))),
  });
  const data = query.data;
  if (!data) return <p className={query.error ? 'text-bad' : 'text-ink-3'}>{query.error?.message ?? 'Loading…'}</p>;

  // While another week loads, the old one is still on screen.
  const busy = save.isPending || query.isPlaceholderData;
  const mark = (deals: Deal[], result: Status | 'later') => {
    save.mutate(deals.map((d) => ({ path: `/pay/deals/${d.id}`, body: { result } })));
    if (result === 'paid' && deals.some((d) => d.agentCents === null)) toast('No commission rate yet: click the client to enter the amount');
  };
  /** One line: a client's policies together, or one of them under its name. */
  const answers = (deals: Deal[], apart: boolean, more: ReactNode, product?: string) => {
    const d = deals[0]!;
    return (
      <div key={d.id} data-testid="pay-deal" className={`${list} border-b border-line py-1.5 ${product ? 'min-h-11 bg-pane' : 'min-h-[54px]'}`}>
        {product ? <span className="col-span-3 truncate pl-4">{product}</span> : <>
          <span className="min-w-0"><button className="block max-w-full cursor-pointer truncate text-left font-semibold hover:text-accent" title="Change this deal" onClick={() => setEditing(deals)}>{d.client}</button>
            <span className="block truncate text-[12px] text-ink-2" title={deals.map((x) => x.product).join('\n')}>{more} {deals.map((x) => productParts(x.product).option || x.product).join(', ')}</span></span>
          <span className="truncate">{d.agent}</span>
          <span>{monthDay(d.soldOn)}<span className="block truncate text-[12px] text-ink-3">{d.postdate ? `pays ${monthDay(d.postdate)}` : d.underwriting && 'Underwriting'}</span></span>
        </>}
        <span className="text-right font-mono">{formatCents(deals.reduce((n, x) => n + x.premiumCents, 0))}</span>
        <span className="text-right font-mono"><Earned deals={deals} of="agentCents" /></span>
        {apart ? <span><DealStatus deals={deals} /></span> : d.status === 'pending' ? (
          <span className="flex gap-1.5">
            <button className="btn-primary h-8 flex-1 px-2" disabled={busy} onClick={() => mark(deals, 'paid')}>Yes</button>
            <button className="btn h-8 flex-1 px-2" disabled={busy} onClick={() => mark(deals, 'failed')}>No</button>
            <button className="btn h-8 px-2.5" disabled={busy} onClick={() => mark(deals, 'later')}>Next week</button>
          </span>
        ) : (
          <span className="flex min-w-0 items-center gap-2"><DealStatus deals={deals} /><button className="ml-auto cursor-pointer text-accent hover:underline" disabled={busy} onClick={() => mark(deals, 'pending')}>Undo</button></span>
        )}
      </div>
    );
  };
  const agents = data.agents.map((a) => {
    const own = data.deals.filter((d) => d.userId === a.id);
    const commission = own.reduce((n, d) => n + (d.status === 'paid' ? (d.agentCents ?? 0) : 0), 0);
    return { ...a, commission, waiting: own.filter((d) => d.status === 'pending').length, total: commission + a.baseCents };
  });
  const sum = (key: 'commission' | 'baseCents' | 'total') => formatCents(agents.reduce((n, a) => n + a[key], 0));
  // Those still to answer come first.
  const settled = (sale: Deal[]) => Number(sale.every((d) => d.status !== 'pending'));
  const shown = salesOf(data.deals.filter((d) => !agent || d.userId === agent)).sort((a, b) => settled(a) - settled(b));
  return (
    <>
      <div className="card flex max-h-[50%] shrink-0 flex-col overflow-hidden">
        <div className="px-4 py-3">
          <Title icon="calendar" text={`${monthDay(week)} to ${monthDay(addDays(week, 6))}`}>
            <button className="btn h-8" onClick={() => setWeek(addDays(week, -7))}>Week before</button>
            <button className="btn h-8" onClick={() => setWeek(addDays(week, 7))}>Week after</button>
          </Title>
        </div>
        <div className={`${people} table-head shrink-0`}><span>Agent</span><span className="text-right">To answer</span><span className="text-right">Commission</span><span className="pr-3 text-right">Base pay</span><span className="text-right">To pay</span></div>
        <div className="min-h-0 overflow-auto">
          {agents.map((a) => (
            <div key={a.id} data-testid="pay-row" className={`${people} h-11 border-b border-line ${agent === a.id ? 'bg-canvas' : ''}`}>
              <button className="cursor-pointer truncate text-left font-semibold hover:text-accent" aria-pressed={agent === a.id} onClick={() => setAgent(agent === a.id ? '' : a.id)}>{a.name}</button>
              <span className={`text-right font-mono ${a.waiting ? 'font-semibold text-[#b36a08]' : 'text-ink-3'}`}>{a.waiting}</span>
              <span className="text-right font-mono">{formatCents(a.commission)}</span>
              <input className="field h-8 text-right font-mono" aria-label={`Weekly base pay for ${a.name}`} title="Stays the same until you change it" inputMode="decimal" disabled={query.isPlaceholderData}
                key={`${week} ${a.baseCents}`} defaultValue={(a.baseCents / 100).toFixed(2)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                onBlur={(e) => {
                  const weeklyCents = toCents(e.target.value) ?? 0;
                  if (weeklyCents !== a.baseCents) save.mutate([{ path: '/pay/base', body: { userId: a.id, weeklyCents } }]);
                }} />
              <b className="text-right font-mono font-semibold">{formatCents(a.total)}</b>
            </div>
          ))}
        </div>
        <div className={`${people} h-11 shrink-0 bg-pane font-semibold`}>
          <span>Total</span><span className="text-right font-mono">{agents.reduce((n, a) => n + a.waiting, 0)}</span><span className="text-right font-mono">{sum('commission')}</span>
          <span className="pr-3 text-right font-mono">{sum('baseCents')}</span><span className="text-right font-mono">{sum('total')}</span>
        </div>
      </div>
      <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className={`${list} table-head shrink-0`}><span>Client</span><span>Agent</span><span>Signed up</span><span className="text-right">Premium</span><span className="text-right">Commission</span><span>Did it go through?</span></div>
        <div className="min-h-0 flex-1 overflow-auto">
          {!shown.length && <p className="p-4 text-ink-3">No deals this week.</p>}
          {shown.map((sale) => {
            const several = sale.length > 1;
            // One answer for all a client's policies, or one for each.
            const apart = several && (open === sale[0]!.id || sale.some((d) => d.status !== sale[0]!.status));
            return (
              <Fragment key={sale[0]!.id}>
                {answers(sale, apart, several && <button className="cursor-pointer text-accent hover:underline" aria-expanded={apart} onClick={() => setOpen(open === sale[0]!.id ? '' : sale[0]!.id)}>{sale.length} policies</button>)}
                {apart && sale.map((d) => answers([d], false, null, d.product))}
              </Fragment>
            );
          })}
        </div>
      </div>
      {editing && <DealForm sale={editing} agents={data.agents} close={() => setEditing(null)} />}
    </>
  );
}
