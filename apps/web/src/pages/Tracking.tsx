import { keepPreviousData, useMutation, useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { formatCents, formatPhone, hasRole, type Tracker, type TrackedResult } from '@npd/shared';
import { useTitle } from '../layout/AppLayout';
import { usePhone } from '../layout/PhoneProvider';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { dateTime, dayOf, daysUntil, monthDay } from '../lib/format';
import { TONES } from '../lib/outcomeColors';
import { PERIODS, range, type Period } from '../lib/periods';
import { meQuery } from '../lib/session';

/** Asked once the payments went through and the new draft's day has come. */
const draftDue = (r: TrackedResult) => !!r.paid && !!r.nextDraft && r.nextPaid === null && daysUntil(r.nextDraft) <= 0;
const waiting = (r: TrackedResult) => r.paid === null || draftDue(r);
const failed = (r: TrackedResult) => r.paid === false || r.nextPaid === false;
/** When nobody picked a date, it was paid during the call. */
const paymentsOf = (r: TrackedResult) => (r.payments.length ? r.payments : [dayOf(new Date(r.at))]);

/** Commission kept, as long as no payment failed. Someone saved twice counts once. */
const savedBy = (rows: TrackedResult[]) => [...new Map(rows.filter((r) => !failed(r)).map((r) => [r.phone, r.savedCents ?? 0])).values()].reduce((n, x) => n + x, 0);

const strong = (tone: keyof typeof TONES) => `inline-block max-w-full truncate rounded-full px-2.5 py-0.5 align-middle text-[12px] font-semibold ${TONES[tone].strong}`;

function EditResult({ result: r }: { result: TrackedResult }) {
  const me = useSuspenseQuery(meQuery).data!;
  const { setOutcomeFor } = usePhone();
  if (r.userId !== me.id && !hasRole(me.role, 'manager')) return null;
  return (
    <button className="cursor-pointer text-accent hover:underline" aria-label={`Edit outcome for ${r.client}`}
      onClick={() => setOutcomeFor({ name: r.client, phone: r.phone, timezone: null, edit: r })}>Edit</button>
  );
}

/** Whether the payments went through, then the same for the new regular draft. */
function Answer({ result: r }: { result: TrackedResult }) {
  const toast = useToast();
  const { refresh } = usePhone();
  const save = useMutation({
    mutationFn: (body: { paid: boolean | null; draft: boolean }) => api(`/payments/${r.id}`, { method: 'PATCH', body }),
    onSuccess: refresh,
    onError: (e) => toast(e.message),
  });
  const draft = draftDue(r);
  if (!waiting(r)) {
    return (
      <span className="flex min-w-0 items-center gap-3">
        <span className={strong(failed(r) ? 'red' : 'green')}>{r.paid === false ? "Didn't go through" : r.nextPaid === false ? 'New draft failed' : 'Went through'}</span>
        <button className="ml-auto cursor-pointer text-accent hover:underline" aria-label={`Undo answer for ${r.client}`} disabled={save.isPending} onClick={() => save.mutate({ paid: null, draft: r.nextPaid !== null })}>Undo</button>
        <EditResult result={r} />
      </span>
    );
  }
  const due = draft || daysUntil(paymentsOf(r).at(-1)!) <= 0;
  return (
    <span className="flex items-center gap-1.5">
      <button className={`h-8 flex-1 px-2 ${due ? 'btn-primary' : 'btn'}`} disabled={save.isPending} onClick={() => save.mutate({ paid: true, draft })}>{draft ? 'New draft: yes' : 'Yes'}</button>
      <button className="btn h-8 flex-1 px-2" disabled={save.isPending} onClick={() => save.mutate({ paid: false, draft })}>No</button>
      <span className="w-8 text-right"><EditResult result={r} /></span>
    </span>
  );
}

const PICK = 'field w-auto';
function Filters({ period, setPeriod, agent, setAgent, agents }: { period: Period; setPeriod(p: Period): void; agent: string; setAgent(id: string): void; agents: Tracker['agents'] }) {
  return (
    <div className="flex shrink-0 gap-2.5 px-4 py-3">
      <select className={PICK} aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>{Object.entries(PERIODS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
      <select className={PICK} aria-label="Agent" value={agent} onChange={(e) => setAgent(e.target.value)}><option value="">Everyone</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
    </div>
  );
}

/** One outcome's clients, like the list of deals. Those still to answer come first, from any time. */
function Payments({ outcome, rows, nameOf, filters }: { outcome: Tracker['outcomes'][number]; rows: TrackedResult[]; nameOf: (id: string) => string; filters: ReactNode }) {
  const saves = outcome.movesTo === 'converted';
  const columns = { gridTemplateColumns: `minmax(0,1.4fr) minmax(0,1fr) 72px ${saves ? '56px 76px ' : ''}206px` };
  const current = rows.filter((r) => !r.old);
  const through = current.filter((r) => r.paid && r.nextPaid !== false);
  const totals = {
    Clients: current.length,
    'To answer': rows.filter(waiting).length,
    'Went through': through.length,
    "Didn't go through": current.filter(failed).length,
    ...(saves && { 'Commission saved': formatCents(savedBy(through)), 'If all go through': formatCents(savedBy(current)) }),
  };
  const shown = [...rows.filter(waiting), ...current.filter((r) => !waiting(r))];
  return (
    <>
      <div className="card grid shrink-0 auto-cols-fr grid-flow-col divide-x divide-line py-3.5">
        {Object.entries(totals).map(([label, value]) => <div key={label} className="min-w-0 px-3.5"><div className="truncate text-[12.5px] text-ink-2">{label}</div><div className="mt-0.5 truncate font-mono text-[16px] font-semibold">{value}</div></div>)}
      </div>
      <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
        {filters}
        <div className="table-head grid shrink-0 items-center gap-3 px-4" style={columns}>
          <span>Client</span><span>Payment</span><span title="The regular draft from then on">New draft</span>
          {saves && <><span title="When the carrier takes the commission back">Lapses</span><span className="text-right" title="Commission the carrier would have taken back">Saved</span></>}<span>Did it go through?</span>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {!shown.length && <p className="p-4 text-ink-3">Nothing here yet.</p>}
          {shown.map((r) => {
            const dates = paymentsOf(r);
            return (
              <div key={r.id} data-testid="payment-row" className="grid min-h-[54px] items-center gap-3 border-b border-line py-1.5" style={{ ...columns, paddingInline: 16 }}>
                <span className="min-w-0"><Link to="/clients/$phone" params={{ phone: r.phone }} title={[formatPhone(r.phone), r.campaign].filter(Boolean).join('\n')} className="block truncate font-semibold hover:text-accent">{r.client}</Link>
                  <span className="block truncate text-[12px] text-ink-2">{monthDay(dayOf(new Date(r.at)))} · {nameOf(r.userId)}</span></span>
                <span className="min-w-0">{dates.map(monthDay).join(', ')}
                  <span className="block truncate text-[12px] text-ink-2">{dates.length > 1 ? `${dates.length} payments` : dates[0]! > dayOf(new Date(r.at)) ? 'Postdated' : 'Paid that day'}</span></span>
                <span>{r.nextDraft ? monthDay(r.nextDraft) : '–'}</span>
                {saves && <>
                  <span className={r.takenBackOn && dates.at(-1)! > r.takenBackOn ? 'font-semibold text-bad' : ''}>{r.takenBackOn ? monthDay(r.takenBackOn) : '–'}</span>
                  <span className={`text-right font-mono ${failed(r) ? 'text-ink-3 line-through' : ''}`}>{r.savedCents ? formatCents(r.savedCents) : '–'}</span>
                </>}
                <Answer result={r} />
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

const list = 'grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,.8fr)_minmax(0,1fr)_88px_minmax(0,1.3fr)] items-center gap-3 px-4';

/** Everyone's numbers. Each number lists its clients below. */
function ByAgent({ data, rows, nameOf, agent, setAgent, filters }: { data: Tracker; rows: TrackedResult[]; nameOf: (id: string) => string; agent: string; setAgent(id: string): void; filters: ReactNode }) {
  const [outcome, setOutcome] = useState('');
  const matching = (userId: string, outcomeId: string) => rows.filter((r) => (!userId || r.userId === userId) && (!outcomeId || r.outcomeId === outcomeId));
  const shown = matching(agent, outcome);
  const agents = data.agents.map((a) => ({ ...a, total: matching(a.id, '').length })).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const columns = { gridTemplateColumns: `minmax(0,1fr) repeat(${data.outcomes.length}, minmax(0,1.15fr)) minmax(0,.6fr) 100px` };
  const pick = (userId: string, id: string) => {
    setAgent(userId);
    setOutcome(id);
  };
  const numbers = (userId: string, name: string) => (
    <>
      <button className="cursor-pointer truncate text-left font-semibold hover:text-accent" onClick={() => pick(userId, '')}>{name}</button>
      {[...data.outcomes, { id: '', name: 'total' }].map((o) => {
        const n = matching(userId, o.id).length;
        const picked = agent === userId && outcome === o.id;
        return (
          <button key={o.id} aria-label={`${name}, ${o.name}: ${n}`} aria-pressed={picked} onClick={() => pick(userId, o.id)}
            className={`ml-auto h-8 min-w-10 cursor-pointer rounded-lg px-2.5 text-right font-mono ${picked ? 'bg-navy text-white' : `hover:bg-tint ${n ? '' : 'text-ink-3'}`}`}>{n}</button>
        );
      })}
      <span className="text-right font-mono">{formatCents(savedBy(matching(userId, '')))}</span>
    </>
  );
  return (
    <>
      <div className="card flex max-h-[50%] shrink-0 flex-col overflow-hidden">
        {filters}
        <div className="table-head grid shrink-0 items-center gap-3 px-4" style={columns}>
          <span>Agent</span>{data.outcomes.map((o) => <span key={o.id} className="line-clamp-2 text-right leading-tight">{o.name}</span>)}<span className="text-right">Total</span><span className="text-right" title="Commission the carrier would have taken back">Saved</span>
        </div>
        <div className="min-h-0 overflow-auto">
          {agents.map((a) => <div key={a.id} data-testid="tracking-row" className="grid h-11 items-center gap-3 border-b border-line px-4" style={columns}>{numbers(a.id, a.name)}</div>)}
        </div>
        <div className="grid h-11 shrink-0 items-center gap-3 bg-pane px-4 font-semibold" style={columns}>{numbers('', 'Team')}</div>
      </div>
      <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className={`${list} table-head shrink-0`}><span>Client</span><span>Result</span><span>Agent</span><span>Campaign</span><span className="text-right">Saved</span><span>When</span></div>
        <div className="min-h-0 flex-1 overflow-auto">
          {!shown.length && <p className="p-4 text-ink-3">Nothing yet. Outcomes agents save show up here.</p>}
          {shown.map((r) => {
            const o = data.outcomes.find((x) => x.id === r.outcomeId);
            return (
              <div key={r.id} data-testid="tracked-client" className={`${list} h-11 border-b border-line`}>
                <Link to="/clients/$phone" params={{ phone: r.phone }} title={formatPhone(r.phone)} className="truncate font-semibold hover:text-accent">{r.client}</Link>
                <span className="min-w-0"><span className={strong(o?.color ?? 'gray')}>{o?.name}</span></span>
                <span className="truncate">{nameOf(r.userId)}</span>
                <span className="truncate text-ink-2">{r.campaign ?? 'No campaign'}</span>
                <span className={`text-right font-mono ${failed(r) ? 'text-ink-3 line-through' : ''}`}>{r.savedCents ? formatCents(r.savedCents) : '–'}</span>
                <span className="flex min-w-0 justify-between gap-2 text-ink-2"><span className="truncate" title={dateTime(r.at)}>{monthDay(dayOf(new Date(r.at)))}</span><EditResult result={r} /></span>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

export function TrackingPage() {
  useTitle('Tracking');
  const [period, setPeriod] = useState<Period>('month');
  /** Empty means everyone. */
  const [agent, setAgent] = useState('');
  /** An outcome with payments, or everyone's numbers. */
  const [picked, setTab] = useState('');
  const query = useQuery({
    queryKey: ['tracker', period],
    queryFn: () => api<Tracker>(`/tracker?${new URLSearchParams(range(period))}`),
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  if (!data) return <p className={query.error ? 'text-bad' : 'text-ink-3'}>{query.error?.message ?? 'Loading…'}</p>;
  const paying = data.outcomes.filter((o) => o.needsPaymentDate);
  const tab = picked || (paying[0]?.id ?? 'agents');
  const outcome = paying.find((o) => o.id === tab);
  const nameOf = (id: string) => data.agents.find((a) => a.id === id)?.name ?? '';
  const filters = <Filters period={period} setPeriod={setPeriod} agent={agent} setAgent={setAgent} agents={data.agents} />;
  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      <div role="tablist" className="flex shrink-0 border-b border-line">
        {[...paying, { id: 'agents', name: 'By agent' }].map((o) => {
          const open = data.rows.filter((r) => r.outcomeId === o.id && waiting(r)).length;
          return <button key={o.id} role="tab" aria-selected={tab === o.id} onClick={() => setTab(o.id)} className="tab">{o.name}{open > 0 && <span className="ml-1.5 font-mono text-ink-3">{open}</span>}</button>;
        })}
      </div>
      {outcome
        ? <Payments outcome={outcome} rows={data.rows.filter((r) => r.outcomeId === outcome.id && (!agent || r.userId === agent))} nameOf={nameOf} filters={filters} />
        : <ByAgent data={data} rows={data.rows.filter((r) => !r.old)} nameOf={nameOf} agent={agent} setAgent={setAgent} filters={filters} />}
    </div>
  );
}
