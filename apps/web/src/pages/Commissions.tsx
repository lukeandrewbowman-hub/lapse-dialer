import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { earnedIn, formatCents, type DealPage } from '@npd/shared';
import { Title } from '../components/Title';
import { api } from '../lib/api';
import { dayOf } from '../lib/format';

/** What the business earns each month, by who pays it. */
export function Commissions() {
  const today = dayOf(new Date());
  const [year, setYear] = useState(Number(today.slice(0, 4)));
  // Every deal: one sold years ago can still pay monthly.
  const query = useQuery({ queryKey: ['deals', 'all'], queryFn: () => api<DealPage>('/deals?since=2000-01-01') });
  if (!query.data) return <p className={query.error ? 'text-bad' : 'text-ink-3'}>{query.error?.message ?? 'Loading…'}</p>;
  const { deals } = query.data;
  const thisMonth = today.slice(0, 7);
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  const carriers = [...new Set(['Aetna', 'Marketplace', ...deals.map((d) => d.carrier)])];
  const book = deals.filter((d) => d.monthly && d.status !== 'failed' && (!d.endedOn || d.endedOn > today));
  /** Without a carrier, all of them. */
  const earned = (list: string[], carrier = '') =>
    deals.filter((d) => !carrier || d.carrier === carrier).reduce((sum, d) => sum + list.reduce((n, m) => n + earnedIn(d, m), 0), 0);
  const columns = { gridTemplateColumns: `minmax(0,1.2fr) repeat(${carriers.length + 1}, minmax(0,1fr))` };
  const row = (name: string, list: string[], look = '') => (
    <div key={name} data-testid="commission-row" className={`grid min-h-10 flex-1 items-center gap-3 border-b border-line px-4 ${look}`} style={columns}>
      <span>{name}</span>
      {carriers.map((c) => <span key={c} className="text-right font-mono">{formatCents(earned(list, c))}</span>)}
      <b className="text-right font-mono font-semibold">{formatCents(earned(list))}</b>
    </div>
  );
  return (
    <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="px-4 py-3">
        <Title icon="dollar" text={String(year)}>
          <span className="truncate text-ink-2">{book.length} monthly {book.length === 1 ? 'policy' : 'policies'}: <b className="text-ink">{formatCents(book.reduce((n, d) => n + (d.businessCents ?? 0), 0))}</b> a month</span>
          <button className="btn h-8" onClick={() => setYear(year - 1)}>{year - 1}</button>
          <button className="btn h-8" onClick={() => setYear(year + 1)}>{year + 1}</button>
        </Title>
      </div>
      <div className="table-head grid shrink-0 items-center gap-3 px-4" style={columns}><span>Month</span>{carriers.map((c) => <span key={c} className="truncate text-right">{c}</span>)}<span className="text-right">Total</span></div>
      <div className="flex min-h-0 flex-1 flex-col overflow-auto" title="After chargebacks. Estimated until you enter what the carrier paid.">
        {months.map((m) => row(new Date(`${m}-01T00:00`).toLocaleDateString([], { month: 'long' }), [m], m > thisMonth ? 'text-ink-3' : m === thisMonth ? 'bg-canvas' : ''))}
        {row('So far', months.filter((m) => m <= thisMonth), 'bg-pane font-semibold')}
        {row('Whole year, expected', months, 'bg-pane font-semibold')}
      </div>
    </div>
  );
}
