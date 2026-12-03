import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { hasRole, type User } from '@npd/shared';
import { api } from '../lib/api';

const nav = 'flex h-[38px] items-center rounded-lg px-3 text-[13.5px] font-medium text-white/90 hover:bg-white/10';

export function Shell({ me, title, children }: { me: User; title: string; children: ReactNode }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  async function signOut() {
    await api('/auth/sign-out', { method: 'POST', body: {} });
    client.clear();
    await navigate({ to: '/login' });
  }
  return (
    <div className="grid h-screen grid-cols-[232px_minmax(0,1fr)]">
      <aside className="flex min-h-0 flex-col bg-linear-to-b from-navy to-navy-2 px-3.5 pt-5 pb-3.5 text-white">
        <div className="px-2 pb-5 text-[15px] font-semibold">North Point Dialer</div>
        <nav className="flex flex-col gap-1">
          <Link to="/" className={nav} activeProps={{ className: 'bg-white/15' }}>Home</Link>
          {hasRole(me.role, 'admin') && <Link to="/settings" className={nav} activeProps={{ className: 'bg-white/15' }}>Users</Link>}
        </nav>
        <div className="mt-auto flex items-center gap-2 border-t border-white/10 px-2 pt-3">
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold">{me.name}</div>
            <div className="text-[11.5px] text-white/65 capitalize">{me.role}</div>
          </div>
          <button className="cursor-pointer rounded-md px-2 py-1 text-white/80 hover:bg-white/10" onClick={signOut}>Sign out</button>
        </div>
      </aside>
      <main className="my-2.5 grid min-h-0 grid-rows-[56px_minmax(0,1fr)] rounded-l-[20px] bg-canvas">
        <header className="flex items-center px-6 text-[15px] font-semibold">{title}</header>
        <div className="min-h-0 overflow-auto px-5 pb-5">{children}</div>
      </main>
    </div>
  );
}
