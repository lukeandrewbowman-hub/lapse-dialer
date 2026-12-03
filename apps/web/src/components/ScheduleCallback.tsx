import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { formatPhone, normalizePhone, type FoundClient } from '@npd/shared';
import { usePhone } from '../layout/PhoneProvider';
import { useToast } from '../layout/toast';
import { askForAlerts } from '../lib/alerts';
import { api } from '../lib/api';
import { CallbackTime, useCallbackTime } from './CallbackTime';
import { Icon } from './Icon';

interface Who {
  entryId?: string;
  name: string;
  phone: string;
  timezone?: string | null;
}

function Form({ client, onSaved, close }: { client?: Who; onSaved?: () => void; close: () => void }) {
  const toast = useToast();
  const { refresh } = usePhone();
  const [name, setName] = useState(client?.name ?? '');
  const [phone, setPhone] = useState(client?.phone ?? '');
  const time = useCallbackTime(normalizePhone(phone) ?? undefined);
  const [notes, setNotes] = useState('');
  const q = name.trim();
  const known = useQuery({
    queryKey: ['lookup', q],
    queryFn: () => api<FoundClient[]>(`/clients?q=${encodeURIComponent(q)}`),
    enabled: !client && !phone && q.length >= 2,
  }).data;
  const save = useMutation({
    mutationFn: (callbackAt: string) => api('/callbacks', { method: 'POST', body: { entryId: client?.entryId, name: q, phone, callbackAt, notes } }),
    onSuccess: () => {
      refresh();
      onSaved?.();
      toast('Callback scheduled');
      close();
    },
    onError: (e) => toast(e.message),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!normalizePhone(phone)) return toast('Enter a 10-digit number');
    if (!time.at || time.at.getTime() < Date.now() - 60_000) return toast('Pick a time in the future');
    askForAlerts();
    save.mutate(time.at.toISOString());
  }
  return (
    <div className="fixed inset-0 z-30 grid place-items-center bg-navy-2/45 backdrop-blur-[3px]">
      <form role="dialog" aria-label="Schedule callback" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && !(e.target instanceof HTMLOptionElement) && close()}
        className="flex w-[600px] max-w-[95vw] flex-col gap-3 rounded-2xl bg-white p-5 shadow-pop">
        <div className="text-[16px] font-semibold">Schedule callback</div>
        {client ? <div className="text-ink-2">{[client.name, formatPhone(client.phone)].filter(Boolean).join(' · ')}</div> : (
          <div className="grid grid-cols-2 gap-2">
            <input className="field" placeholder="Name" aria-label="Name" required autoFocus autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
            <input className="field" placeholder="Phone" aria-label="Phone number" inputMode="tel" required autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} />
            {!phone && q.length >= 2 && known?.slice(0, 5).map((c) => (
              <button type="button" key={c.phone} className="col-span-2 flex cursor-pointer gap-3 rounded-md px-3 py-1.5 text-left hover:bg-canvas" onClick={() => { setName(c.name); setPhone(formatPhone(c.phone)); }}>
                <b className="font-medium">{c.name}</b><span className="text-ink-2">{formatPhone(c.phone)}</span><span className="text-ink-3">{c.state}</span>
              </button>
            ))}
          </div>
        )}
        <CallbackTime time={time} zone={client?.timezone} />
        <textarea className="field h-20 resize-none py-2" placeholder="What to call about (optional)" aria-label="Notes" autoFocus={!!client} value={notes} onChange={(e) => setNotes(e.target.value)} />
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={close}>Cancel</button>
          <button className="btn-primary" disabled={save.isPending}>Schedule</button>
        </div>
      </form>
    </div>
  );
}

/** A button that schedules a callback for this client, or for anyone when none is given. */
export function ScheduleCallback({ client, onSaved, className = 'btn' }: { client?: Who; onSaved?: () => void; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={className} onClick={() => setOpen(true)}><Icon name="calendar" />Schedule callback</button>
      {open && <Form client={client} onSaved={onSaved} close={() => setOpen(false)} />}
    </>
  );
}
