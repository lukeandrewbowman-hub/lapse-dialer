import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { formatCents, formatPhone, type QueueEntry, type Sort } from '@npd/shared';
import { useTitle } from '../layout/AppLayout';
import { dialerBusy, useDialerState, usePhone, usePhoneState } from '../layout/PhoneProvider';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { daysUntil, initials, mmss, shortDate, timeOrDate } from '../lib/format';
import { campaignsQuery, clientQuery, entriesQuery } from '../lib/queries';

type Filter = 'all' | 'todo' | 'ans' | 'done';

function group(e: QueueEntry, maxTries: number): Exclude<Filter, 'all'> {
  if (e.status === 'answered' || e.status === 'converted') return 'ans';
  if (e.status === 'new' || e.status === 'callback' || (e.status === 'in_progress' && e.tries < maxTries)) return 'todo';
  return 'done';
}

function label(e: QueueEntry, maxTries: number, onCall: boolean): [string, string] {
  if (onCall) return ['On call', 'text-navy border-[#9cbbe6] bg-[#eef4fd]'];
  if (e.claimedBy) return [`${e.claimedBy.split(' ')[0]} calling`, 'text-navy border-[#9cbbe6] bg-[#eef4fd]'];
  if (e.dnc || e.status === 'dnc') return ['Do not call', 'text-bad border-[#ec9a9a] bg-[#fdf3f3]'];
  if (e.status === 'callback' && e.callbackAt) {
    return new Date(e.callbackAt) <= new Date() ? ['Callback due', 'text-[#c97a12] border-[#ecc27f] bg-[#fdf8ee]'] : [`Callback ${timeOrDate(e.callbackAt)}`, ''];
  }
  if (e.status === 'converted' || e.status === 'answered') return [e.outcome ?? 'Answered', 'text-good border-[#5bbd85] bg-[#f1faf4]'];
  if (e.status === 'skipped') return ['Skipped', ''];
  if (e.status === 'done') return [e.outcome ?? 'No answer', ''];
  if (e.status === 'in_progress') return [`Try ${e.tries}/${maxTries}`, ''];
  return ['New', ''];
}

