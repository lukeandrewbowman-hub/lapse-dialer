/** The agent's own callbacks: a month at a glance, and the chosen day beside it. */
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { formatPhone } from '@npd/shared';
import { useNow } from '../lib/now';
import { callbacksQuery } from '../lib/queries';
import { meQuery } from '../lib/session';
import { ScheduleCallback } from './ScheduleCallback';
import { Title } from './Title';

export function CallbackCalendar() {
  const me = useSuspenseQuery(meQuery).data!;
  const now = useNow();
  const mine = (useQuery(callbacksQuery).data ?? []).filter((c) => c.userId === me.id);
  const [month, setMonth] = useState(() => new Date(now.getFullYear(), now.getMonth(), 1));
  /** Empty means today, also after midnight. */
  const [picked, setPicked] = useState<Date | null>(null);
  const day = picked ?? now;
  const on = (d: Date) => mine.filter((c) => new Date(c.at).toDateString() === d.toDateString());
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const weeks = Math.ceil((month.getDay() + days) / 7);
  const cells = Array.from({ length: weeks * 7 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), 1 - month.getDay() + i));
  const move = (by: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + by, 1));
  const agenda = on(day);
  return (
    <section aria-label="My callbacks" className="card grid grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] divide-x divide-line">
      <div className="p-4">
        <Title icon="calendar" text={month.toLocaleDateString([], { month: 'long', year: 'numeric' })}>
          <button className="btn h-8 px-3" aria-label="Previous month" onClick={() => move(-1)}>‹</button>
          <button className="btn h-8 px-3" aria-label="Next month" onClick={() => move(1)}>›</button>
        </Title>
        <div className="mt-3 grid grid-cols-7 gap-1 text-center">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => <span key={d} className="text-[12px] text-ink-3">{d}</span>)}
          {cells.map((d) => {
            const n = on(d).length;
            const chosen = d.toDateString() === day.toDateString();
            const today = d.toDateString() === now.toDateString();
            return (
              <button key={d.toISOString()} aria-pressed={chosen} onClick={() => setPicked(d)}
                aria-label={`${d.toLocaleDateString([], { month: 'long', day: 'numeric' })}, ${n} ${n === 1 ? 'callback' : 'callbacks'}`}
                className={`relative h-9 cursor-pointer rounded-lg font-mono ${chosen ? 'bg-navy text-white' : `${today ? 'font-bold text-accent' : d.getMonth() === month.getMonth() ? '' : 'text-ink-3'} ${n ? 'bg-tint' : 'hover:bg-canvas'}`}`}>
                {d.getDate()}
                {n > 0 && <span className="absolute -top-1 -right-0.5 min-w-4 rounded-full bg-[#3b6cc4] px-1 text-[10.5px] leading-4 font-semibold text-white">{n}</span>}
              </button>
            );
          })}
        </div>
      </div>
      <div className="relative min-h-0">
        <div className="absolute inset-0 flex flex-col p-4">
          <Title text={day.toDateString() === now.toDateString() ? 'Callbacks today' : day.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}><ScheduleCallback className="btn h-8" /></Title>
          <div className="mt-2 min-h-0 flex-1 overflow-auto">
            {!agenda.length && <p className="py-2 text-ink-3">No callbacks this day.</p>}
            {agenda.map((c) => (
              <Link key={c.entryId} to="/campaigns/$id" params={{ id: c.campaignId }} search={{ client: c.entryId }} data-testid="agenda-row"
                className="grid grid-cols-[76px_minmax(0,1fr)_auto] items-center gap-2 border-b border-line py-2.5 last:border-0 hover:text-accent">
                <b className={`font-semibold ${new Date(c.at) <= now ? 'text-bad' : new Date(c.at).getTime() - now.getTime() < 3_600_000 ? 'text-warn' : ''}`}>{new Date(c.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</b>
                <span className="truncate font-medium" title={c.notes ?? undefined}>{c.name}</span>
                <span className="text-ink-2">{formatPhone(c.phone)}</span>
              </Link>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
