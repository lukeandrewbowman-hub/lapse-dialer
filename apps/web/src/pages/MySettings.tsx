import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { dialSoundFor, dialVolume, Hum, setDialSoundFor, setDialVolume, type DialSoundFor } from '../phone/hum';
import { formatPhone, MIN_PASSWORD, type User } from '@npd/shared';
import { Title } from '../components/Title';
import { usePhone } from '../layout/PhoneProvider';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { directoryQuery, rulesQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

const Row = ({ label, hint, children }: { label: string; hint: string; children: ReactNode }) => (
  <label className="grid grid-cols-[minmax(0,1fr)_230px] items-center gap-4 border-t border-line py-3.5">
    <span><b className="font-semibold">{label}</b><br /><span className="text-[12.5px] text-ink-2">{hint}</span></span>{children}
  </label>
);

/** The volume of the sound while a call rings, with a few seconds of it to hear. */
function DialSound() {
  const [volume, setVolume] = useState(dialVolume);
  const hum = useMemo(() => new Hum(), []);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => {
    clearTimeout(timer.current);
    hum.close();
  }, [hum]);
  function hear(v: number) {
    setVolume(v);
    setDialVolume(v);
    hum.stop();
    clearTimeout(timer.current);
    if (!v) return;
    hum.start(v, 0.3);
    timer.current = setTimeout(() => hum.stop(), 3000);
  }
  return (
    <span className="flex items-center gap-3">
      <input type="range" min={5} max={100} step={5} className="flex-1 cursor-pointer accent-[var(--color-accent)]" aria-label="Dialing sound volume"
        value={volume} onChange={(e) => hear(Number(e.target.value))} />
      <span className="w-9 text-right font-mono text-[12.5px] text-ink-2">{volume}%</span>
    </span>
  );
}

/** What each person chooses for themselves. Nobody else is affected. */
export function MySettings() {
  const me = useSuspenseQuery(meQuery).data!;
  const rules = useQuery(rulesQuery).data;
  const numbers = useQuery(directoryQuery).data?.numbers ?? [];
  const { callerId, setCallerId } = usePhone();
  const client = useQueryClient();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (body: Partial<Pick<User, 'maxTries' | 'outcomeAutoSaveSeconds' | 'voicemail'>>) => api<User>('/me', { method: 'PATCH', body }),
    onSuccess: (user) => {
      client.setQueryData(meQuery.queryKey, user);
      void client.invalidateQueries({ queryKey: ['campaigns'] });
      toast('Saved');
    },
    onError: (e) => toast(e.message),
  });
  const password = useMutation({
    mutationFn: (body: object) => api('/auth/change-password', { method: 'POST', body }),
    onSuccess: () => toast('Password changed'),
    onError: (e) => toast(e.message),
  });
  function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const f = new FormData(form);
    if (f.get('next') !== f.get('again')) return toast('The new passwords do not match');
    password.mutate({ currentPassword: f.get('current'), newPassword: f.get('next'), revokeOtherSessions: true }, { onSuccess: () => form.reset() });
  }
  const own = (value: string) => (value ? Number(value) : null);
  const [soundFor, setSoundFor] = useState(dialSoundFor);
  return (
    <div className="grid grid-cols-[3fr_2fr] items-start gap-4">
      <section className="card px-5 pt-4 pb-1">
        <div className="mb-3"><Title icon="phone" text="Dialing" /></div>
        <Row label="Tries per client" hint="How many times the dialer calls each client for you before moving on.">
          <select className="field" aria-label="My tries per client" value={me.maxTries ?? ''} onChange={(e) => save.mutate({ maxTries: own(e.target.value) })}>
            <option value="">Same as the campaign</option>
            {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </Row>
        <Row label="Outcome timer" hint="When nobody answers, how long before the outcome saves itself.">
          <select className="field" aria-label="My outcome timer" value={me.outcomeAutoSaveSeconds ?? ''} onChange={(e) => save.mutate({ outcomeAutoSaveSeconds: own(e.target.value) })}>
            <option value="">Same as the team{rules ? ` (${rules.outcomeAutoSaveSeconds} seconds)` : ''}</option>
            {[10, 15, 20, 30, 45, 60, 120].map((n) => <option key={n} value={n}>{n} seconds</option>)}
          </select>
        </Row>
        <Row label="Voicemail" hint="When the dialer hears a voicemail greeting. Call screeners are never hung up on.">
          <select className="field" aria-label="My voicemail choice" value={me.voicemail} onChange={(e) => save.mutate({ voicemail: e.target.value as User['voicemail'] })}>
            <option value="last">Leave one on the last try</option>
            <option value="never">Never leave voicemails</option>
          </select>
        </Row>
        <Row label="Dialing sound" hint="A soft sound while your call rings. It stops the moment someone or a voicemail picks up. Remembered on this computer.">
          <select className="field" aria-label="When to play the dialing sound" value={soundFor} onChange={(e) => {
            const v = e.target.value as DialSoundFor;
            setSoundFor(v);
            setDialSoundFor(v);
          }}>
            <option value="both">Dialer and single calls</option>
            <option value="dialer">Dialer only</option>
            <option value="single">Single calls only</option>
            <option value="off">Off</option>
          </select>
        </Row>
        {soundFor !== 'off' && (
          <Row label="Dialing sound volume" hint="Move it to hear a few seconds.">
            <DialSound />
          </Row>
        )}
        {numbers.length > 0 && (
          <Row label="Call from" hint="The number clients see. Remembered on this computer.">
            <select className="field" aria-label="My caller ID" value={numbers.some((n) => n.id === callerId) ? callerId : ''} onChange={(e) => setCallerId(e.target.value)}>
              <option value="">CTM default</option>
              {numbers.map((n) => <option key={n.id} value={n.id}>{[n.name, formatPhone(n.number)].filter(Boolean).join(' · ')}</option>)}
            </select>
          </Row>
        )}
      </section>
      <form onSubmit={changePassword} className="card flex flex-col gap-3 px-5 py-4">
        <Title text="Change password" />
        <input className="field" name="current" type="password" placeholder="Current password" aria-label="Current password" autoComplete="current-password" required />
        <input className="field" name="next" type="password" placeholder={`New password (${MIN_PASSWORD}+ characters)`} aria-label="New password" autoComplete="new-password" minLength={MIN_PASSWORD} required />
        <input className="field" name="again" type="password" placeholder="New password again" aria-label="New password again" autoComplete="new-password" required />
        <button className="btn-primary" disabled={password.isPending}>Change password</button>
      </form>
    </div>
  );
}
