import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { formatPhone, type Tracker } from '@npd/shared';
import { Title } from '../components/Title';
import { useTitle } from '../layout/AppLayout';
import { usePhone } from '../layout/PhoneProvider';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { dateTime, daysUntil, shortDay } from '../lib/format';
import { TONES } from '../lib/outcomeColors';

const PERIODS = { today: 'Today', week: 'This week', month: 'This month', last: 'Last month', year: 'This year' };
type Period = keyof typeof PERIODS;

function range(period: Period): { since: string; until?: string } {
  const d = new Date();
  const [y, m, day] = [d.getFullYear(), d.getMonth(), d.getDate()];
  const since = {
    today: new Date(y, m, day),
    week: new Date(y, m, day - ((d.getDay() + 6) % 7)), // weeks start on Monday
    month: new Date(y, m, 1),
    last: new Date(y, m - 1, 1),
    year: new Date(y, 0, 1),
  }[period];
  return { since: since.toISOString(), ...(period === 'last' && { until: new Date(y, m, 1).toISOString() }) };
}

const list = 'grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,.9fr)_minmax(0,1.1fr)_minmax(0,1.3fr)] items-center gap-3 px-4';

const dues = 'grid grid-cols-[minmax(0,1fr)_minmax(0,.9fr)_minmax(0,1fr)_140px_196px] items-center gap-3 px-4';

function useCheckPayment() {
  const toast = useToast();
  const { refresh } = usePhone();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; date?: string; paid?: boolean | null }) => api(`/payments/${id}`, { method: 'PATCH', body }),
    onSuccess: (_, { paid }) => {
      refresh();
      toast(paid ? 'Marked successful' : 'Saved');
    },
    onError: (e) => toast(e.message),
  });
}

