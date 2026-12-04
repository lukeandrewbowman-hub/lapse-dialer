import { keepPreviousData, useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { formatCents, productParts, salesOf, type Deal, type DealPage } from '@npd/shared';
import { DealForm } from '../components/DealForm';
import { DealStatus, Earned } from '../components/DealStatus';
import { useTitle } from '../layout/AppLayout';
import { api } from '../lib/api';
import { dayOf, monthDay } from '../lib/format';
import { PERIODS, range, type Period } from '../lib/periods';
import { productsQuery } from '../lib/queries';
import { meQuery } from '../lib/session';
import { Commissions } from './Commissions';
import { Rates } from './Rates';
import { WeeklyPay } from './WeeklyPay';

/** Agents only have their own deals. The rest is for the owner. */
const TABS = { deals: 'Deals', pay: 'Weekly pay', earned: 'Commissions', rates: 'Rates' };
type Tab = keyof typeof TABS;

export function DealsPage() {
  useTitle('Deals');
  const admin = useSuspenseQuery(meQuery).data?.role === 'admin';
  const [tab, setTab] = useState<Tab>('deals');
  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      {admin && <div role="tablist" className="flex shrink-0 border-b border-line">
        {(Object.keys(TABS) as Tab[]).map((key) => <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className="tab">{TABS[key]}</button>)}
      </div>}
      {tab === 'deals' && <DealList admin={admin} />}
      {tab === 'pay' && <WeeklyPay />}
      {tab === 'earned' && <Commissions />}
      {tab === 'rates' && <Rates />}
    </div>
  );
}

/** Equally wide columns, so more of them fit as the page gets wider. */
const row = 'flex w-full items-center gap-2.5 px-4 text-left';
const cell = 'min-w-0 flex-1';
const number = `${cell} text-right font-mono`;
const wide = 'hidden @5xl:block';
const status = 'w-[124px] shrink-0';
function DealList({ admin }: { admin: boolean }) {
  const [period, setPeriod] = useState<Period>('month');
  const [agent, setAgent] = useState('');
  const [open, setOpen] = useState<Deal[] | 'new' | null>(null);
  const query = useQuery({
    queryKey: ['deals', period],
    queryFn: () => {
      const { since, until } = range(period);
      return api<DealPage>(`/deals?${new URLSearchParams({ since: dayOf(new Date(since)), ...(until && { until: dayOf(new Date(Date.parse(until) - 1)) }) })}`);
    },
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  });
  const products = useQuery(productsQuery).data ?? [];
  const data = query.data;
  if (!data) return <p className={query.error ? 'text-bad' : 'text-ink-3'}>{query.error?.message ?? 'Loading…'}</p>;
  const shown = data.deals.filter((d) => !agent || d.userId === agent);
  const listed = new Set(shown.map((d) => productParts(d.product).product));
  /** The kinds of policy with deals in this list, in their usual order. */
  const sold = [...new Set(products.map((p) => productParts(p.name).product))].filter((name) => listed.has(name));
  const alive = shown.filter((d) => d.status !== 'failed');
  const total = (list: Deal[], key: 'premiumCents' | 'businessCents' | 'agentCents' | 'receivedCents' | 'chargebackCents') => formatCents(list.reduce((n, d) => n + (d[key] ?? 0), 0));
  const totals = {
    'Monthly premium': total(alive, 'premiumCents'),
    'Upfront estimate': total(alive.filter((d) => !d.monthly), 'businessCents'),
    'Every month': total(alive.filter((d) => d.monthly && !d.endedOn), 'businessCents'),
    [admin ? 'Agent estimate' : 'Your estimate']: total(alive, 'agentCents'),
    'Carriers paid': total(shown, 'receivedCents'),
    'Charged back': total(shown, 'chargebackCents'),
  };
  return (
    <>
      <div className="card grid shrink-0 grid-cols-6 divide-x divide-line py-3.5" title="If every deal that is still open goes through">
        {Object.entries(totals).map(([label, value]) => <div key={label} className="min-w-0 px-3.5"><div className="truncate text-[12.5px] text-ink-2">{label}</div><div className="mt-0.5 truncate font-mono text-[16px] font-semibold">{value}</div></div>)}
      </div>
      <div className="card @container flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex items-center gap-2.5 px-4 py-3">
          <select className="field max-w-36" aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>{Object.entries(PERIODS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
          {admin && <select className="field max-w-48" aria-label="Agent" value={agent} onChange={(e) => setAgent(e.target.value)}><option value="">Everyone</option>{data.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}
          <button className="btn-primary ml-auto" onClick={() => setOpen('new')}>Log a deal</button>
        </div>
        <div className={`${row} table-head h-auto min-h-10 shrink-0 py-1.5`}>
          <span className={`${cell} flex-[1.7]`}>Client</span><span className={`${cell} ${wide}`}>Agent</span><span className={`${cell} ${wide}`}>Signed up</span>
          {sold.map((name) => <span key={name} title={name} className={`${cell} line-clamp-3 text-right text-[12px] leading-tight`}>{name}</span>)}
          <span className={`${cell} text-right ${wide}`}>Premium</span><span className={`${cell} text-right`}>Business</span><span className={`${cell} text-right`}>Agent</span><span className={status}>Status</span>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {!shown.length && <p className="p-4 text-ink-3">No deals here yet.</p>}
          {salesOf(shown).map((sale) => {
            const d = sale[0]!;
            const since = sale.find((x) => x.since)?.since;
            return (
              <button key={d.id} data-testid="deal-row" className={`${row} min-h-[54px] cursor-pointer border-b border-line py-1.5 hover:bg-pane disabled:cursor-default disabled:hover:bg-white`}
                disabled={!admin && sale.some((x) => x.status !== 'pending')} onClick={() => setOpen(sale)}>
                <span className={`${cell} flex-[1.7]`}><b className="block truncate font-semibold">{d.client}</b><span className="block truncate text-[12px] text-ink-2 @5xl:hidden">{monthDay(d.soldOn)}{admin && ` · ${d.agent}`}</span></span>
                <span className={`${cell} truncate ${wide}`}>{d.agent}</span>
                <span className={`${cell} ${wide}`}>{monthDay(d.soldOn)}{d.postdate && <span className="block truncate text-[12px] text-ink-3">pays {monthDay(d.postdate)}</span>}</span>
                {sold.map((name) => (
                  <span key={name} className={number}>
                    {sale.filter((x) => productParts(x.product).product === name).map((x) => (
                      <span key={x.id} className={`block ${x.status === 'failed' ? 'text-bad line-through' : ''}`}>{formatCents(x.premiumCents)}
                        {productParts(x.product).option && <span className="block truncate font-sans text-[12px] text-ink-2">{productParts(x.product).option}</span>}</span>
                    ))}
                  </span>
                ))}
                <span className={`${number} ${wide}`}>{total(sale, 'premiumCents')}</span>
                <span className={number}><Earned deals={sale} of="businessCents" /></span>
                <span className={number}><Earned deals={sale} of="agentCents" /></span>
                <span className={status}><DealStatus deals={sale} />{since && <span className="block truncate pl-2.5 text-[12px] text-ink-2" title="Latest result on the Tracking page">{since}</span>}</span>
              </button>
            );
          })}
        </div>
      </div>
      {open && <DealForm sale={open === 'new' ? undefined : open} agents={data.agents} close={() => setOpen(null)} />}
    </>
  );
}
