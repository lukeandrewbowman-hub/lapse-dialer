import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { formatCents, productLabel, splitQuotes, type ClientFile, type Note, type TldPolicy } from '@npd/shared';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { daysUntil, shortDate, timeOrDate } from '../lib/format';
import { clientQuery, productNamesQuery, tldQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

const Box = ({ title, aside, children, className = '' }: { title: string; aside?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={`card min-w-0 bg-white px-5 py-4 ${className}`}>
    <div className="mb-2 flex items-baseline justify-between gap-3"><h3 className="text-[14px] font-semibold">{title}</h3>{aside}</div>
    {children}
  </section>
);
const Row = ({ k, children }: { k: string; children: ReactNode }) => (
  <div className="py-1.5"><small className="block text-[11.5px] text-ink-3">{k}</small><span className="break-words">{children}</span></div>
);
/** One policy: its name and monthly price, with the details small underneath. */
const PolicyLine = ({ name, cents, about }: { name: ReactNode; cents: number | null; about: ReactNode }) => (
  <div className="border-t border-line py-2">
    <div className="flex items-baseline justify-between gap-3">{name}{!!cents && <b className="font-semibold whitespace-nowrap">{formatCents(cents)}/mo</b>}</div>
    <div className="text-[12px] text-ink-2">{about}</div>
  </div>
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

/** The carrier gives a lapse date only once a policy has lapsed or is set to. Until then we know what it is paid to. */
const standing = (p: ClientFile['policies'][number]) =>
  p.paymentStatus ? p.paymentStatus : p.paidTo ? `Paid to ${shortDate(p.paidTo)}` : p.lapseDate ? `${daysUntil(p.lapseDate) < 0 ? 'Lapsed' : 'Lapses'} ${shortDate(p.lapseDate)}` : '';

function Policy({ p, names }: { p: TldPolicy; names: Record<string, string> }) {
  const extra = p.extra.filter(([k, v]) => !/^mode$/i.test(k) || !/month/i.test(v)).map(([k, v]) => `${k} ${/^\d{4}-\d\d-\d\d$/.test(v) ? shortDate(v) : v}`);
  const about = [p.faceCents && `${formatCents(p.faceCents).replace('.00', '')} face`, p.sold && `sold ${shortDate(p.sold)}`, ...extra].filter(Boolean).join(' · ');
  return (
    <div data-testid="tld-policy">
      <PolicyLine name={<ProductName code={p.code} names={names} />} cents={p.premiumCents} about={<><span className="capitalize">{p.carrier.toLowerCase()}</span>{p.carrier && about && ' · '}{about}</>} />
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
  const place = t?.city || t?.state ? [t.city, t.state, t.zip] : [c?.city, c?.state, c?.zip];
  const email = t?.email || c?.email;
  const address = t?.address || c?.address;
  const payment = file.policies.find((p) => p.lastPayment);
  const last = file.calls[0];
  const notes = [...file.notes, ...(tld?.notes ?? [])].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const { active, quoted } = splitQuotes(tld?.policies ?? [], file.policies, names);
  const total = active.reduce((sum, p) => sum + (p.premiumCents ?? 0), 0);
  return (
    // What they have, what was said, who they are. Notes go underneath when the column is narrow.
    <div className="@container min-h-0 overflow-auto pb-1">
      <div className="grid grid-cols-2 items-start gap-3.5 @3xl:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-3.5">
          {file.policies.length > 0 && (
            <Box title="Needs saving">
              {file.policies.map((p) => <PolicyLine key={p.id} name={<b className="truncate">{productLabel(p.code, names, p.kind)}</b>} cents={p.premiumCents} about={standing(p)} />)}
              {payment?.lastPayment && <p className="border-t border-line pt-2 text-[12px] text-ink-2">Last payment {shortDate(payment.lastPayment)}</p>}
            </Box>
          )}
          {tld && (
            <Box title="All policies (TLD)" aside={active.length > 0 && <b className="text-good">{formatCents(total)}/mo</b>}>
              {!active.length && <p className="text-ink-3">No sold policies in TLD.</p>}
              {active.map((p, i) => <Policy key={i} p={p} names={names} />)}
              {quoted.length > 0 && (
                <button className="mt-1 cursor-pointer font-semibold text-[#0f56a8]" aria-expanded={showQuoted} onClick={() => setShowQuoted(!showQuoted)}>
                  {showQuoted ? 'Hide quoted' : `Show ${quoted.length} quoted`}
                </button>
              )}
              {showQuoted && <div className="opacity-65">{quoted.map((p, i) => <Policy key={i} p={p} names={names} />)}</div>}
            </Box>
          )}
        </div>
        <Box title="Notes" className="order-last col-span-2 @3xl:order-none @3xl:col-span-1"><Notes phone={phone} notes={notes} loading={tldResult.isPending} /></Box>
        <Box title="Client">
          {file.dnc && <p className="py-1 font-semibold text-bad">Do not call</p>}
          {t?.name && t.name !== c?.name && <Row k="Name in TLD">{t.name}</Row>}
          {(address || place.some(Boolean)) && <Row k="Address">{address && <>{address}<br /></>}{place.filter(Boolean).join(', ')}{t?.county && <><br />{t.county.replace(/ county$/i, '')} County</>}</Row>}
          {t?.dob && <Row k="Born">{shortDate(t.dob)}</Row>}
          {email && <Row k="Email">{email}</Row>}
          {last && <Row k="Last call">{[timeOrDate(last.at), last.outcome ?? (last.talkSeconds ? null : 'Not connected'), last.by].filter(Boolean).join(' · ')}</Row>}
          {tldResult.isPending && <p className="pt-1.5 text-ink-3">Looking up TLD…</p>}
          {tldResult.data?.state === 'missing' && <p className="pt-1.5 text-ink-3">This number isn't in TLD.</p>}
          {tldResult.error && <p className="pt-1.5 text-ink-3">{tldResult.error.message}</p>}
        </Box>
      </div>
    </div>
  );
}
