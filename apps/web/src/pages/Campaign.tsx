import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { formatPhone, productLabel, timeIn, withinCallingHours, type Outcome, type OutcomeColor, type QueueEntry, type Sort } from '@npd/shared';
import { ClientDetails } from '../components/ClientDetails';
import { Icon } from '../components/Icon';
import { ScheduleCallback } from '../components/ScheduleCallback';
import { Title } from '../components/Title';
import { useTitle } from '../layout/AppLayout';
import { dialerBusy, useDialerState, useOnScreen, usePhone, usePhoneState } from '../layout/PhoneProvider';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { daysUntil, initials, mmss, timeOrDate } from '../lib/format';
import { TONES } from '../lib/outcomeColors';
import { campaignsQuery, entriesQuery, outcomesQuery, productNamesQuery, rulesQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

type Filter = 'all' | 'todo' | 'ans' | 'done';

function group(e: QueueEntry, maxTries: number): Exclude<Filter, 'all'> {
  if (e.status === 'answered' || e.status === 'converted') return 'ans';
  if (e.status === 'new' || e.status === 'callback' || (e.status === 'in_progress' && e.tries < maxTries)) return 'todo';
  return 'done';
}

const PLAIN = 'border-line bg-card text-ink-2';
const CALLING = 'border-transparent bg-soft-blue text-accent';
type Outcomes = Map<string, Outcome>;

/** A client's label, its color, and the color of their row. */
function label(e: QueueEntry, maxTries: number, onCall: boolean, outcomes: Outcomes): [string, string, string] {
  const toned = (text: string, color?: OutcomeColor | null): [string, string, string] => (color ? [text, TONES[color].strong, TONES[color].soft] : [text, PLAIN, '']);
  const outcome = outcomes.get(e.outcome ?? '');
  if (onCall) return ['On call', CALLING, ''];
  if (e.claimedBy) return [`${e.claimedBy.split(' ')[0]} calling`, CALLING, ''];
  if (e.dnc || e.status === 'dnc') return toned('Do not call', 'red');
  if (e.status === 'callback' && e.callbackAt) return toned(new Date(e.callbackAt) <= new Date() ? 'Callback due' : `Callback ${timeOrDate(e.callbackAt)}`, 'yellow');
  // Nobody has said how the last call went; an outcome left from an earlier call doesn't count.
  if (e.status === 'answered' && (!e.outcome || (outcome && (!outcome.isFinal || outcome.needsCallbackTime)))) return toned('Needs outcome', 'yellow');
  if (e.status === 'converted' || e.status === 'answered') return toned(e.outcome ?? 'Answered', outcome?.color);
  if (e.status === 'skipped') return toned('Skipped');
  if (e.backAt) return toned(`Back ${timeOrDate(e.backAt)}`);
  if (e.status === 'done' || (e.status === 'in_progress' && e.tries >= maxTries)) return toned(e.outcome ?? 'No answer', outcome?.color);
  if (e.status === 'in_progress') return toned(`Try ${e.tries}/${maxTries}`);
  return toned('New');
}

/** How urgent a client is. "Lapsed" only when the carrier says so. */
function Urgency({ lapseDate, paidTo }: Pick<QueueEntry, 'lapseDate' | 'paidTo'>) {
  const days = paidTo ? daysUntil(paidTo) : lapseDate ? daysUntil(lapseDate) : null;
  if (days === null || (paidTo && days >= 0)) return null;
  const text = paidTo ? `${-days}d past due` : days < 0 ? 'Lapsed' : days === 0 ? 'Lapses today' : `${days}d left`;
  return <span className={`whitespace-nowrap ${!paidTo && days <= 3 ? 'text-bad' : ''}`}>{text}</span>;
}

function AddClient({ campaignId, onDone }: { campaignId: string; onDone: () => void }) {
  const client = useQueryClient();
  const toast = useToast();
  const add = useMutation({
    mutationFn: (body: object) => api('/entries', { method: 'POST', body }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['entries', campaignId] });
      void client.invalidateQueries({ queryKey: ['campaigns'] });
      toast('Client added');
      onDone();
    },
    onError: (e) => toast(e.message),
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    add.mutate({ campaignId, name: f.name, phone: f.phone, product: f.product || undefined, lapseDate: f.lapseDate || undefined });
  }
  return (
    <form onSubmit={submit} className="mt-3 grid grid-cols-2 gap-2">
      <input className="field col-span-2" name="name" placeholder="Full name" aria-label="Client name" required autoFocus />
      <input className="field" name="phone" inputMode="tel" placeholder="Phone" aria-label="Client phone" required />
      <input className="field" name="lapseDate" type="date" aria-label="Lapse date" />
      <input className="field" name="product" placeholder="Product (optional)" aria-label="Product" />
      <div className="flex gap-2"><button className="btn-primary flex-1" disabled={add.isPending}>Add</button><button type="button" className="btn" onClick={onDone}>Cancel</button></div>
    </form>
  );
}

