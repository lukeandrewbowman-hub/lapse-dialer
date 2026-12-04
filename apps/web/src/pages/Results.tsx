import { keepPreviousData, useMutation, useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { addDays, formatCents, formatPhone, hasRole, weekOf, type Tracker, type TrackedResult } from '@npd/shared';
import { Icon } from '../components/Icon';
import { Lookup } from '../components/Lookup';
import { Figures, pluralOf } from '../components/Wins';
import { useTitle } from '../layout/AppLayout';
import { usePhone } from '../layout/PhoneProvider';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { dayOf, daysUntil, monthDay } from '../lib/format';
import { pill } from '../lib/outcomeColors';
import { PERIODS, range, type Period } from '../lib/periods';
import { meQuery } from '../lib/session';

/** Asked once the payments went through and the new draft's day has come. */
const draftDue = (r: TrackedResult) => !!r.paid && !!r.nextDraft && r.nextPaid === null && daysUntil(r.nextDraft) <= 0;
const open = (r: TrackedResult) => r.paid === null || draftDue(r);
const putOff = (r: TrackedResult) => open(r) && !!r.later && daysUntil(r.later) > 0;
const waiting = (r: TrackedResult) => open(r) && !putOff(r);
const failed = (r: TrackedResult) => r.paid === false || r.nextPaid === false;
const through = (r: TrackedResult) => !!r.paid && r.nextPaid !== false;
/** When nobody picked a date, it was paid during the call. */
const paymentsOf = (r: TrackedResult) => (r.payments.length ? r.payments : [dayOf(new Date(r.at))]);

/** Commission kept, as long as no payment failed. Someone saved twice counts once. */
const savedBy = (rows: TrackedResult[]) => [...new Map(rows.filter((r) => !failed(r)).map((r) => [r.phone, r.savedCents ?? 0])).values()].reduce((n, x) => n + x, 0);

const link = 'cursor-pointer text-accent hover:underline';

/** Corrects a result or takes it back. Agents can do that with their own. */
function Change({ result: r }: { result: TrackedResult }) {
  const me = useSuspenseQuery(meQuery).data!;
  const { setOutcomeFor, refresh } = usePhone();
  const toast = useToast();
  const remove = useMutation({ mutationFn: () => api(`/results/${r.id}`, { method: 'DELETE' }), onSuccess: refresh, onError: (e) => toast(e.message) });
  if (r.userId !== me.id && !hasRole(me.role, 'manager')) return null;
  return (
    <span className="flex items-center gap-2">
      <button className={link} aria-label={`Edit outcome for ${r.client}`} onClick={() => setOutcomeFor({ name: r.client, phone: r.phone, timezone: null, edit: r })}>Edit</button>
      <button className="cursor-pointer text-ink-3 hover:text-bad" aria-label={`Delete outcome for ${r.client}`} title="Delete" disabled={remove.isPending}
        onClick={() => confirm(`Delete this result for ${r.client}? The dialer can call them again.`) && remove.mutate()}><Icon name="trash" className="size-4" /></button>
    </span>
  );
}

/** Whether the payments went through, then the same for the new regular draft. */
function Answer({ result: r }: { result: TrackedResult }) {
  const toast = useToast();
  const { refresh } = usePhone();
  const save = useMutation({
    mutationFn: (body: { paid: boolean | null; draft: boolean; later?: string }) => api(`/payments/${r.id}`, { method: 'PATCH', body }),
    onSuccess: refresh,
    onError: (e) => toast(e.message),
  });
  const draft = draftDue(r);
  if (!waiting(r)) {
    const said = putOff(r) ? `Next week, ${monthDay(r.later!)}` : r.paid === false ? "Didn't go through" : r.nextPaid === false ? 'New draft failed' : 'Went through';
    return (
      <span className="flex min-w-0 items-center gap-3">
        <span className={pill(putOff(r) ? 'yellow' : failed(r) ? 'red' : 'green')}>{said}</span>
        <button className={`ml-auto ${link}`} aria-label={`Undo answer for ${r.client}`} disabled={save.isPending} onClick={() => save.mutate({ paid: null, draft: draft || r.nextPaid !== null })}>Undo</button>
      </span>
    );
  }
  const due = draft || daysUntil(paymentsOf(r).at(-1)!) <= 0;
  return (
    <span className="flex flex-wrap items-center gap-x-1.5">
      {draft && <span className="w-full text-[12px] font-medium text-accent">New draft of {monthDay(r.nextDraft!)}</span>}
      <button className={`h-8 flex-1 px-2 ${due ? 'btn-good' : 'btn'}`} disabled={save.isPending} onClick={() => save.mutate({ paid: true, draft })}>Yes</button>
      <button className="btn h-8 flex-1 px-2" disabled={save.isPending} onClick={() => save.mutate({ paid: false, draft })}>No</button>
      <button className="btn h-8 px-2" title="It will be on next week's statement: ask again then" disabled={save.isPending} onClick={() => save.mutate({ paid: null, draft, later: addDays(weekOf(dayOf(new Date())), 7) })}>Next week</button>
    </span>
  );
}

/** What was paid for: "Cancer, 2 months". */
const paidFor = (r: TrackedResult) => r.policies.map((p) => `${p.name}, ${p.months === 1 ? '1 month' : `${p.months} months`}`);

function Clients({ rows, saves, asks, nameOf }: { rows: TrackedResult[]; saves: boolean; asks: boolean; nameOf: (id: string) => string }) {
  const columns = { gridTemplateColumns: `minmax(0,1.2fr) minmax(0,1.2fr) ${saves ? '74px ' : ''}${asks ? '210px ' : ''}58px` };
  // Those still to answer come first, from any time.
  const order = (r: TrackedResult) => (waiting(r) ? 0 : putOff(r) ? 1 : 2);
  const shown = rows.filter((r) => !r.old || asks).sort((a, b) => order(a) - order(b));
  return (
    <>
      <div className="table-head grid shrink-0 items-center gap-3 px-4" style={columns}>
        <span>Client</span><span>{asks ? 'Payment' : 'Campaign'}</span>{saves && <span className="text-right" title="Commission the carrier would have taken back">Saved</span>}{asks && <span>Did it go through?</span>}<span />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {!shown.length && <p className="p-4 text-ink-3">Nothing here yet.</p>}
        {shown.map((r) => {
          const dates = paymentsOf(r);
          const amount = r.policies.reduce((n, p) => n + p.premiumCents * p.months, 0);
          const late = r.takenBackOn && dates.at(-1)! > r.takenBackOn;
          const when = [dates.map(monthDay).join(', '), dates.length > 1 ? `${dates.length} payments` : dates[0]! > dayOf(new Date(r.at)) && 'postdated', r.nextDraft && `new draft ${monthDay(r.nextDraft)}`].filter(Boolean).join(' · ');
          return (
            <div key={r.id} data-testid="payment-row" className="grid min-h-[54px] items-center gap-3 border-b border-line px-4 py-1.5" style={columns}>
              <span className="min-w-0"><Link to="/clients/$phone" params={{ phone: r.phone }} title={[formatPhone(r.phone), r.campaign].filter(Boolean).join('\n')} className="block truncate font-semibold hover:text-accent">{r.client}</Link>
                <span className="block truncate text-[12px] text-ink-2">{monthDay(dayOf(new Date(r.at)))} · {nameOf(r.userId)}</span></span>
              {asks ? (
                <span className="min-w-0" title={[...paidFor(r), when].join('\n')}>
                  <span className="block truncate">{amount > 0 && <b className="font-mono font-semibold">{formatCents(amount)} </b>}{r.policies.length ? paidFor(r).join('; ') : when}</span>
                  <span className={`block truncate text-[12px] ${late ? 'font-semibold text-bad' : 'text-ink-2'}`}>{late ? `After the policy lapses (${monthDay(r.takenBackOn!)})` : r.policies.length ? when : ''}</span>
                </span>
              ) : <span className="truncate text-ink-2">{r.campaign}</span>}
              {saves && <span className={`text-right font-mono font-semibold ${failed(r) ? 'text-ink-3 line-through' : 'text-good'}`}>{r.savedCents ? formatCents(r.savedCents) : '–'}</span>}
              {asks && <Answer result={r} />}
              <Change result={r} />
            </div>
          );
        })}
      </div>
    </>
  );
}

const people = 'grid grid-cols-[minmax(0,1.4fr)_repeat(5,minmax(0,1fr))] items-center gap-3 px-4';

function ByAgent({ rows, agents, onPick }: { rows: TrackedResult[]; agents: Tracker['agents']; onPick: (id: string) => void }) {
  const current = rows.filter((r) => !r.old);
  const all = agents.map((a) => ({ ...a, own: current.filter((r) => r.userId === a.id) })).sort((a, b) => b.own.length - a.own.length || a.name.localeCompare(b.name));
  const numbers = (own: TrackedResult[]) => [own.length, own.filter(open).length, own.filter(through).length, own.filter(failed).length, formatCents(savedBy(own))].map((v, i) => <span key={i} className={`text-right font-mono ${i ? '' : 'text-[16px] font-bold'}`}>{v}</span>);
  return (
    <>
      <div className={`${people} table-head shrink-0`}><span>Agent</span>{['Total', 'To answer', 'Went through', 'Failed', 'Saved'].map((h) => <span key={h} className="truncate text-right">{h}</span>)}</div>
      <div className="min-h-0 flex-1 overflow-auto">
        {all.map((a) => (
          <button key={a.id} data-testid="tracking-row" aria-label={`${a.name}: ${a.own.length}`} onClick={() => onPick(a.id)} className={`${people} h-12 w-full cursor-pointer border-b border-line text-left hover:bg-pane`}>
            <b className="truncate font-semibold">{a.name}</b>{numbers(a.own)}
          </button>
        ))}
      </div>
      <div className={`${people} h-11 shrink-0 bg-pane font-semibold`}><span>Team</span>{numbers(current)}</div>
    </>
  );
}

/** Finds anyone by phone number or name, and opens the outcome box for them. */
function Add({ outcome, close }: { outcome: Tracker['outcomes'][number]; close: () => void }) {
  const { setOutcomeFor } = usePhone();
  return (
    <div className="fixed inset-0 z-30 grid place-items-start justify-center bg-navy-2/45 pt-[18vh] backdrop-blur-[3px]" onClick={(e) => e.target === e.currentTarget && close()}>
      <div role="dialog" aria-label={`Add: ${outcome.name}`} className="w-[480px] max-w-[95vw] rounded-2xl bg-card p-5 shadow-pop" onKeyDown={(e) => e.key === 'Escape' && close()}>
        <div className="mb-3 flex items-center text-[16px] font-semibold">Who is it for?<button className="ml-auto cursor-pointer px-1 text-ink-3" aria-label="Close" onClick={close}>✕</button></div>
        <Lookup onPick={(client) => { close(); setOutcomeFor({ ...client, timezone: null, pick: outcome.id }); }} />
      </div>
    </div>
  );
}

/** One tracked outcome's own page: payment fixes, renewals, Marketplace transfers. */
export function ResultsPage() {
  const { id } = useParams({ from: '/app/results/$id' });
  const [period, setPeriod] = useState<Period>('month');
  /** Empty means everyone. */
  const [agent, setAgent] = useState('');
  const [byAgent, setByAgent] = useState(false);
  const [adding, setAdding] = useState(false);
  const query = useQuery({
    queryKey: ['tracker', period],
    queryFn: () => api<Tracker>(`/tracker?${new URLSearchParams(range(period))}`),
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  const outcome = data?.outcomes.find((o) => o.id === id);
  const name = outcome ? pluralOf(outcome.name) : '';
  useTitle(name);
  if (!data || !outcome) return <p className={query.error ? 'text-bad' : 'text-ink-3'}>{query.error?.message ?? (data ? 'This outcome is no longer tracked.' : 'Loading…')}</p>;
  const everyone = data.rows.filter((r) => r.outcomeId === id);
  const rows = everyone.filter((r) => byAgent || !agent || r.userId === agent);
  const current = rows.filter((r) => !r.old);
  const saves = outcome.movesTo === 'converted';
  const asks = outcome.needsPaymentDate;
  const totals = {
    [name]: current.length,
    ...(asks && { 'To answer': rows.filter(waiting).length, 'Went through': current.filter(through).length }),
    ...(saves && { 'Commission saved': formatCents(savedBy(current.filter(through))), 'If all go through': formatCents(savedBy(current)) }),
  };
  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 items-center gap-2.5 px-4 py-3">
          <div role="tablist" className="flex rounded-[10px] bg-canvas p-[3px]">
            {([[false, 'Clients'], [true, 'By agent']] as const).map(([value, text]) => <button key={text} role="tab" aria-selected={byAgent === value} onClick={() => setByAgent(value)} className={`h-8 cursor-pointer rounded-lg px-3.5 font-medium ${byAgent === value ? 'bg-card shadow-sm' : 'text-ink-2'}`}>{text}</button>)}
          </div>
          <select className="field w-auto" aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>{Object.entries(PERIODS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
          {!byAgent && <select className="field w-auto" aria-label="Agent" value={agent} onChange={(e) => setAgent(e.target.value)}><option value="">Everyone</option>{data.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}
          <button className="btn-primary ml-auto" onClick={() => setAdding(true)}><Icon name="plus" className="size-4" />Add</button>
        </div>
        <Figures totals={totals} />
        {byAgent ? <ByAgent rows={everyone} agents={data.agents} onPick={(userId) => { setAgent(userId); setByAgent(false); }} />
          : <Clients rows={rows} saves={saves} asks={asks} nameOf={(userId) => data.agents.find((a) => a.id === userId)?.name ?? ''} />}
      </div>
      {adding && <Add outcome={outcome} close={() => setAdding(false)} />}
    </div>
  );
}
