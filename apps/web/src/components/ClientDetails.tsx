import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { formatCents, formatPhone, productLabel, type Note, type TldPolicy } from '@npd/shared';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { daysUntil, shortDate, timeOrDate } from '../lib/format';
import { clientQuery, productNamesQuery, tldQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

const Box = ({ title, aside, children, className = '' }: { title: string; aside?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={`card min-w-0 bg-pane px-4 py-3.5 ${className}`}>
    <div className="mb-2.5 flex items-baseline justify-between gap-3 border-b border-line pb-2.5"><h3 className="text-[13px] font-semibold">{title}</h3>{aside}</div>
    {children}
  </section>
);
const Row = ({ k, children }: { k: string; children: ReactNode }) => (
  <div className="flex justify-between gap-3 border-b border-[#e9eef5] py-1.5 last:border-0"><span className="shrink-0 text-ink-2">{k}</span><b className="min-w-0 text-right font-medium break-words">{children}</b></div>
);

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
  if (!admin || !code) return <b className="truncate" title={code}>{label}</b>;
  return <button className="cursor-pointer truncate text-left font-bold hover:underline" title={`${code}: click to rename`} onClick={() => setEditing(true)}>{label}</button>;
}

function Policy({ p, names }: { p: TldPolicy; names: Record<string, string> }) {
  const fact = (label: string, value: string) => <div><small className="block text-[11px] text-ink-3">{label}</small><b className="font-mono font-medium">{value}</b></div>;
  return (
    <div className="min-w-0 rounded-[10px] bg-white px-3.5 py-3 shadow-[0_0_0_1px_var(--color-line)]" data-testid="tld-policy">
      <div className="mb-2 flex items-baseline justify-between gap-2"><ProductName code={p.code} names={names} /><span className="truncate text-ink-2 capitalize">{p.carrier.toLowerCase()}</span></div>
      <div className="grid grid-cols-3 gap-2">
        {fact('Premium', p.premiumCents ? `${formatCents(p.premiumCents)}/mo` : '—')}
        {fact('Face amount', p.faceCents ? formatCents(p.faceCents).replace('.00', '') : '—')}
        {fact('Sold', shortDate(p.sold))}
      </div>
      {p.extra.length > 0 && <div className="mt-2 flex flex-wrap gap-x-3 text-[12px] text-ink-2">{p.extra.map(([k, v]) => <span key={k}>{k}: <b className="font-medium text-ink">{/^\d{4}-\d\d-\d\d$/.test(v) ? shortDate(v) : v}</b></span>)}</div>}
    </div>
  );
}

export function ClientDetails({ phone }: { phone: string }) {
  const file = useQuery(clientQuery(phone)).data;
  const tldResult = useQuery(tldQuery(phone));
  const names = useQuery(productNamesQuery).data ?? {};
  if (!file) return <p className="p-2 text-ink-3">Loading…</p>;
  const c = file.client;
  const tld = tldResult.data?.state === 'found' ? tldResult.data : null;
  const t = tld?.client;
  // TLD is the system of record, so its details win.
  const place = t?.city || t?.state ? [t.city, t.state, t.zip] : [c?.city, c?.state, c?.zip];
  const email = t?.email || c?.email;
  const address = t?.address || c?.address;
  const payment = file.policies.find((p) => p.lastPayment || p.paymentStatus);
  const last = file.calls[0];
  const notes = [...file.notes, ...(tld?.notes ?? [])].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const total = tld?.policies.reduce((sum, p) => sum + (p.premiumCents ?? 0), 0) ?? 0;
  return (
    // Two columns with Notes full width when the column is narrow; three side by side when there is room.
    <div className="@container min-h-0 overflow-auto pb-1">
      <div className="grid grid-cols-2 content-start gap-3.5 @3xl:grid-cols-3">
        <Box title="At risk">
          {!file.policies.length && <p className="text-ink-3">No lapsing policies on file.</p>}
          {file.policies.map((p) => (
            <Row key={p.id} k={productLabel(p.code, names, p.kind)}>
              {p.lapseDate ? `${daysUntil(p.lapseDate) < 0 ? 'Lapsed' : 'Lapses'} ${shortDate(p.lapseDate)}` : ''}
              {p.premiumCents != null && <span className="ml-2 inline-block font-mono text-ink-2">{formatCents(p.premiumCents)}</span>}
            </Row>
          ))}
          {payment && <Row k="Last payment">{[payment.paymentStatus, payment.lastPayment && shortDate(payment.lastPayment)].filter(Boolean).join(' · ')}</Row>}
        </Box>
        <Box title="Client">
          {t?.name && t.name !== c?.name && <Row k="Name in TLD">{t.name}</Row>}
          <Row k="Phone"><span className="font-mono whitespace-nowrap">{formatPhone(file.phone)}</span></Row>
          {email && <Row k="Email">{email}</Row>}
          {address && <Row k="Address">{address}</Row>}
          {place.some(Boolean) && <Row k={place[0] ? 'City' : 'State'}>{place.filter(Boolean).join(', ')}</Row>}
          {t?.county && <Row k="County">{t.county}</Row>}
          {t?.dob && <Row k="Born">{shortDate(t.dob)}</Row>}
          {last && <Row k="Last call">{[timeOrDate(last.at), last.outcome ?? (last.talkSeconds ? null : 'Not connected'), last.by].filter(Boolean).join(' · ')}</Row>}
          {file.dnc && <Row k="Do not call"><span className="text-bad">Yes</span></Row>}
          {tldResult.isPending && <p className="pt-1.5 text-ink-3">Looking up TLD…</p>}
          {tldResult.data?.state === 'missing' && <p className="pt-1.5 text-ink-3">This number isn't in TLD.</p>}
          {tldResult.error && <p className="pt-1.5 text-ink-3">{tldResult.error.message}</p>}
        </Box>
        <Box title="Notes" className="col-span-2 @3xl:col-span-1"><Notes phone={phone} notes={notes} loading={tldResult.isPending} /></Box>
        {tld && (
          <Box title="Policies in TLD" className="col-span-full"
            aside={tld.policies.length > 0 && <span className="text-ink-2">Total benefit package <b className="font-mono text-ink">{formatCents(total)}/mo</b></span>}>
            {!tld.policies.length && <p className="text-ink-3">No sold policies in TLD.</p>}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(250px,1fr))] gap-3">{tld.policies.map((p, i) => <Policy key={i} p={p} names={names} />)}</div>
          </Box>
        )}
      </div>
    </div>
  );
}
