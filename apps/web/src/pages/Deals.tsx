import { keepPreviousData, useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { formatCents, productParts, salesOf, type Deal, type DealPage } from '@npd/shared';
import { DealForm } from '../components/DealForm';
import { DealStatus, Earned } from '../components/DealStatus';
import { Icon } from '../components/Icon';
import { Figures } from '../components/Wins';
import { useTitle } from '../layout/AppLayout';
import { api } from '../lib/api';
import { dayOf, monthDay } from '../lib/format';
import { PERIODS, range, type Period } from '../lib/periods';
import { meQuery } from '../lib/session';
import { WeeklyPay } from './WeeklyPay';

/** Agents only have their own deals. What each agent earned is for the owner. */
const TABS = { deals: 'Deals', pay: 'Agent commission' };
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
    </div>
  );
}

const row = 'grid grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_84px_92px_84px_136px] items-center gap-4 px-4';
/** "Dental, Vision & Hearing" is "Dental" in the list. */
const shortName = (d: Deal) => productParts(d.product).product.split(/,| &/)[0]!;
const details = (d: Deal) => [d.product, formatCents(d.premiumCents), d.postdate && `drafts ${monthDay(d.postdate)}`, d.startsOn && `starts ${monthDay(d.startsOn)}`, d.paidTo && `paid to ${monthDay(d.paidTo)}`, d.since && `since then: ${d.since}`].filter(Boolean).join(' · ');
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
  const data = query.data;
  if (!data) return <p className={query.error ? 'text-bad' : 'text-ink-3'}>{query.error?.message ?? 'Loading…'}</p>;
  const shown = data.deals.filter((d) => !agent || d.userId === agent);
  const alive = shown.filter((d) => d.status !== 'failed');
  const total = (list: Deal[], key: 'premiumCents' | 'businessCents' | 'agentCents' | 'receivedCents' | 'chargebackCents') => formatCents(list.reduce((n, d) => n + (d[key] ?? 0), 0));
  const monthly = alive.filter((d) => d.monthly && !d.endedOn);
  const totals = {
    Deals: salesOf(alive).length,
    'Monthly premium': total(alive, 'premiumCents'),
    [admin ? 'Business commission' : 'For the business']: total(alive.filter((d) => !d.monthly), 'businessCents'),
    ...(monthly.length && { 'Every month': total(monthly, 'businessCents') }),
    [admin ? 'Agent commission' : 'Your commission']: total(alive, 'agentCents'),
  };
  return (
    <>
      <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex items-center gap-2.5 px-4 py-3">
          <select className="field max-w-36" aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>{Object.entries(PERIODS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
          {admin && <select className="field max-w-48" aria-label="Agent" value={agent} onChange={(e) => setAgent(e.target.value)}><option value="">Everyone</option>{data.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}
          <button className="btn-good ml-auto h-10 px-5" onClick={() => setOpen('new')}><Icon name="plus" className="size-4" />Log a deal</button>
        </div>
        <Figures totals={totals} />
        <div className={`${row} table-head shrink-0`}><span>Client</span><span>Policies</span><span className="text-right">Premium</span><span className="text-right">Business</span><span className="text-right">{admin ? 'Agent' : 'You'}</span><span>Status</span></div>
        <div className="min-h-0 flex-1 overflow-auto">
          {!shown.length && <p className="p-4 text-ink-3">No deals here yet.</p>}
          {salesOf(shown).map((sale) => {
            const d = sale[0]!;
            const money = `text-right font-mono ${sale.every((x) => x.status === 'failed') ? 'text-ink-3 line-through' : ''}`;
            return (
              <button key={d.id} data-testid="deal-row" className={`${row} h-14 w-full cursor-pointer border-b border-line text-left hover:bg-pane disabled:cursor-default disabled:hover:bg-card`}
                disabled={!admin && sale.some((x) => x.status !== 'pending')} onClick={() => setOpen(sale)}>
                <span className="min-w-0"><b className="block truncate font-semibold">{d.client}</b><span className="block truncate text-[12px] text-ink-2">{monthDay(d.soldOn)}{admin && ` · ${d.agent}`}</span></span>
                <span className="min-w-0 truncate" title={sale.map(details).join('\n')}>{d.reinstated && <span className="mr-1.5 text-[12px] font-semibold text-ink-2">Reinstated</span>}{[...new Set(sale.map(shortName))].join(', ')}</span>
                <span className={money}>{total(sale, 'premiumCents')}</span>
                <span className={money}><Earned deals={sale} of="businessCents" /></span>
                <span className={`font-semibold ${money.includes('line') ? '' : 'text-good'} ${money}`}><Earned deals={sale} of="agentCents" /></span>
                <span><DealStatus deals={sale} /></span>
              </button>
            );
          })}
        </div>
      </div>
      {open && <DealForm sale={open === 'new' ? undefined : open} agents={data.agents} close={() => setOpen(null)} />}
    </>
  );
}
