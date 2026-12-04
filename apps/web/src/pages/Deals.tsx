import { keepPreviousData, useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { formatCents, type Deal, type DealPage } from '@npd/shared';
import { DealForm } from '../components/DealForm';
import { DealStatus, Earned } from '../components/DealStatus';
import { useTitle } from '../layout/AppLayout';
import { api } from '../lib/api';
import { dayOf, monthDay } from '../lib/format';
import { PERIODS, range, type Period } from '../lib/periods';
import { meQuery } from '../lib/session';
import { Rates } from './Rates';
import { WeeklyPay } from './WeeklyPay';

/** Agents only have their own deals. The rest is for the owner. */
const TABS = { deals: 'Deals', pay: 'Weekly pay', rates: 'Commission rates' };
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
      {tab === 'rates' && <Rates />}
    </div>
  );
}

const columns = 'grid w-full grid-cols-[minmax(0,1.5fr)_minmax(0,.9fr)_80px_74px_84px_74px_130px] items-center gap-3 px-4 text-left';

function DealList({ admin }: { admin: boolean }) {
  const [period, setPeriod] = useState<Period>('month');
  const [agent, setAgent] = useState('');
  const [open, setOpen] = useState<Deal | 'new' | null>(null);
  const query = useQuery({
    queryKey: ['deals', period],
    queryFn: () => {
      const { since, until } = range(period);
      return api<DealPage>(`/deals?${new URLSearchParams({ since: dayOf(new Date(since)), ...(until && { until: dayOf(new Date(Date.parse(until) - 1)) }) })}`);
    },
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  if (!data) return <p className={query.error ? 'text-bad' : 'text-ink-3'}>{query.error?.message ?? 'Loading…'}</p>;
  const shown = data.deals.filter((d) => !agent || d.userId === agent);
  const alive = shown.filter((d) => d.status !== 'failed');
  const total = (list: Deal[], key: 'premiumCents' | 'businessCents' | 'agentCents' | 'receivedCents' | 'chargebackCents') => formatCents(list.reduce((n, d) => n + (d[key] ?? 0), 0));
  const totals = {
    'Monthly premium': total(alive, 'premiumCents'),
    'Business estimate': total(alive, 'businessCents'),
    [admin ? 'Agent estimate' : 'Your estimate']: total(alive, 'agentCents'),
    'Carriers paid': total(shown, 'receivedCents'),
    'Charged back': total(shown, 'chargebackCents'),
  };
  return (
    <>
      <div className="card grid shrink-0 grid-cols-5 divide-x divide-line py-3.5" title="If every deal that is still open goes through">
        {Object.entries(totals).map(([label, value]) => <div key={label} className="min-w-0 px-4"><div className="truncate text-[12.5px] text-ink-2">{label}</div><div className="mt-0.5 truncate font-mono text-[18px] font-semibold">{value}</div></div>)}
      </div>
      <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex items-center gap-2.5 px-4 py-3">
          <select className="field max-w-36" aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>{Object.entries(PERIODS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
          {admin && <select className="field max-w-48" aria-label="Agent" value={agent} onChange={(e) => setAgent(e.target.value)}><option value="">Everyone</option>{data.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}
          <button className="btn-primary ml-auto" onClick={() => setOpen('new')}>Log a deal</button>
        </div>
        <div className={`${columns} table-head shrink-0`}><span>Client</span><span>Agent</span><span>Signed up</span><span className="text-right">Premium</span><span className="text-right">Business</span><span className="text-right">Agent</span><span>Status</span></div>
        <div className="min-h-0 flex-1 overflow-auto">
          {!shown.length && <p className="p-4 text-ink-3">No deals here yet.</p>}
          {shown.map((d) => (
            <button key={d.id} data-testid="deal-row" className={`${columns} min-h-[54px] cursor-pointer border-b border-line py-1.5 hover:bg-pane disabled:cursor-default disabled:hover:bg-white`}
              disabled={!admin && d.status !== 'pending'} onClick={() => setOpen(d)}>
              <span className="min-w-0"><b className="block truncate font-semibold">{d.client}</b><span className="block truncate text-[12px] text-ink-2">{d.product}</span></span>
              <span className="truncate">{d.agent}</span>
              <span>{monthDay(d.soldOn)}{d.postdate && <span className="block text-[12px] text-ink-3">pays {monthDay(d.postdate)}</span>}</span>
              <span className="text-right font-mono">{formatCents(d.premiumCents)}</span>
              <Earned cents={d.businessCents} />
              <Earned cents={d.agentCents} />
              <span className="min-w-0"><DealStatus deal={d} />{d.since && <span className="block truncate pl-2.5 text-[12px] text-ink-2" title="Latest result on the Tracking page">{d.since}</span>}</span>
            </button>
          ))}
        </div>
      </div>
      {open && <DealForm deal={open === 'new' ? undefined : open} agents={data.agents} close={() => setOpen(null)} />}
    </>
  );
}
