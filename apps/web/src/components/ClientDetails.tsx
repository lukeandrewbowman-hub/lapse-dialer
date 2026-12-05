import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { formatCents, formatPhone, hasRole, productLabel, splitQuotes, type ClientFile, type Note, type TldPolicy } from '@npd/shared';
import { usePhone } from '../layout/PhoneProvider';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { dateTime, mmss, shortDate, timeOrDate } from '../lib/format';
import { callbacksQuery, clientQuery, productNamesQuery, tldQuery } from '../lib/queries';
import { meQuery } from '../lib/session';
import { Icon, type IconName } from './Icon';
import { DeleteCallback, EditCallback } from './ScheduleCallback';
import { Title } from './Title';

/** A labeled detail. It keeps its place when empty, so everything is always in the same spot. */
const Detail = ({ icon, label, value, className = '', children }: { icon: IconName; label: string; value?: string | null | false; className?: string; children?: ReactNode }) => (
  <div className={`min-w-0 border-t border-line py-3 ${className}`}>
    <div className="border-l border-line pr-3 pl-5">
      <div className="text-[12.5px] text-ink-3">{label}</div>
      <div className="mt-1 flex h-5 items-center gap-2 text-[14px] font-medium">
        {value && <><Icon name={icon} className="size-4" /><span className="truncate" title={value}>{value}</span>{children}</>}
      </div>
    </div>
  </div>
);
const Heads = ({ columns, names }: { columns: string; names: string[] }) => (
  <div className={`${columns} h-9 items-center rounded-lg bg-canvas text-[12.5px] text-ink-2`}>{names.map((n) => <span key={n} className="truncate last:text-right">{n}</span>)}</div>
);
const line = 'min-h-11 items-center border-b border-line py-2 last:border-0';
const price = (cents: number | null) => <b className="text-right font-semibold">{cents ? formatCents(cents) : '—'}</b>;
const listed = 'grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,0.8fr)_92px_76px] gap-3 px-3';
const more = 'cursor-pointer font-medium text-accent hover:underline';
const ageOf = (dob: string) => Math.floor((Date.now() - new Date(dob).getTime()) / (365.25 * 864e5));

function CopyNumber({ phone }: { phone: string }) {
  const toast = useToast();
  return (
    <button className="cursor-pointer text-ink-3 hover:text-ink" aria-label="Copy number" title="Copy"
      onClick={() => navigator.clipboard.writeText(formatPhone(phone)).then(() => toast('Number copied'), () => toast("Couldn't copy"))}><Icon name="copy" className="size-4" /></button>
  );
}

/** One thing that happened, with what is known about it underneath. */
const Event = ({ icon, under, side, children }: { icon: IconName; under: ReactNode; side?: ReactNode; children: ReactNode }) => (
  <div className="flex items-start gap-3 border-b border-line py-2.5 last:border-0">
    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-canvas"><Icon name={icon} className="size-4" /></span>
    <div className="min-w-0 flex-1">{children}<div className="mt-0.5 text-[12.5px] text-ink-3">{under}</div></div>
    {side}
  </div>
);

function NoteItem({ phone, note }: { phone: string; note: Note }) {
  const toast = useToast();
  const [full, setFull] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const body = full ?? note.body;
  const long = body.length > 180 || body.split('\n').length > 2;
  const reveal = () =>
    api<{ body: string }>(`/clients/${phone}/notes/${note.id}/reveal`, { method: 'POST', body: {} }).then((r) => { setFull(r.body); setOpen(true); }, (e: Error) => toast(e.message));
  return (
    <Event icon="note"
      under={<>
        {[note.at && (note.at.length > 10 ? dateTime(note.at) : shortDate(note.at)), note.by].filter(Boolean).join(' · ')}
        {note.masked && full === null && <button className={`ml-2 ${more}`} title="This is logged" onClick={reveal}>Show numbers</button>}
      </>}
      side={long && <button className="grid size-8 cursor-pointer place-items-center rounded-lg hover:bg-canvas" aria-label={open ? 'Show less' : 'Show the whole note'} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="down" className={`size-4 ${open ? 'rotate-180' : ''}`} /></button>}>
      <p className={`break-words whitespace-pre-wrap ${long && !open ? 'line-clamp-2' : ''}`}>{body}</p>
    </Event>
  );
}

function AddNote({ phone }: { phone: string }) {
  const client = useQueryClient();
  const toast = useToast();
  const add = useMutation({
    mutationFn: (body: string) => api(`/clients/${phone}/notes`, { method: 'POST', body: { body } }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['client', phone] }),
    onError: (e) => toast(e.message),
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = String(new FormData(form).get('note')).trim();
    if (body) add.mutate(body, { onSuccess: () => form.reset() });
  }
  return (
    <form onSubmit={submit} className="my-2.5 flex gap-2.5">
      <input className="field h-10" name="note" placeholder="Add a note about this client…" aria-label="Add a note" autoComplete="off" />
      <button className="btn-primary h-10 px-5" disabled={add.isPending}>Add note</button>
    </form>
  );
}