function Queue({ campaignId, maxTries, sort, setSort, selected, onSelect, current }: {
  campaignId: string; maxTries: number; sort: Sort; setSort: (s: Sort) => void; selected: string | null; onSelect: (id: string) => void; current: string | null;
}) {
  const entries = useQuery(entriesQuery(campaignId, sort)).data;
  const names = useQuery(productNamesQuery).data ?? {};
  const outcomes: Outcomes = new Map(useQuery(outcomesQuery).data?.map((o) => [o.name, o]));
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const counts = { all: 0, todo: 0, ans: 0, done: 0 };
  for (const e of entries ?? []) {
    counts.all++;
    counts[group(e, maxTries)]++;
  }
  const q = search.trim().toLowerCase();
  const digits = q.replace(/\D/g, '');
  const shown = (entries ?? []).filter((e) => (filter === 'all' || group(e, maxTries) === filter) && (!q || e.name.toLowerCase().includes(q) || (digits && e.phone.includes(digits))));
  useEffect(() => {
    document.querySelector('[data-current="true"], [aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [current, selected]);
  const chips: [Filter, string][] = [['all', 'All'], ['todo', 'To call'], ['ans', 'Answered'], ['done', 'Done']];
  return (
    <aside className="card flex min-h-0 flex-col overflow-hidden">
      <div className="border-b border-line px-4 pt-4 pb-2">
        <Title text="Call queue"><button className="cursor-pointer font-medium text-accent hover:underline" onClick={() => setAdding(!adding)}>+ Add client</button></Title>
        {adding && <AddClient campaignId={campaignId} onDone={() => setAdding(false)} />}
        <div className="mt-3 flex items-center gap-2">
          <input className="field h-9" placeholder="Search" aria-label="Search the queue" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
          <select className="shrink-0 cursor-pointer gap-1 bg-transparent text-[12.5px] text-ink-2 outline-none" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="urgent">Urgent first</option><option value="list">List order</option>
          </select>
        </div>
        <div className="mt-2.5 flex rounded-[10px] bg-canvas p-[3px]">
          {chips.map(([key, text]) => (
            <button key={key} onClick={() => setFilter(key)} className={`h-7 flex-auto cursor-pointer rounded-lg px-1 text-[11.5px] font-medium whitespace-nowrap ${filter === key ? 'bg-card shadow-sm' : 'text-ink-2'}`}>
              {text}<span className="ml-0.5 font-mono text-[10.5px] text-ink-3">{counts[key]}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-2 py-1.5" role="listbox" aria-label="Clients">
        {!entries && <p className="p-3 text-ink-3">Loading your list…</p>}
        {entries && !shown.length && <p className="p-3 text-ink-3">{entries.length ? 'No clients match.' : 'This list is empty. Add a client to start.'}</p>}
        {shown.map((e) => {
          const [text, tone, row] = label(e, maxTries, e.id === current, outcomes);
          const muted = !row && group(e, maxTries) === 'done';
          return (
            <div key={e.id} role="option" tabIndex={0} aria-selected={e.id === selected} data-current={e.id === current} data-testid="queue-row"
              onClick={() => onSelect(e.id)} onKeyDown={(k) => k.key === 'Enter' && onSelect(e.id)}
              className={`mb-0.5 cursor-pointer rounded-[10px] px-3 py-2.5 ${row || (e.id === current || e.id === selected ? 'bg-pane' : 'hover:bg-pane')} ${e.id === current ? 'shadow-[0_0_0_1.5px_var(--color-accent)]' : e.id === selected ? 'shadow-[0_0_0_1.5px_var(--color-ink-3)]' : ''} ${muted ? 'opacity-60' : ''}`}>
              <div className="flex items-center gap-2">
                <span className={`flex-1 truncate font-medium ${e.dnc ? 'text-bad' : ''}`}>{e.name}</span>
                {text !== 'New' && <span className={`rounded-full border px-2 py-px text-[11px] font-semibold whitespace-nowrap ${tone}`}>{text}</span>}
              </div>
              <div className="mt-1 flex items-center gap-2 text-[12px] text-ink-3">
                <span className="flex-1 truncate">{e.kinds.map((k) => productLabel(k, names)).join(', ') || formatPhone(e.phone)}
                  {e.today >= 2 && <span className="text-warn"> · {e.today}× today</span>}</span>
                <Urgency lapseDate={e.lapseDate} paidTo={e.paidTo} />
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

function useTimer(running: boolean) {
  const [since, setSince] = useState<number | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    setSince(running ? Date.now() : null);
    if (!running) return;
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [running]);
  return since ? Math.floor((Date.now() - since) / 1000) : 0;
}

/** The client last open in each campaign, to come back to. */
const lastOpen = new Map<string, string>();

export function CampaignPage() {
  const { id } = useParams({ from: '/app/campaigns/$id' });
  const { useCampaign, hearCalls, dialer, dialerCampaign, setOutcomeFor } = usePhone();
  const toast = useToast();
  const campaigns = useQuery(campaignsQuery).data;
  const campaign = campaigns?.find((c) => c.id === id);
  const dialingElsewhere = campaigns?.find((c) => c.id === dialerCampaign && c.id !== id);
  const [owned, setOwned] = useState(false);
  useEffect(() => setOwned(useCampaign(id)), [id, useCampaign]);
  useTitle(campaign?.name ?? 'Campaign');

  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem('npd.sort') as Sort) || 'urgent');
  useEffect(() => localStorage.setItem('npd.sort', sort), [sort]);
  const entries = useQuery(entriesQuery(id, sort)).data;
  const { client: asked } = useSearch({ from: '/app/campaigns/$id' });
  const [selected, setSelected] = useState<string | null>(asked ?? null);
  const hours = useQuery(rulesQuery).data?.callingHours;

  const state = useDialerState((s) => s);
  const ctx = state.context;
  const mine = owned && dialerCampaign === id;
  const busy = mine && dialerBusy(state);
  const phoneReady = usePhoneState((s) => s.matches('ready'));
  const phoneLive = usePhoneState((s) => s.matches('live'));
  const calling = mine && (state.matches('calling') || state.matches('movingOn'));
  const current = mine && calling ? ctx.target?.entryId ?? null : null;
  const started = mine && !state.matches('idle');
  const paused = mine && state.matches('paused');
  const elapsed = useTimer(calling && phoneLive);

  useEffect(() => {
    if (!entries?.length) return;
    if (selected && entries.some((e) => e.id === selected)) lastOpen.set(id, selected);
    else setSelected((entries.find((e) => e.id === lastOpen.get(id)) ?? entries[0]!).id);
  }, [entries, selected, id]);
  useEffect(() => {
    if ((busy || paused) && ctx.target) setSelected(ctx.target.entryId);
  }, [busy, paused, ctx.target]);
  useEffect(() => {
    if (mine && ctx.notice) toast(ctx.notice);
  }, [mine, ctx.notice, toast]);

  const chosen = entries?.find((e) => e.id === selected);
  const focus = useMemo(() => {
    if (mine && ctx.target && busy) return { name: ctx.target.name, phone: ctx.target.phone, timezone: ctx.target.timezone };
    const e = entries?.find((x) => x.id === selected);
    return e ? { name: e.name, phone: e.phone, timezone: e.timezone } : null;
  }, [mine, ctx.target, busy, entries, selected]);

  useOnScreen(focus?.name ?? '', focus?.phone ?? '');

  const can = {
    start: mine && phoneReady && !!entries?.length && (state.matches('idle') || state.matches('finished')),
    resume: mine && phoneReady && state.matches('paused'),
    pause: mine && (ctx.interrupted || (ctx.running && busy)),
    // Mid-call, Next and Back hang up and move on.
    move: mine && started && ((phoneReady && state.matches('paused')) || state.matches('calling') || state.matches('redialing')),
    redial: mine && phoneReady && state.matches('paused') && !!ctx.target,
    answered: (calling && !ctx.markedAnswered) || (mine && state.matches('redialing')),
  };
  const send = dialer.send.bind(dialer);
  const maxTries = useSuspenseQuery(meQuery).data?.maxTries ?? campaign?.maxTries ?? 3;
  /** Moves on, so that Start doesn't call someone who has just been dealt with. */
  function selectNext(entryId: string) {
    const at = entries!.findIndex((e) => e.id === entryId);
    const next = entries!.slice(at + 1).find((e) => group(e, maxTries) === 'todo');
    if (next) setSelected(next.id);
  }
  const setOutcome = ({ id: entryId, name, phone, timezone }: QueueEntry) =>
    setOutcomeFor({ entryId, name, phone, timezone, onSaved: (action) => action === 'next' && selectNext(entryId) });
  function calledBack(entryId: string) {
    send({ type: 'OUTCOME_SET', entryId, action: 'next' });
    selectNext(entryId);
  }
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: (entryId: string) => api(`/entries/${entryId}`, { method: 'DELETE' }),
    onSuccess: (_, entryId) => {
      selectNext(entryId);
      void queryClient.invalidateQueries({ queryKey: ['entries', id] });
      void queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      toast('Removed from this campaign');
    },
    onError: (e) => toast(e.message),
  });
  async function startHere() {
    await hearCalls();
    send({ type: 'START', entryId: selected ?? undefined });
  }

  // Space start/pause, arrows next/back, R redial, A answered.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, select, textarea, [role="dialog"]') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ') {
        e.preventDefault();
        if (can.pause) send({ type: 'PAUSE' });
        else if (can.resume) send({ type: 'RESUME' });
        else if (can.start) void startHere();
      } else if (e.key === 'ArrowRight' && can.move) send({ type: 'NEXT' });
      else if (e.key === 'ArrowLeft' && can.move) send({ type: 'BACK' });
      else if (e.key.toLowerCase() === 'r' && can.redial) send({ type: 'REDIAL' });
      else if (e.key.toLowerCase() === 'a' && can.answered) send({ type: 'MARK_ANSWERED' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (campaigns && !campaign) return <p className="text-ink-2">That campaign no longer exists. <Link to="/" className="text-accent underline">Home</Link></p>;

  const asleep = !!focus?.timezone && !!hours && !withinCallingHours(focus.timezone, new Date(), hours);
  const picked = can.resume && selected && selected !== ctx.target?.entryId;
  const [pill, pillTone] = !mine ? ['Ready', '']
    : calling ? (phoneLive ? ['Live call', 'text-good bg-soft-green'] : ['Dialing', 'text-accent bg-soft-blue'])
    : state.matches('wrapUp') || state.matches('saving') || state.matches('ending') ? ['Wrap-up', '']
    : state.matches('redialing') ? ['No answer', '']
    : state.matches('paused') ? ['Paused', 'text-bad bg-soft-red']
    : state.matches('finished') ? ['List complete', '']
    : state.matches('idle') ? ['Ready', ''] : ['Working…', ''];
  const message = !mine
    ? dialingElsewhere ? `You are dialing ${dialingElsewhere.name}. Pause and finish there first.` : ''
    : ctx.interrupted ? 'Incoming call: dialing continues when it ends.' : started ? ctx.message : '';

  return (
    <div className="grid h-full min-h-0 grid-cols-[300px_minmax(0,1fr)] gap-4 max-[1400px]:grid-cols-[270px_minmax(0,1fr)] max-[1400px]:gap-3">
      <Queue campaignId={id} maxTries={maxTries} sort={sort} setSort={setSort} selected={selected}
        onSelect={(entryId) => (busy ? toast('Pause dialing to pick another client') : setSelected(entryId))} current={current} />
      <section className="flex min-h-0 min-w-0 flex-col gap-3.5">
        <div className="card @container shrink-0 px-5 py-4">
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-3">
            {focus && <div className="hidden size-13 shrink-0 place-items-center rounded-full bg-navy text-[18px] font-semibold text-white @2xl:grid">{initials(focus.name)}</div>}
            <div className="min-w-[170px] flex-1">
              <h2 className="truncate text-[19px] leading-7 font-semibold tracking-[-0.015em]" data-testid="client-name">{focus?.name ?? 'Select a client'}</h2>
              <div className="mt-0.5 flex flex-wrap gap-x-2.5 text-[14px] whitespace-nowrap text-ink-2">{focus ? formatPhone(focus.phone) : ' '}
                {focus?.timezone && (
                  <span className={`${asleep ? 'text-bad' : 'text-ink-3'}`} title={asleep ? 'Outside calling hours where they live' : undefined}>{timeIn(focus.timezone, new Date())} there</span>
                )}
              </div>
            </div>
            {/* Only the buttons that do something right now. */}
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              {!busy && chosen && !chosen.dnc && <ScheduleCallback client={{ ...chosen, entryId: chosen.id }} onSaved={() => calledBack(chosen.id)} />}
              {!busy && chosen && !chosen.dnc && <button className="btn" title="Without calling" onClick={() => setOutcome(chosen)}>Set outcome</button>}
              {!busy && chosen && chosen.id !== ctx.target?.entryId && (
                <button className="btn" title="Remove from this campaign" aria-label="Remove from this campaign" disabled={remove.isPending}
                  onClick={() => confirm(`Take ${chosen.name} out of ${campaign?.name ?? 'this campaign'}? Their calls and results are kept.`) && remove.mutate(chosen.id)}>
                  <Icon name="trash" className="size-4" /></button>
              )}
              {can.answered && <button className="btn" title="Mark answered (A)" onClick={() => send({ type: 'MARK_ANSWERED' })}>Answered</button>}
              {busy && can.move && <button className="btn" title="Hang up and call the next client (→)" onClick={() => send({ type: 'NEXT' })}>Next</button>}
              {!busy && can.move && <button className="btn" title="Skip to the next client without calling (→)" onClick={() => send({ type: 'NEXT' })}>Skip</button>}
              {picked ? <button className="btn" onClick={startHere}>Call selected</button>
                : can.redial && <button className="btn" title="Redial (R)" onClick={() => send({ type: 'REDIAL' })}>Redial</button>}
              {can.pause ? (
                <button className="btn h-11 rounded-xl px-5 text-bad" onClick={() => send({ type: 'PAUSE' })}><Icon name="pause" className="size-4" />Pause dialing</button>
              ) : state.matches('paused') && mine ? (
                <button className="btn-primary h-11 rounded-xl px-5" disabled={!can.resume} onClick={() => send({ type: 'RESUME' })}><Icon name="play" className="size-4" />Resume</button>
              ) : (
                <button className="btn-primary h-11 rounded-xl px-5" disabled={!can.start} onClick={startHere}><Icon name="play" className="size-4" />Start dialing</button>
              )}
            </div>
          </div>
          {(started || message) && (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-3">
              {started && <span className={`rounded-full bg-card px-2.5 py-0.5 text-[12px] font-semibold text-ink-2 shadow-[0_0_0_1px_var(--color-line)] ${pillTone}`} data-testid="dialer-state">{pill}</span>}
              {calling && phoneLive && <span className="font-mono">{mmss(elapsed)}</span>}
              {busy && ctx.target && <span className="text-ink-2">Try {ctx.target.tryNo} of {ctx.maxTries}</span>}
              <span data-testid="dialer-message">{message}</span>
            </div>
          )}
        </div>
        {focus ? <ClientDetails key={focus.phone} phone={focus.phone} /> : <p className="px-1 text-ink-3">Pick a client in the queue to see their file.</p>}
      </section>
    </div>
  );
}
