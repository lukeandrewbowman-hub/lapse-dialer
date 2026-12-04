import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useDeferredValue, useState, type FormEvent } from 'react';
import { formatPhone, normalizePhone, type FoundClient } from '@npd/shared';
import { api } from '../lib/api';

/** Look up any client by name or number, to open their page unless `onPick` says otherwise. A full number opens even if we have no file on it, since TLD may. */
export function Lookup({ onPick, className = '' }: { onPick?: (client: { phone: string; name: string }) => void; className?: string }) {
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const q = useDeferredValue(text.trim());
  const found = useQuery({
    queryKey: ['lookup', q],
    queryFn: () => api<FoundClient[]>(`/clients?q=${encodeURIComponent(q)}`),
    enabled: q.length >= 2,
    placeholderData: keepPreviousData,
  }).data;
  const number = normalizePhone(text);
  const open = (phone: string) => {
    if (onPick) onPick({ phone, name: found?.find((c) => c.phone === phone)?.name ?? '' });
    else void navigate({ to: '/clients/$phone', params: { phone } });
  };
  function submit(event: FormEvent) {
    event.preventDefault();
    const phone = number ?? found?.[0]?.phone;
    if (phone) open(phone);
  }
  return (
    <form onSubmit={submit} className={`relative ${className}`}>
      <input className="field h-10 bg-card" placeholder="Look up a client by name or phone number" aria-label="Look up a client" autoFocus={!!onPick} autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
      {q.length >= 2 && found && (
        <div className="absolute inset-x-0 top-11 z-20 rounded-[10px] bg-card p-1 shadow-pop">
          {found.map((c) => (
            <button type="button" key={c.phone} className="flex w-full cursor-pointer gap-3 rounded-md px-3 py-2 text-left hover:bg-canvas" onClick={() => open(c.phone)}>
              <b className="font-medium">{c.name}</b><span className="font-mono text-ink-2">{formatPhone(c.phone)}</span><span className="text-ink-3">{c.state}</span>
            </button>
          ))}
          {!found.length && (number
            ? <button type="button" className="w-full cursor-pointer rounded-md px-3 py-2 text-left hover:bg-canvas" onClick={() => open(number)}>Open {formatPhone(number)}</button>
            : <p className="px-3 py-2 text-ink-3">No clients match. To search TLD, enter the full phone number.</p>)}
        </div>
      )}
    </form>
  );
}
