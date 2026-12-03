import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ROLES, type CreateUser, type UpdateUser, type User } from '@npd/shared';
import { useTitle } from '../layout/AppLayout';
import { api } from '../lib/api';
import { meQuery } from '../lib/session';

const columns = 'grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_120px_130px_90px_220px] items-center gap-3 px-4';

export function Settings() {
  useTitle('Users');
  const me = useSuspenseQuery(meQuery).data!;
  const client = useQueryClient();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);
  const [error, setError] = useState('');
  const shared = {
    onMutate: () => setError(''),
    onError: (e: Error) => setError(e.message),
    onSettled: () => client.invalidateQueries({ queryKey: ['users'] }),
  };
  const invite = useMutation({
    ...shared,
    mutationFn: async (user: User) => ({ name: user.name, ...(await api<{ url: string }>(`/users/${user.id}/invite`, { method: 'POST', body: {} })) }),
    onSuccess: setLink,
  });
  const add = useMutation({
    ...shared,
    mutationFn: (body: CreateUser) => api<User>('/users', { method: 'POST', body }),
    onSuccess: (user) => invite.mutate(user),
  });
  const update = useMutation({
    ...shared,
    mutationFn: ({ id, ...body }: UpdateUser & { id: string }) => api<User>(`/users/${id}`, { method: 'PATCH', body }),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    add.mutate(Object.fromEntries(new FormData(form)) as CreateUser, { onSuccess: () => form.reset() });
  }

  return (
    <div className="h-full overflow-auto pb-2">
      <form onSubmit={submit} className="card mb-4 grid grid-cols-[1fr_1.3fr_140px_auto] gap-3 bg-white p-4">
        <input className="field" name="name" placeholder="Full name" aria-label="Full name" required />
        <input className="field" name="email" type="email" placeholder="Email" aria-label="Email" required />
        <select className="field capitalize" name="role" aria-label="Role" defaultValue="agent">
          {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <button className="btn-primary" disabled={add.isPending}>Invite</button>
      </form>
      {error && <p role="alert" className="mb-3 text-bad">{error}</p>}
      {link && (
        <div className="card mb-4 flex items-center gap-3 bg-white p-4">
          <span className="whitespace-nowrap">Send {link.name} this one-time link:</span>
          <input className="field font-mono text-xs" aria-label="Password link" readOnly value={link.url} onFocus={(e) => e.target.select()} />
          <button className="btn" onClick={() => navigator.clipboard.writeText(link.url)}>Copy</button>
          <button className="btn" onClick={() => setLink(null)}>Done</button>
        </div>
      )}
      <div className="card overflow-hidden bg-white">
        <div className={`${columns} h-9 border-b border-line text-[11.5px] text-ink-3`}>
          <span>Name</span><span>Email</span><span>Role</span><span>CTM user ID</span><span>Status</span><span />
        </div>
        {users.isPending && <p className="p-4 text-ink-3">Loading…</p>}
        {users.error && <p className="p-4 text-bad">{users.error.message}</p>}
        {users.data?.map((u) => (
          <div key={u.id} data-testid="user-row" className={`${columns} h-14 border-b border-line last:border-0`}>
            <b className="truncate font-semibold">{u.name}</b>
            <span className="truncate text-ink-2">{u.email}</span>
            <select className="field capitalize" aria-label={`Role for ${u.name}`} value={u.role} disabled={u.id === me.id}
              onChange={(e) => update.mutate({ id: u.id, role: e.target.value as User['role'] })}>
              {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <input className="field font-mono" aria-label={`CTM user ID for ${u.name}`} key={u.ctmUserId} defaultValue={u.ctmUserId ?? ''}
              onBlur={(e) => {
                const value = e.target.value.trim() || null;
                if (value !== u.ctmUserId) update.mutate({ id: u.id, ctmUserId: value });
              }} />
            <span className={u.active ? (u.hasPassword ? 'text-good' : 'text-ink-2') : 'text-bad'}>
              {u.active ? (u.hasPassword ? 'Active' : 'Invited') : 'Off'}
            </span>
            <div className="flex justify-end gap-2">
              <button className="btn" disabled={!u.active} onClick={() => invite.mutate(u)}>{u.hasPassword ? 'Reset link' : 'Invite link'}</button>
              <button className="btn w-[88px]" disabled={u.id === me.id} onClick={() => update.mutate({ id: u.id, active: !u.active })}>
                {u.active ? 'Turn off' : 'Turn on'}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