/** Scheduled payments, until someone says whether each went through. */
function Payments({ payments, nameOf }: { payments: Tracker['payments']; nameOf: (userId: string) => string }) {
  const check = useCheckPayment();
  return (
    <>
      <div className={`${dues} table-head shrink-0`}><span>Client</span><span>Agent</span><span>Campaign</span><span>Payment date</span><span>Did it go through?</span></div>
      <div className="min-h-0 flex-1 overflow-auto">
        {!payments.length && <p className="p-4 text-ink-3">No scheduled payments to check.</p>}
        {payments.map((p) => (
          <div key={p.id} data-testid="payment-row" className={`${dues} h-12 border-b border-line`}>
            <Link to="/clients/$phone" params={{ phone: p.phone }} title={formatPhone(p.phone)} className="truncate font-semibold hover:text-accent">{p.client}</Link>
            <span className="truncate">{nameOf(p.userId)}</span>
            <span className="truncate text-ink-2" title={p.campaign ?? undefined}>{p.campaign ?? 'No campaign'}</span>
            <input type="date" className="field h-8 px-2" aria-label={`Payment date for ${p.client}`} defaultValue={p.paymentDate ?? ''}
              onBlur={(e) => e.target.value && e.target.value !== p.paymentDate && check.mutate({ id: p.id, date: e.target.value })} />
            <span className="flex gap-1.5">
              <button className={`h-8 flex-1 px-2 ${p.paymentDate && daysUntil(p.paymentDate) <= 0 ? 'btn-primary' : 'btn'}`} disabled={check.isPending} onClick={() => check.mutate({ id: p.id, paid: true })}>Payment successful</button>
              <button className="btn h-8 px-2.5" aria-label={`Payment failed for ${p.client}`} title="It didn't go through" disabled={check.isPending} onClick={() => check.mutate({ id: p.id, paid: false })}>✕</button>
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

export function TrackingPage() {
  useTitle('Tracking');
  const [period, setPeriod] = useState<Period>('month');
  /** Empty means everyone, or every outcome. */
  const [agent, setAgent] = useState('');
  const [outcome, setOutcome] = useState('');
  const [checking, setChecking] = useState(true);
  const check = useCheckPayment();
  const query = useQuery({
    queryKey: ['tracker', period],
    queryFn: () => api<Tracker>(`/tracker?${new URLSearchParams(range(period))}`),
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  if (!data) return <p className={query.error ? 'text-bad' : 'text-ink-3'}>{query.error?.message ?? 'Loading…'}</p>;

  const matching = (userId: string, outcomeId: string) => data.rows.filter((r) => (!userId || r.userId === userId) && (!outcomeId || r.outcomeId === outcomeId));
  const shown = matching(agent, outcome);
  const nameOf = (id: string) => data.agents.find((a) => a.id === id)?.name ?? '';
  const outcomeOf = (id: string) => data.outcomes.find((o) => o.id === id);
  const agents = data.agents.map((a) => ({ ...a, total: matching(a.id, '').length })).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const columns = { gridTemplateColumns: `minmax(0,1fr) repeat(${data.outcomes.length}, minmax(0,1.15fr)) minmax(0,.6fr)` };
  /** One row of numbers. Each number lists its clients below. */
  const numbers = (userId: string, name: string) => ['', ...data.outcomes.map((o) => o.id), 'total'].map((key, i) => {
    const id = key === 'total' ? '' : key;
    const picked = !checking && agent === userId && outcome === id;
    const pick = () => {
      setAgent(userId);
      setOutcome(id);
      setChecking(false);
    };
    if (!i) return <button key={key} className="cursor-pointer truncate text-left font-semibold hover:text-accent" onClick={pick}>{name}</button>;
    const n = matching(userId, id).length;
    return (
      <button key={key} aria-label={`${name}, ${outcomeOf(id)?.name ?? 'total'}: ${n}`} aria-pressed={picked} onClick={pick}
        className={`ml-auto h-8 min-w-10 cursor-pointer rounded-lg px-2.5 text-right font-mono ${picked ? 'bg-navy text-white' : `hover:bg-tint ${n ? '' : 'text-ink-3'}`}`}>{n}</button>
    );
  });
  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      <div className="card flex max-h-[50%] shrink-0 flex-col overflow-hidden">
        <div className="px-4 py-3">
          <Title icon="chart" text="Results by agent">
            <select className="field w-36" aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
              {Object.entries(PERIODS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </Title>
        </div>
        <div className="table-head grid shrink-0 items-center gap-3 px-4" style={columns}>
          <span>Agent</span>{data.outcomes.map((o) => <span key={o.id} className="line-clamp-2 text-right leading-tight">{o.name}</span>)}<span className="text-right">Total</span>
        </div>
        <div className="min-h-0 overflow-auto">
          {agents.map((a) => <div key={a.id} data-testid="tracking-row" className="grid h-11 items-center gap-3 border-b border-line px-4" style={columns}>{numbers(a.id, a.name)}</div>)}
        </div>
        <div className="grid h-11 shrink-0 items-center gap-3 bg-pane px-4 font-semibold" style={columns}>{numbers('', 'Team')}</div>
      </div>
      <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex items-center gap-1.5 px-3 py-2.5">
          {[true, false].map((tab) => (
            <button key={String(tab)} aria-pressed={checking === tab} onClick={() => setChecking(tab)}
              className={`h-9 cursor-pointer truncate rounded-lg px-3 font-semibold ${checking === tab ? 'bg-canvas' : 'text-ink-2 hover:bg-canvas'}`}>
              {tab ? `Payments to check (${data.payments.length})` : `${[nameOf(agent) || 'Team', outcomeOf(outcome)?.name].filter(Boolean).join(' · ')} (${shown.length})`}
            </button>
          ))}
        </div>
        {checking ? <Payments payments={data.payments} nameOf={nameOf} /> : <>
        <div className={`${list} table-head shrink-0`}><span>Client</span><span>Result</span><span>Agent</span><span>Campaign</span><span>When</span></div>
        <div className="min-h-0 flex-1 overflow-auto">
          {!shown.length && <p className="p-4 text-ink-3">Nothing yet. Outcomes agents save show up here.</p>}
          {shown.map((r) => {
            const o = outcomeOf(r.outcomeId);
            return (
              <div key={r.id} data-testid="tracked-client" className={`${list} h-11 border-b border-line`}>
                <Link to="/clients/$phone" params={{ phone: r.phone }} title={formatPhone(r.phone)} className="truncate font-semibold hover:text-accent">{r.client}</Link>
                <span className="min-w-0"><span className={`inline-block max-w-full truncate rounded-full px-2.5 py-0.5 align-middle text-[12px] font-semibold ${o?.color ? TONES[o.color].strong : 'bg-canvas'}`}>{o?.name}</span></span>
                <span className="truncate">{nameOf(r.userId)}</span>
                <span className="truncate text-ink-2">{r.campaign ?? 'No campaign'}</span>
                <span className="flex min-w-0 gap-2 text-ink-2"><span className="truncate">{r.paid === false ? "Didn't go through" : r.paid ? shortDay(r.at) : dateTime(r.at)}</span>
                  {r.paid !== null && <button className="ml-auto cursor-pointer text-accent hover:underline" onClick={() => check.mutate({ id: r.id, paid: null })}>Undo</button>}
                </span>
              </div>
            );
          })}
        </div>
        </>}
      </div>
    </div>
  );
}
