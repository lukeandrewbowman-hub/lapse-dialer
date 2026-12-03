import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../lib/api';

export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-h-screen place-items-center bg-canvas p-4">
      <div className="card w-full max-w-sm bg-white p-6">
        <h1 className="mb-4 text-[17px] font-semibold">{title}</h1>
        {children}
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
