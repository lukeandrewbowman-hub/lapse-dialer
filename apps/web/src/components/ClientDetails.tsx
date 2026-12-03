import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { formatCents, productLabel, splitQuotes, type ClientFile, type Note, type TldPolicy } from '@npd/shared';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { daysUntil, shortDate, timeOrDate } from '../lib/format';
import { clientQuery, productNamesQuery, tldQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

const Section = ({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) => (
  <section className="min-w-0">
    <div className="mb-2.5 flex items-baseline justify-between gap-3 border-b border-line pb-1.5"><h3 className="text-[15px] font-semibold whitespace-nowrap">{title}</h3>{aside}</div>
    {children}
  </section>
);
/** A labeled box. It keeps its place when empty, so everything is always in the same spot. */
const Field = ({ label, value, className = '' }: { label: string; value?: string | null | false; className?: string }) => (
  <div className={`min-w-0 ${className}`}>
    <div className="mb-1 text-[12px] font-semibold">{label}</div>
    <div className="h-8 truncate rounded-md border border-line px-2.5 leading-[30px]" title={value || undefined}>{value}</div>
  </div>
);
const Heads = ({ columns, names }: { columns: string; names: string[] }) => (
  <div className={`${columns} pb-1 text-[12px] font-semibold text-ink-2`}>{names.map((n) => <span key={n} className="last:text-right">{n}</span>)}</div>
);
const line = 'items-center border-t border-line py-1.5';
const price = (cents: number | null) => <b className="text-right font-semibold">{cents ? formatCents(cents) : ''}</b>;
const saving = 'grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_76px] gap-3';
const listed = 'grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_64px_88px_76px] gap-3';
const ageOf = (dob: string) => Math.floor((Date.now() - new Date(dob).getTime()) / (365.25 * 864e5));

function NoteItem({ phone, note }: { phone: string; note: Note }) {
  const toast = useToast();
  const [full, setFull] = useState<string | null>(null);
  const reveal = () =>
    api<{ body: string }>(`/clients/${phone}/notes/${note.id}/reveal`, { method: 'POST', body: {} }).then((r) => setFull(r.body), (e: Error) => toast(e.message));
  return (
    <div className="border-b border-[#e9eef5] py-1.5 last:border-0">
      <p className="break-words whitespace-pre-wrap">{full ?? note.body}</p>
      <small className="text-ink-3">
        {[note.at && (note.at.length > 10 ? timeOrDate(note.at) : shortDate(note.at)), note.by].filter(Boolean).join(' · ')}
        {note.masked && full === null && <button className="ml-2 cursor-pointer font-semibold text-[#0f56a8]" title="This is logged" onClick={reveal}>Show numbers</button>}
      </small>
    </div>
  );
}

function Notes({ phone, notes, loading }: { phone: string; notes: Note[]; loading: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const [all, setAll] = useState(false);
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
    <>
      <form onSubmit={submit} className="mb-1.5 flex gap-2">
        <input className="field h-8" name="note" placeholder="Add a note" aria-label="Add a note" autoComplete="off" />
        <button className="btn h-8" disabled={add.isPending}>Add note</button>
      </form>
      {!notes.length && <p className="text-ink-3">{loading ? 'Loading…' : 'No notes.'}</p>}
      {(all ? notes : notes.slice(0, 4)).map((n) => <NoteItem key={n.id} phone={phone} note={n} />)}
      {notes.length > 4 && <button className="mt-1.5 cursor-pointer font-semibold text-[#0f56a8]" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `${notes.length - 4} more`}</button>}
    </>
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
  if (!admin || !code) return <b className="block truncate" title={code}>{label}</b>;
  return <button className="block max-w-full cursor-pointer truncate text-left font-bold hover:underline" title={`${code}: click to rename`} onClick={() => setEditing(true)}>{label}</button>;
}

/** The carrier gives a lapse date only once a policy has lapsed or is set to. Until then we know what it is paid to. */
const standing = (p: ClientFile['policies'][number]) =>
  p.paymentStatus ? p.paymentStatus : p.paidTo ? `Paid to ${shortDate(p.paidTo)}` : p.lapseDate ? `${daysUntil(p.lapseDate) < 0 ? 'Lapsed' : 'Lapses'} ${shortDate(p.lapseDate)}` : '';

function Policy({ p, names }: { p: TldPolicy; names: Record<string, string> }) {
  const extra = p.extra.filter(([k, v]) => !/^mode$/i.test(k) || !/month/i.test(v)).map(([k, v]) => `${k} ${/^\d{4}-\d\d-\d\d$/.test(v) ? shortDate(v) : v}`);
  return (
    <div data-testid="tld-policy" className={`${listed} ${line}`}>
      <span className="min-w-0"><ProductName code={p.code} names={names} />{extra.length > 0 && <small className="block text-[12px] text-ink-2">{extra.join(' · ')}</small>}</span>
      <span className="truncate capitalize">{p.carrier.toLowerCase()}</span>
      <span>{p.faceCents ? formatCents(p.faceCents).replace('.00', '') : ''}</span>
      <span className="whitespace-nowrap">{p.sold && shortDate(p.sold)}</span>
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
  const email = t?.email || c?.email;
  const address = t?.address || c?.address;
  const payment = file.policies.find((p) => p.lastPayment);
  const last = file.calls[0];
  const notes = [...file.notes, ...(tld?.notes ?? [])].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const { active, quoted } = splitQuotes(tld?.policies ?? [], file.policies, names);
  const total = active.reduce((sum, p) => sum + (p.premiumCents ?? 0), 0);
  const lookup = tldResult.isPending ? 'Looking up TLD…' : tldResult.data?.state === 'missing' ? "This number isn't in TLD." : tldResult.error?.message;
  return (
    <div className="card @container min-h-0 overflow-auto bg-white px-5 py-4">
      <Section title="Contact" aside={
        <span className="truncate text-ink-3">
          {file.dnc && <b className="text-bad">Do not call</b>} {lookup ?? (t?.name && t.name !== c?.name && `${t.name} in TLD`)}
        </span>}>
        <div className="grid grid-cols-3 gap-x-4 gap-y-2.5 @3xl:grid-cols-6">
          <Field label="Date of birth" value={t?.dob && `${shortDate(t.dob)} (${ageOf(t.dob)})`} />
          <Field label="Email" value={t?.email || c?.email} className="col-span-2" />
          <Field label="Address" value={t?.address || c?.address} className="col-span-2" />
          <Field label="City" value={place?.city} />
          <Field label="State" value={place?.state} />
          <Field label="Zip code" value={place?.zip} />
          <Field label="County" value={t?.county?.replace(/ county$/i, '')} />
          <Field label="Last call" value={last && [timeOrDate(last.at), last.outcome ?? (last.talkSeconds ? null : 'Not connected'), last.by].filter(Boolean).join(' · ')} className="col-span-3" />
        </div>
      </Section>
      {/* Notes go underneath when there isn't room beside the policies. */}
      <div className="mt-5 grid gap-x-7 gap-y-5 @4xl:grid-cols-[3fr_2fr]">
        <div className="flex min-w-0 flex-col gap-5">
          {file.policies.length > 0 && (
            <Section title="Needs saving" aside={payment?.lastPayment && <span className="text-ink-2">Last payment {shortDate(payment.lastPayment)}</span>}>
              <Heads columns={saving} names={['Policy', 'Status', 'Monthly']} />
              {file.policies.map((p) => (
                <div key={p.id} className={`${saving} ${line}`}><b className="truncate">{productLabel(p.code, names, p.kind)}</b><span>{standing(p)}</span>{price(p.premiumCents)}</div>
              ))}
            </Section>
          )}
          {tld && (
            <Section title="All policies" aside={active.length > 0 && <b className="text-good">{formatCents(total)}/mo</b>}>
              {active.length ? <Heads columns={listed} names={['Policy', 'Carrier', 'Face', 'Sold', 'Monthly']} /> : <p className="text-ink-3">No sold policies in TLD.</p>}
              {active.map((p, i) => <Policy key={i} p={p} names={names} />)}
              {quoted.length > 0 && (
                <button className="mt-1 cursor-pointer font-semibold text-[#0f56a8]" aria-expanded={showQuoted} onClick={() => setShowQuoted(!showQuoted)}>
                  {showQuoted ? 'Hide quoted' : `Show ${quoted.length} quoted`}
                </button>
              )}
              {showQuoted && <div className="opacity-65">{quoted.map((p, i) => <Policy key={i} p={p} names={names} />)}</div>}
            </Section>
          )}
        </div>
        <Section title="Notes"><Notes phone={phone} notes={notes} loading={tldResult.isPending} /></Section>
      </div>
    </div>
  );
}
