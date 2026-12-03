import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { MIN_PASSWORD } from '@npd/shared';
import { api } from '../lib/api';
import { AuthCard } from './login';

export function Reset() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [error, setError] = useState(token ? '' : 'This link is incomplete. Ask your admin for a new one.');
  const [done, setDone] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (form.get('password') !== form.get('again')) return setError('The passwords do not match.');
    setError('');
    try {
      await api('/auth/reset-password', { method: 'POST', body: { token, newPassword: form.get('password') } });
      setDone(true);
    } catch (e) {
      setError(/token/i.test((e as Error).message) ? 'This link has been used or has expired. Ask your admin for a new one.' : (e as Error).message);
    }
  }
  return (
    <AuthCard title="Set your password">
      {done ? (
        <div className="flex flex-col gap-3">
          <p>Your password is saved.</p>
          <Link to="/login" className="btn-primary">Sign in</Link>
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-3">
          <input className="field" name="password" type="password" placeholder={`New password (${MIN_PASSWORD}+ characters)`} aria-label="New password" autoComplete="new-password" minLength={MIN_PASSWORD} required />
          <input className="field" name="again" type="password" placeholder="Type it again" aria-label="Type it again" autoComplete="new-password" required />
          {error && <p role="alert" className="text-bad">{error}</p>}
          <button className="btn-primary" disabled={!token}>Save password</button>
        </form>
      )}
    </AuthCard>
  );
}