const FEW = 4;
const TABS = ['Notes', 'Calls', 'Callbacks'] as const;
const HISTORY_OPEN = 'npd.historyOpen';

function History({ file, notes, loading }: { file: ClientFile; notes: Note[]; loading: boolean }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>('Notes');
  const [all, setAll] = useState(false);
  // Closed unless the agent opened it last time.
  const [open, setOpen] = useState(() => localStorage.getItem(HISTORY_OPEN) === '1');
  const toggle = () => { localStorage.setItem(HISTORY_OPEN, open ? '0' : '1'); setOpen(!open); };
  const me = useSuspenseQuery(meQuery).data!;
  const { setOutcomeFor } = usePhone();
  const callbacks = (useQuery(callbacksQuery).data ?? []).filter((c) => c.phone === file.phone);
  const rows = { Notes: notes, Calls: file.calls, Callbacks: callbacks }[tab];
  const some = <T,>(list: T[]) => (all ? list : list.slice(0, FEW));
  return (
    <section className="card shrink-0 px-5 py-3">
      <div className="flex items-center gap-3">
        <button className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left text-[15px] font-semibold" aria-expanded={open} onClick={toggle}>
          <Icon name="history" className="size-[18px]" />Activity & call history
          <span className="text-[13px] font-normal text-ink-3">{notes.length} notes · {file.calls.length} calls{callbacks.length ? ` · ${callbacks.length} callback${callbacks.length > 1 ? 's' : ''}` : ''}</span>
          <Icon name="down" className={`ml-auto size-4 ${open ? 'rotate-180' : ''}`} />
        </button>
        {open && rows.length > FEW && <button className={more} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `View all ${rows.length}`}</button>}
      </div>
      {open && <>
      <div role="tablist" className="mt-1.5 flex border-b border-line">
        {TABS.map((t) => <button key={t} role="tab" aria-selected={tab === t} className="tab" onClick={() => { setTab(t); setAll(false); }}>{t}</button>)}
      </div>
      {tab === 'Notes' && <AddNote phone={file.phone} />}
      {!rows.length && <p className="py-2 text-ink-3">{tab === 'Notes' && loading ? 'Loading…' : { Notes: 'No notes.', Calls: 'No calls yet.', Callbacks: 'No callbacks waiting.' }[tab]}</p>}
      {tab === 'Notes' && some(notes).map((n) => <NoteItem key={n.id} phone={file.phone} note={n} />)}
      {tab === 'Calls' && some(file.calls).map((c) => (
        <Event key={c.id} icon={c.direction} under={[dateTime(c.at), c.by].filter(Boolean).join(' · ')} side={<span className="flex gap-3">
          {!!c.talkSeconds && <span className="font-mono text-ink-2">{mmss(c.talkSeconds)}</span>}
          {(c.userId === me.id || hasRole(me.role, 'manager')) && !file.dnc && <button className={more} aria-label={`Edit outcome of the call on ${dateTime(c.at)}`}
            onClick={() => setOutcomeFor({ name: file.client?.name ?? '', phone: file.phone, timezone: null, edit: c })}>Edit</button>}
        </span>}>
          {c.outcome ?? (c.talkSeconds ? 'Talked' : 'Not connected')}
        </Event>
      ))}
      {tab === 'Callbacks' && some(callbacks).map((c) => (
        <Event key={c.entryId} icon="calendar" under={[c.campaign, c.by].filter(Boolean).join(' · ')} side={<span className="flex items-center gap-3"><EditCallback callback={c} className={more} /><DeleteCallback callback={c} /></span>}>{dateTime(c.at)}{c.notes && <p className="text-ink-2">{c.notes}</p>}</Event>
      ))}
      </>}
    </section>
  );
}

/** Admins can give a product code a name the whole team sees. */
function ProductName({ code, names }: { code: string; names: Record<string, string> }) {
  const admin = useSuspenseQuery(meQuery).data?.role === 'admin';
  const client = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const label = productLabel(code, names);
  const save = async (name: string) => {
    setEditing(false);
    if (name.trim() === (names[code.toUpperCase()] ?? '')) return;
    await api('/product-names', { method: 'POST', body: { code, name } }).catch((e: Error) => toast(e.message));
    void client.invalidateQueries({ queryKey: ['product-names'] });
  };
  if (editing) {
    return (
      <input className="field h-7" autoFocus aria-label={`Name for ${code}`} placeholder={code} defaultValue={names[code.toUpperCase()] ?? ''}
        onBlur={(e) => save(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setEditing(false); }} />
    );
  }
  if (!admin || !code) return <span className="block truncate font-medium" title={code}>{label}</span>;
  return <button className="block max-w-full cursor-pointer truncate text-left font-medium hover:underline" title={`${code}: click to rename`} onClick={() => setEditing(true)}>{label}</button>;
}

