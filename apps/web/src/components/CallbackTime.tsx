import { useQuery } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { hourLabel, timeIn, withinCallingHours } from '@npd/shared';
import { rulesQuery } from '../lib/queries';

const TIMES = Array.from({ length: 26 }, (_, i) => 8 * 60 + i * 30).map((m) => ({
  value: m,
  label: new Date(2000, 0, 1, 0, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
}));
const roundUp = (d: Date) => Math.min(20 * 60 + 30, Math.max(8 * 60, Math.ceil((d.getHours() * 60 + d.getMinutes()) / 30) * 30));
/** yyyy-mm-dd where the agent is. */
const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const inAnHour = () => new Date(Date.now() + 3_600_000);

/** A callback's date and time, starting an hour from now. `at` is null while the date is incomplete. */
export function useCallbackTime() {
  const [day, setDay] = useState(() => dayOf(inAnHour()));
  const [minute, setMinute] = useState(() => roundUp(inAnHour()));
  const set = useCallback((d: Date, m = roundUp(d)) => {
    setDay(dayOf(d));
    setMinute(m);
  }, []);
  const reset = useCallback(() => set(inAnHour()), [set]);
  const at = day ? new Date(`${day}T00:00`) : null;
  at?.setHours(Math.floor(minute / 60), minute % 60);
  return { day, minute, at, setDay, setMinute, set, reset };
}

export function CallbackTime({ time, zone }: { time: ReturnType<typeof useCallbackTime>; zone?: string | null }) {
  const hours = useQuery(rulesQuery).data?.callingHours;
  const { at } = time;
  const resting = !!zone && !!at && !!hours && !withinCallingHours(zone, at, hours);
  return (
    <div className="grid grid-cols-[1fr_1fr_auto_auto] gap-2">
      <input type="date" className="field" aria-label="Callback date" required min={dayOf(new Date())} value={time.day} onChange={(e) => time.setDay(e.target.value)} />
      <select className="field" aria-label="Callback time" value={time.minute} onChange={(e) => time.setMinute(Number(e.target.value))}>
        {TIMES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
      </select>
      <button type="button" className="btn" onClick={time.reset}>In 1 hour</button>
      <button type="button" className="btn" onClick={() => time.set(new Date(Date.now() + 864e5), 9 * 60)}>Tomorrow 9 AM</button>
      {zone && at && (
        <p className={`col-span-4 ${resting ? 'text-bad' : 'text-ink-2'}`}>
          {timeIn(zone, at)} for the client.{resting && hours ? ` Calls are allowed ${hourLabel(hours.start)}–${hourLabel(hours.end)} their time.` : ''}
        </p>
      )}
    </div>
  );
}
