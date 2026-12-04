import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CALLBACK_MINUTES, hourLabel, timeIn, withinCallingHours, type Callback } from '@npd/shared';
import { dayOf } from '../lib/format';
import { callbacksQuery, dashboardQuery, rulesQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

const TIMES = Array.from({ length: 26 }, (_, i) => 8 * 60 + i * 30).map((m) => ({
  value: m,
  label: new Date(2000, 0, 1, 0, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
}));
const roundUp = (d: Date) => Math.min(20 * 60 + 30, Math.max(8 * 60, Math.ceil((d.getHours() * 60 + d.getMinutes()) / 30) * 30));
const inAnHour = () => new Date(Date.now() + 3_600_000);

const timeOn = (day: string, minute: number) => {
  const at = new Date(`${day}T00:00`);
  at.setHours(Math.floor(minute / 60), minute % 60);
  return at;
};

/**
 * A callback's date and time, starting an hour from now. `at` is null while the date is incomplete.
 * `phone` is the client's: their own earlier callback is being replaced, so it doesn't take up a time.
 * When editing one, `from` is that callback: it keeps its time and its agent. It is for `owner`, or else yourself, until another agent is picked.
 */
export function useCallbackTime(phone?: string, from?: Callback, owner?: string | null) {
  const me = useSuspenseQuery(meQuery).data;
  const [picked, setAgent] = useState('');
  const agent = picked || (from?.userId ?? owner ?? me?.id ?? '');
  const mine = (useQuery(callbacksQuery).data ?? []).filter((c) => c.userId === agent && c.phone !== phone);
  /** The callback this agent already has around that time. */
  const taken = (at: Date) => mine.find((c) => Math.abs(new Date(c.at).getTime() - at.getTime()) < CALLBACK_MINUTES * 60_000);
  const takenRef = useRef(taken);
  takenRef.current = taken;
  const [day, setDay] = useState(() => dayOf(inAnHour()));
  const [minute, setMinute] = useState(() => roundUp(inAnHour()));
  const set = useCallback((d: Date, m = roundUp(d)) => {
    const free = TIMES.find((t) => t.value >= m && !takenRef.current(timeOn(dayOf(d), t.value)));
    setDay(dayOf(d));
    setMinute(free?.value ?? m);
  }, []);
  const reset = useCallback(() => set(inAnHour()), [set]);
  useEffect(() => {
    const old = from && new Date(from.at);
    if (!old || old < new Date()) return reset();
    setDay(dayOf(old));
    setMinute(roundUp(old));
  }, [from?.at, reset]);  const at = day ? timeOn(day, minute) : null;
  return { day, minute, at, agent, setAgent, taken, setDay, setMinute, set, reset };
}

export function CallbackTime({ time, zone }: { time: ReturnType<typeof useCallbackTime>; zone?: string | null }) {
  const hours = useQuery(rulesQuery).data?.callingHours;
  const agents = useQuery(dashboardQuery).data?.agents ?? [];
  const me = useSuspenseQuery(meQuery).data;
  const { at } = time;
  const resting = !!zone && !!at && !!hours && !withinCallingHours(zone, at, hours);
  const clash = at && time.taken(at);
  return (
    <div className="grid grid-cols-[1fr_1fr_auto_auto] gap-2">
      <label className="col-span-4 flex items-center gap-2.5 font-medium whitespace-nowrap">Callback for
        <select className="field font-normal" value={time.agent} onChange={(e) => time.setAgent(e.target.value)}>
          {agents.map((a) => <option key={a.id} value={a.id}>{a.id === me?.id ? `Me (${a.name})` : a.name}</option>)}
        </select>
      </label>
      <input type="date" className="field" aria-label="Callback date" required min={dayOf(new Date())} value={time.day} onChange={(e) => time.setDay(e.target.value)} />
      <select className="field" aria-label="Callback time" value={time.minute} onChange={(e) => time.setMinute(Number(e.target.value))}>
        {TIMES.map((t) => {
          const other = time.day && time.taken(timeOn(time.day, t.value));
          return <option key={t.value} value={t.value} disabled={!!other} className="disabled:text-ink-3">{t.label}{other && ` · ${other.name}`}</option>;
        })}
      </select>
      <button type="button" className="btn" onClick={time.reset}>In 1 hour</button>
      <button type="button" className="btn" onClick={() => time.set(new Date(Date.now() + 864e5), 9 * 60)}>Tomorrow 9 AM</button>
      {clash && <p className="col-span-4 text-bad">There is already a callback with {clash.name} at {new Date(clash.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Pick another time.</p>}
      {zone && at && (
        <p className={`col-span-4 ${resting ? 'text-bad' : 'text-ink-2'}`}>
          {timeIn(zone, at)} for the client.{resting && hours ? ` Calls are allowed ${hourLabel(hours.start)}–${hourLabel(hours.end)} their time.` : ''}
        </p>
      )}
    </div>
  );
}
