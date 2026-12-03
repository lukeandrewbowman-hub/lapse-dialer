import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Mark } from '../components/Icon';
import { api } from '../lib/api';

export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-h-screen place-items-center bg-linear-to-b from-[#0e3a73] to-navy-2 p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-3 text-[18px] font-semibold tracking-[-0.01em] text-white"><Mark className="size-10" />North Point</div>
        <div className="rounded-2xl bg-white p-7 shadow-pop">
          <h1 className="mb-5 text-[20px] font-semibold tracking-[-0.015em]">{title}</h1>
          {children}
        </div>
      </div>
    </div>
  );
}

export function Login() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await api('/auth/sign-in/email', { method: 'POST', body: { email: form.get('email'), password: form.get('password') } });
      client.clear();
      await navigate({ to: '/' });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <AuthCard title="North Point Dialer">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <input className="field" name="email" type="email" placeholder="Email" aria-label="Email" autoComplete="username" required />
        <input className="field" name="password" type="password" placeholder="Password" aria-label="Password" autoComplete="current-password" required />
        {error && <p role="alert" className="text-bad">{error}</p>}
        <button className="btn-primary" disabled={busy}>Sign in</button>
        <p className="text-ink-3">Forgot your password? Ask your admin for a new link.</p>
      </form>
    </AuthCard>
  );
}
