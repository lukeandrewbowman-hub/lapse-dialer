import { keepPreviousData, useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useDeferredValue, useState, type FormEvent } from 'react';
import { formatPhone, hasRole, normalizePhone, type DncPage } from '@npd/shared';
import { Icon } from '../components/Icon';
import { useTitle } from '../layout/AppLayout';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { shortDay } from '../lib/format';
import { meQuery } from '../lib/session';

const columns = 'grid grid-cols-[130px_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.8fr)_96px_80px] items-center gap-3 px-4';

export function DoNotCallPage() {
  useTitle('Do Not Call');
  const admin = hasRole(useSuspenseQuery(meQuery).data!.role, 'admin');
  const client = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState('');
  const q = useDeferredValue(search.trim());
  const list = useQuery({ queryKey: ['dnc', q], queryFn: () => api<DncPage>(`/dnc?q=${encodeURIComponent(q)}`), placeholderData: keepPreviousData });
  const refresh = () => {
    for (const key of ['dnc', 'entries', 'client', 'callbacks']) void client.invalidateQueries({ queryKey: [key] });
  };
  const onError = (e: Error) => toast(e.message);
  const add = useMutation({
    mutationFn: (body: { phones: string[]; reason: string }) => api<{ added: number; already: number }>('/dnc', { method: 'POST', body }),
    onSuccess: (r) => {
      toast(`${r.added} added${r.already ? `, ${r.already} already on the list` : ''}`);
      refresh();
    },
    onError,
  });
  const remove = useMutation({ mutationFn: (phone: string) => api(`/dnc/${phone}`, { method: 'DELETE' }), onSuccess: refresh, onError });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const { numbers, reason } = Object.fromEntries(new FormData(form)) as Record<string, string>;
    const parts = numbers!.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
    const bad = parts.find((s) => !normalizePhone(s));
    if (bad) return toast(`"${bad.slice(0, 30)}" is not a 10-digit number`);
    if (parts.length) add.mutate({ phones: parts, reason: reason! }, { onSuccess: () => form.reset() });
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      <form onSubmit={submit} className="card grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto] items-start gap-3 p-4">
        <textarea className="field h-9 resize-none py-2 focus:h-28" name="numbers" placeholder="Phone number, or paste many (one per line)" aria-label="Phone numbers" required />
        <input className="field" name="reason" placeholder="Reason (optional)" aria-label="Reason" maxLength={200} />
        <button className="btn-bad" disabled={add.isPending}>Add to list</button>
      </form>
      <div className="card flex min-h-0 flex-col overflow-hidden">
        <div className="flex items-center gap-3 border-b border-line px-4 py-2.5">
          <input className="field max-w-[320px]" placeholder="Search name or number" aria-label="Search the list" value={search} onChange={(e) => setSearch(e.target.value)} />
          <span className="text-ink-2">{list.data ? `${list.data.total.toLocaleString()} number${list.data.total === 1 ? '' : 's'} nobody can call` : ''}</span>
          {list.data?.rows.length === 200 && <span className="ml-auto text-ink-3">Showing the newest 200. Search to find others.</span>}
        </div>
        <div className={`${columns} table-head shrink-0`}><span>Number</span><span>Client</span><span>Reason</span><span>Added by</span><span>Date</span><span /></div>
        <div className="min-h-0 overflow-auto">
          {list.error && <p className="p-4 text-bad">{list.error.message}</p>}
          {list.data && !list.data.rows.length && <p className="p-4 text-ink-3">{q ? 'No numbers match.' : 'The list is empty.'}</p>}
          {list.data?.rows.map((r) => (
            <div key={r.phone} data-testid="dnc-row" className={`${columns} h-11 border-b border-line bg-soft-red last:border-0`}>
              <b className="font-mono font-bold text-bad">{formatPhone(r.phone)}</b><b className="flex min-w-0 items-center gap-2 font-bold text-bad"><Icon name="block" className="size-4" /><span className="truncate">{r.name ?? 'Do not call'}</span></b>
              <span className="truncate text-ink-2" title={r.reason ?? undefined}>{r.reason}</span><span className="truncate text-ink-2">{r.by}</span><span className="text-ink-2">{shortDay(r.at)}</span>
              {admin ? <button className="btn h-8 px-2.5" onClick={() => confirm(`Take ${formatPhone(r.phone)} off the Do Not Call list? Agents will be able to call it again.`) && remove.mutate(r.phone)}>Remove</button> : <span />}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