function Policy({ p, names }: { p: TldPolicy; names: Record<string, string> }) {
  const extra = p.extra.filter(([k, v]) => !/^mode$/i.test(k) || !/month/i.test(v)).map(([k, v]) => `${k} ${/^\d{4}-\d\d-\d\d$/.test(v) ? shortDate(v) : v}`);
  return (
    <div data-testid="tld-policy" className={`${listed} ${line}`}>
      <span className="min-w-0"><ProductName code={p.code} names={names} />{extra.length > 0 && <small className="block text-[12px] text-ink-2">{extra.join(' · ')}</small>}</span>
      <span className="truncate capitalize">{p.carrier.toLowerCase()}</span>
      <span>{p.faceCents ? formatCents(p.faceCents).replace('.00', '') : '—'}</span>
      <span className="whitespace-nowrap">{p.sold ? shortDate(p.sold) : '—'}</span>
      {price(p.premiumCents)}
    </div>
  );
}

export function ClientDetails({ phone }: { phone: string }) {
  const file = useQuery(clientQuery(phone)).data;
  const tldResult = useQuery(tldQuery(phone));
  const names = useQuery(productNamesQuery).data ?? {};
  const [showQuoted, setShowQuoted] = useState(false);
  if (!file) return <p className="p-2 text-ink-3">Loading…</p>;
  const c = file.client;
  const tld = tldResult.data?.state === 'found' ? tldResult.data : null;
  const t = tld?.client;
  // TLD is the system of record, so its details win.
  const place = t?.city || t?.state ? t : c;
  const last = file.calls[0];
  const notes = [...file.notes, ...(tld?.notes ?? [])].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  // Someone TLD doesn't have still shows what the carrier's file says.
  const fromFile = [...new Map(file.policies.map((p) => [`${p.code} ${p.kind}`, p])).values()]
    .map((p): TldPolicy => ({ code: p.code ?? p.kind ?? '', carrier: '', premiumCents: p.premiumCents, faceCents: null, sold: '', quoted: false, extra: [] }));
  const { active, quoted } = splitQuotes(tld?.policies ?? fromFile, file.policies, names);
  const total = active.reduce((sum, p) => sum + (p.premiumCents ?? 0), 0);
  const lookup = tldResult.isPending ? 'Looking up TLD…' : tldResult.data?.state === 'missing' ? "This number isn't in TLD." : tldResult.error?.message;
  return (
    <div className="@container -m-1 flex min-h-0 flex-1 flex-col gap-3.5 overflow-auto p-1">
      <section className="card shrink-0 px-5 pt-4 pb-1">
        <Title text="Contact information">
          <span className="truncate text-ink-3">
            {file.dnc && <b className="text-bad">Do not call</b>} {lookup ?? (t?.name && t.name !== c?.name && `${t.name} in TLD`)}
          </span>
        </Title>
        {/* Shifted left so the first column's divider is cut off, however many columns fit. */}
        <div className="mt-2.5 overflow-hidden">
          <div className="-ml-[21px] grid grid-cols-2 @lg:grid-cols-3 @2xl:grid-cols-[3fr_3fr_2.2fr_2.4fr]">
            <Detail icon="phone" label="Phone" value={formatPhone(phone)} className="hidden @2xl:block"><CopyNumber phone={phone} /></Detail>
            <Detail icon="calendar" label="Date of birth" value={t?.dob && `${shortDate(t.dob)} (${ageOf(t.dob)})`} />
            <Detail icon="mail" label="Email" value={t?.email || c?.email} className="@2xl:col-span-2" />
            <Detail icon="pin" label="Address" value={t?.address || c?.address} />
            <Detail icon="pin" label="City, state, zip" value={[place?.city, [place?.state, place?.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')} />
            <Detail icon="building" label="County" value={t?.county?.replace(/ county$/i, '')} />
            <Detail icon="clock" label="Last call" value={last && [timeOrDate(last.at), last.outcome ?? (last.talkSeconds ? null : 'Not connected'), last.by].filter(Boolean).join(' · ')} />
          </div>
        </div>
      </section>
      {(tld || (!tldResult.isPending && fromFile.length > 0)) && (
        <section className="card shrink-0 px-5 pt-4 pb-2">
          <Title icon="shield" text="Insurance policies">{active.length > 0 && <span>Total monthly premium: <b className="ml-1 text-[17px] font-semibold">{formatCents(total)}</b></span>}</Title>
          <div className="mt-2.5">
            {active.length ? <Heads columns={listed} names={['Policy', 'Carrier', 'Face amount', 'Date sold', 'Monthly']} /> : <p className="pb-2 text-ink-3">No sold policies in TLD.</p>}
            {active.map((p, i) => <Policy key={i} p={p} names={names} />)}
            {showQuoted && <div className="border-t border-line opacity-65">{quoted.map((p, i) => <Policy key={i} p={p} names={names} />)}</div>}
          </div>
          {quoted.length > 0 && <button className={`mb-2 px-3 ${more}`} aria-expanded={showQuoted} onClick={() => setShowQuoted(!showQuoted)}>{showQuoted ? 'Hide quoted' : `Show ${quoted.length} quoted`}</button>}
        </section>
      )}
      <History file={file} notes={notes} loading={tldResult.isPending} />
    </div>
  );
}