function Lapse({ date }: { date: string | null }) {
  if (!date) return null;
  const days = daysUntil(date);
  if (days < 0) return <span className="font-mono text-[11px] text-bad">lapsed</span>;
  const tone = days <= 3 ? 'bg-bad' : days <= 7 ? 'bg-[#c97a12]' : 'bg-navy';
  return (
    <span className="flex items-center gap-1.5" title={`Lapses ${shortDate(date)}`}>
      <span className="h-1 w-8 overflow-hidden rounded bg-line"><i className={`block h-full ${tone}`} style={{ width: `${Math.max(4, 100 - (days / 31) * 100)}%` }} /></span>
      <span className="min-w-[22px] text-right font-mono text-[11px] text-ink-3">{days}d</span>
    </span>
  );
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
    <aside className="card flex min-h-0 flex-col overflow-hidden bg-pane">
      <div className="border-b border-line px-4 pt-4 pb-2">
        <div className="flex items-center gap-2">
          <b className="text-[14px]">Call queue</b><span className="font-mono text-ink-3">{counts.all || ''}</span>
          <button className="ml-auto cursor-pointer font-semibold text-[#0f56a8]" onClick={() => setAdding(!adding)}>+ Add client</button>
        </div>
        {adding && <AddClient campaignId={campaignId} onDone={() => setAdding(false)} />}
        <input className="field mt-3 h-[34px]" placeholder="Search name or number" aria-label="Search the queue" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <div className="mt-2.5 grid grid-cols-4 gap-0.5 rounded-lg bg-[#eef2f7] p-0.5">
          {chips.map(([key, text]) => (
            <button key={key} onClick={() => setFilter(key)} className={`h-[26px] cursor-pointer rounded-md text-[11.5px] font-medium ${filter === key ? 'bg-white shadow-sm' : 'text-ink-2'}`}>
              {text}<span className="ml-1 font-mono text-[10.5px] text-ink-3">{counts[key]}</span>
            </button>
          ))}
        </div>
        <label className="mt-2 flex items-center justify-end gap-2 text-[12px] text-ink-3">Sort
          <select className="cursor-pointer bg-transparent font-medium text-ink-2 outline-none" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="urgent">Most urgent first</option><option value="list">List order</option>
          </select>
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-2 py-1.5" role="listbox" aria-label="Clients">
        {!entries && <p className="p-3 text-ink-3">Loading your list…</p>}
        {entries && !shown.length && <p className="p-3 text-ink-3">{entries.length ? 'No clients match.' : 'This list is empty. Add a client to start.'}</p>}
        {shown.map((e) => {
          const [text, tone] = label(e, maxTries, e.id === current);
          const muted = group(e, maxTries) === 'done';
          return (
            <div key={e.id} role="option" tabIndex={0} aria-selected={e.id === selected} data-current={e.id === current} data-testid="queue-row"
              onClick={() => onSelect(e.id)} onKeyDown={(k) => k.key === 'Enter' && onSelect(e.id)}
              className={`cursor-pointer rounded-[10px] px-3 py-2.5 hover:bg-white ${e.id === current ? 'bg-white shadow-[0_0_0_1.5px_#0f56a8]' : e.id === selected ? 'bg-white shadow-[0_0_0_1px_var(--color-line)]' : ''} ${muted ? 'opacity-60' : ''}`}>
              <div className="flex items-center gap-2">
                <span className="flex-1 truncate font-medium">{e.name}</span>
                <span className={`rounded-full border border-line bg-white px-2 py-px text-[11px] font-semibold whitespace-nowrap text-ink-2 ${tone}`}>{text}</span>
              </div>
              <div className="mt-1 flex items-center gap-2 text-[12px] text-ink-3">
                <span className="flex-1 truncate"><span className="font-mono">{formatPhone(e.phone)}</span>{e.kinds.length ? ` · ${e.kinds.join(' · ')}` : ''}
                  {e.today >= 2 ? <span className="text-[#c97a12]"> · {e.today}× today</span> : e.dials ? ` · ${e.dials} dial${e.dials > 1 ? 's' : ''}` : ''}</span>
                <Lapse date={e.lapseDate} />
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

const Box = ({ title, children, className = '' }: { title: string; children: ReactNode; className?: string }) => (
  <section className={`card min-w-0 bg-pane px-4 py-3.5 ${className}`}>
    <h3 className="mb-2.5 border-b border-line pb-2.5 text-[13px] font-semibold">{title}</h3>
    {children}
  </section>
);
const Row = ({ k, children }: { k: string; children: ReactNode }) => (
  <div className="flex justify-between gap-3 border-b border-[#e9eef5] py-1.5 last:border-0"><span className="text-ink-2">{k}</span><b className="min-w-0 text-right font-medium">{children}</b></div>
);

function ClientDetails({ phone }: { phone: string }) {
  const file = useQuery(clientQuery(phone)).data;
  if (!file) return <p className="p-2 text-ink-3">Loading…</p>;
  const c = file.client;
  return (
    // Two columns with Notes full width when the column is narrow; three side by side when there is room.
    <div className="@container min-h-0 overflow-auto pb-1">
    <div className="grid grid-cols-2 content-start gap-3.5 @3xl:grid-cols-3">
      <Box title="At risk">
        {!file.policies.length && <p className="text-ink-3">No policy details in this list.</p>}
        {file.policies.map((p) => (
          <Row key={p.id} k={p.product ?? 'Policy'}>
            {p.lapseDate ? `${daysUntil(p.lapseDate) < 0 ? 'Lapsed' : 'Lapses'} ${shortDate(p.lapseDate)}` : ''}
            {p.premiumCents != null && <span className="font-mono"> · {formatCents(p.premiumCents)}</span>}
          </Row>
        ))}
        {file.policies[0]?.lastPayment && <Row k="Last payment">{shortDate(file.policies[0].lastPayment)}</Row>}
      </Box>
      <Box title="Client">
        <Row k="Phone"><span className="font-mono whitespace-nowrap">{formatPhone(file.phone)}</span></Row>
        {c?.email && <Row k="Email">{c.email}</Row>}
        {c?.address && <Row k="Address">{c.address}</Row>}
        {(c?.city || c?.state) && <Row k="City">{[c.city, c.state, c.zip].filter(Boolean).join(', ')}</Row>}
        {file.dnc && <Row k="Do not call"><span className="text-bad">Yes</span></Row>}
      </Box>
      <Box title="Notes" className="col-span-2 @3xl:col-span-1">
        {!file.notes.length && <p className="text-ink-3">No notes.</p>}
        {file.notes.map((n) => (
          <div key={n.id} className="border-b border-[#e9eef5] py-1.5 last:border-0">
            <p className="whitespace-pre-wrap">{n.body}</p>
            <small className="text-ink-3">{[timeOrDate(n.at), n.by].filter(Boolean).join(' · ')}</small>
          </div>
        ))}
      </Box>
      <Box title="Call history" className="col-span-full">
        {!file.calls.length && <p className="text-ink-3">Never called.</p>}
        {file.calls.length > 0 && (
          <table className="w-full">
            <thead><tr className="text-left text-[11.5px] text-ink-3"><th className="font-normal">When</th><th className="font-normal">Agent</th><th className="font-normal">Talk</th><th className="font-normal">Outcome</th></tr></thead>
            <tbody>
              {file.calls.map((call) => (
                <tr key={call.id} className="border-t border-[#e9eef5]">
                  <td className="py-1.5">{new Date(call.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
                  <td>{call.by ?? ''}</td><td className="font-mono">{call.talkSeconds != null ? mmss(call.talkSeconds) : ''}</td><td>{call.outcome ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Box>
    </div>
    </div>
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

export function CampaignPage() {
  const { id } = useParams({ from: '/app/campaigns/$id' });
  const { useCampaign, dialer, dialerCampaign } = usePhone();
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
  const [selected, setSelected] = useState<string | null>(null);

  const state = useDialerState((s) => s);
  const ctx = state.context;
  const mine = owned && dialerCampaign === id;
  const busy = mine && dialerBusy(state);
  const phoneReady = usePhoneState((s) => s.matches('ready'));
  const phoneLive = usePhoneState((s) => s.matches('live'));
  const calling = mine && (state.matches('calling') || state.matches('movingOn'));
  const current = mine && calling ? ctx.target?.entryId ?? null : null;
  const started = mine && !state.matches('idle');
  const elapsed = useTimer(calling && phoneLive);

  useEffect(() => {
    if (entries?.length && (!selected || !entries.some((e) => e.id === selected))) setSelected(entries[0]!.id);
  }, [entries, selected]);
  useEffect(() => {
    if (mine && ctx.target) setSelected(ctx.target.entryId);
  }, [mine, ctx.target]);
  useEffect(() => {
    if (mine && ctx.notice) toast(ctx.notice);
  }, [mine, ctx.notice, toast]);

  const focus = useMemo(() => {
    if (mine && ctx.target && busy) return { name: ctx.target.name, phone: ctx.target.phone };
    const e = entries?.find((x) => x.id === selected);
    return e ? { name: e.name, phone: e.phone } : null;
  }, [mine, ctx.target, busy, entries, selected]);

  const can = {
    start: mine && phoneReady && !!entries?.length && (state.matches('idle') || state.matches('finished')),
    resume: mine && phoneReady && state.matches('paused'),
    pause: mine && ctx.running && busy,
    // Mid-call, Next and Back hang up and move on.
    move: mine && started && ((phoneReady && state.matches('paused')) || state.matches('calling')),
    redial: mine && phoneReady && state.matches('paused') && !!ctx.target,
    answered: calling && !ctx.markedAnswered,
  };
  const send = dialer.send.bind(dialer);
  const startHere = () => send({ type: 'START', entryId: selected ?? undefined });

  // Space start/pause, arrows next/back, R redial, A answered.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, select, textarea, [role="dialog"]') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ') {
        e.preventDefault();
        if (can.pause) send({ type: 'PAUSE' });
        else if (can.resume) send({ type: 'RESUME' });
        else if (can.start) startHere();
      } else if (e.key === 'ArrowRight' && can.move) send({ type: 'NEXT' });
      else if (e.key === 'ArrowLeft' && can.move) send({ type: 'BACK' });
      else if (e.key.toLowerCase() === 'r' && can.redial) send({ type: 'REDIAL' });
      else if (e.key.toLowerCase() === 'a' && can.answered) send({ type: 'MARK_ANSWERED' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (campaigns && !campaign) return <p className="text-ink-2">That campaign no longer exists. <Link to="/" className="text-navy underline">Home</Link></p>;

  const [pill, pillTone] = !mine ? ['Ready', '']
    : calling ? (phoneLive ? ['Live call', 'text-good shadow-[0_0_0_1px_#5bbd85] bg-[#f1faf4]'] : ['Dialing', 'text-[#0f56a8] shadow-[0_0_0_1px_#9cbbe6] bg-[#eef4fd]'])
    : state.matches('wrapUp') || state.matches('saving') || state.matches('ending') ? ['Wrap-up', '']
    : state.matches('paused') ? ['Paused', 'text-bad shadow-[0_0_0_1px_#ec9a9a] bg-[#fdf3f3]']
    : state.matches('finished') ? ['List complete', '']
    : state.matches('idle') ? ['Ready', ''] : ['Working…', ''];
  const message = !mine
    ? dialingElsewhere ? `You are dialing ${dialingElsewhere.name}. Pause and finish there first.` : ''
    : ctx.message;
  const icon = 'grid size-9 cursor-pointer place-items-center rounded-[9px] bg-tint font-semibold text-navy hover:bg-[#dbe4f0] disabled:cursor-default disabled:opacity-40';
  const big = 'flex h-9 cursor-pointer items-center gap-2 rounded-[9px] px-4 font-semibold whitespace-nowrap disabled:cursor-default disabled:opacity-50';
  const primary = `${big} bg-navy text-white hover:bg-navy-hi`;

  return (
    <div className="grid h-full min-h-0 grid-cols-[300px_minmax(0,1fr)] gap-4 max-[1400px]:grid-cols-[270px_minmax(0,1fr)] max-[1400px]:gap-3">
      <Queue campaignId={id} maxTries={campaign?.maxTries ?? 3} sort={sort} setSort={setSort} selected={selected}
        onSelect={(entryId) => (busy ? toast('Pause dialing to pick another client') : setSelected(entryId))} current={current} />
      <section className="flex min-h-0 min-w-0 flex-col gap-3.5">
        <div className="card bg-pane p-[18px]">
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-3">
            <div className="grid size-[52px] shrink-0 place-items-center rounded-full bg-linear-135 from-[#2a6fc0] to-navy text-[17px] font-semibold text-white shadow-[0_0_0_3px_#fff,0_0_0_4px_var(--color-line)]">
              {focus ? initials(focus.name) : '–'}
            </div>
            <div className="min-w-[170px] flex-1">
              <h2 className="truncate text-[17px] font-semibold" data-testid="client-name">{focus?.name ?? 'Select a client'}</h2>
              <div className="mt-0.5 font-mono text-ink-2">{focus ? formatPhone(focus.phone) : ' '}</div>
            </div>
            <div className="ml-auto flex items-center gap-2">
              <button className={icon} title="Back (←)" aria-label="Back" disabled={!can.move} onClick={() => send({ type: 'BACK' })}>‹</button>
              <button className={icon} title="Redial (R)" aria-label="Redial" disabled={!can.redial} onClick={() => send({ type: 'REDIAL' })}>↻</button>
              <button className={`${icon} w-auto px-3`} title="Mark answered (A)" disabled={!can.answered} onClick={() => send({ type: 'MARK_ANSWERED' })}>Answered</button>
              <button className={icon} title="Next (→)" aria-label="Next" disabled={!can.move} onClick={() => send({ type: 'NEXT' })}>›</button>
              {can.pause ? (
                <button className={`${big} bg-white text-bad shadow-[inset_0_0_0_1.5px_var(--color-bad)] hover:bg-[#fdf3f3]`} onClick={() => send({ type: 'PAUSE' })}>Pause dialing</button>
              ) : state.matches('paused') && mine ? (
                <button className={primary} disabled={!can.resume} onClick={() => send({ type: 'RESUME' })}>Resume</button>
              ) : (
                <button className={primary} disabled={!can.start} onClick={startHere}>Start dialing</button>
              )}
            </div>
          </div>
          <div className="mt-4 grid grid-cols-[auto_auto_minmax(0,1fr)] gap-7 rounded-[10px] bg-[#edf1f6] px-4 py-3">
            <div>
              <small className="mb-1 block text-[11.5px] text-ink-3">Call status</small>
              <div className="flex h-6 items-center gap-2">
                <span className={`rounded-full bg-white px-2.5 py-0.5 text-[12px] text-ink-2 shadow-[0_0_0_1px_var(--color-line)] ${pillTone}`} data-testid="dialer-state">{pill}</span>
                {calling && phoneLive && <span className="font-mono">{mmss(elapsed)}</span>}
              </div>
            </div>
            <div>
              <small className="mb-1 block text-[11.5px] text-ink-3">Attempt</small>
              <div className="flex h-6 items-center gap-1.5 font-medium">
                {mine && ctx.target ? (
                  <>Attempt {ctx.target.tryNo} of {ctx.maxTries}
                    {Array.from({ length: ctx.maxTries }, (_, i) => (
                      <i key={i} className={`size-2 rounded-full ${i + 1 < ctx.target!.tryNo ? 'bg-[#0f56a8]' : i + 1 === ctx.target!.tryNo ? 'bg-good' : 'bg-[#d6dee8]'}`} />
                    ))}
                  </>
                ) : '—'}
              </div>
            </div>
            <div className="min-w-0">
              <small className="mb-1 block text-[11.5px] text-ink-3">Next</small>
              <div className="flex h-6 items-center truncate" data-testid="dialer-message">{message}</div>
            </div>
          </div>
        </div>
        {focus ? <ClientDetails phone={focus.phone} /> : <p className="px-1 text-ink-3">Pick a client in the queue to see their file.</p>}
      </section>
    </div>
  );
}
