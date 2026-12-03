import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { Dashboard } from '@npd/shared';
import { Title } from '../components/Title';
import { useTitle } from '../layout/AppLayout';
import { ago, mmss } from '../lib/format';
import { dashboardQuery } from '../lib/queries';

type Totals = Omit<Dashboard['results'][number], 'userId' | 'day'>;
const sum = (rows: Totals[]): Totals =>
  rows.reduce((a, r) => ({ dials: a.dials + r.dials, answered: a.answered + r.answered, talkSeconds: a.talkSeconds + r.talkSeconds, saved: a.saved + r.saved }),
    { dials: 0, answered: 0, talkSeconds: 0, saved: 0 });
const contact = (t: Totals) => (t.dials ? `${((100 * t.answered) / t.dials).toFixed(1)}%` : '0%');
const minutes = (t: Totals) => Math.round(t.talkSeconds / 60).toLocaleString();

const dayDate = (day: string) => new Date(`${day}T12:00:00`);
const dayName = (day: string) => dayDate(day).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const lastDays = (today: string) => Array.from({ length: 14 }, (_, i) => {
  const d = dayDate(today);
  d.setDate(d.getDate() - 13 + i);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
});

/** Dials per day. Pick a day to see its numbers below. */
function Days({ data, day, onPick }: { data: Dashboard; day: string; onPick: (day: string) => void }) {
  const days = lastDays(data.today).map((d) => ({ day: d, ...sum(data.results.filter((r) => r.day === d)) }));
  const most = Math.max(1, ...days.map((d) => d.dials));
  return (
    <div className="card bg-white px-4 pt-3 pb-2.5">
      <div className="mb-2"><Title icon="chart" text="Team dials, last 14 days"><span className="text-ink-3">Click a day to see it</span></Title></div>
      <div className="grid grid-cols-14 border-b border-line">
        {days.map((d) => (
          <button key={d.day} aria-label={`${dayName(d.day)}: ${d.dials} dials`} aria-pressed={d.day === day} onClick={() => onPick(d.day)}
            className={`group relative flex h-[116px] cursor-pointer flex-col items-center justify-end rounded-t-md ${d.day === day ? 'bg-canvas' : 'hover:bg-pane'}`}>
            {(d.day === day || d.dials === most) && d.dials > 0 && <span className="mb-1 font-mono text-[11.5px] text-ink-2">{d.dials.toLocaleString()}</span>}
            <i className="w-5 rounded-t bg-navy" style={{ height: d.dials ? Math.max(3, (84 * d.dials) / most) : 0 }} />
            <span className="pointer-events-none absolute bottom-full z-10 hidden rounded-lg bg-ink px-3 py-2 text-left text-[12px] whitespace-nowrap text-white group-hover:block group-focus-visible:block">
              <b>{dayName(d.day)}</b><br />{d.dials} dials · {d.answered} answered<br />{minutes(d)} talk min · {d.saved} saved
            </span>
          </button>
        ))}
      </div>
      <div className="grid grid-cols-14 pt-1.5 text-center text-[11px] text-ink-3">
        {days.map((d) => <span key={d.day} className={d.day === day ? 'font-semibold text-ink' : ''}>{dayDate(d.day).toLocaleDateString([], { month: 'numeric', day: 'numeric' })}</span>)}
      </div>
    </div>
  );
}

const columns = 'grid grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_repeat(6,minmax(0,0.6fr))] items-center gap-3 px-4';

export function TeamPage() {
  useTitle('Team');
  const query = useQuery(dashboardQuery);
  const data = query.data;
  const [picked, setPicked] = useState<string | null>(null);
  if (!data) return <p className={query.error ? 'text-bad' : 'text-ink-3'}>{query.error?.message ?? 'Loading…'}</p>;
  const day = picked ?? data.today;
  const isToday = day === data.today;
  const of = (userId: string) => sum(data.results.filter((r) => r.day === day && r.userId === userId));
  const total = sum(data.results.filter((r) => r.day === day));
  const agents = data.agents.map((a) => ({ ...a, t: of(a.id) })).sort((a, b) => b.t.dials - a.t.dials || a.name.localeCompare(b.name));
  const tile = (value: string | number, label: string) => (
    <div className="card flex flex-col gap-1 bg-white px-4 py-3"><b className="font-mono text-[26px] leading-8 font-semibold tracking-[-0.025em]">{value}</b><span className="text-ink-2">{label}</span></div>
  );
  const numbers = (t: Totals) => [t.dials.toLocaleString(), t.answered, contact(t), minutes(t), t.saved].map((v, i) => <span key={i} className="text-right font-mono">{v}</span>);
  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      <div className="grid grid-cols-5 gap-3.5">
        {tile(total.dials.toLocaleString(), isToday ? 'Team dials today' : `Dials ${dayName(day)}`)}{tile(total.answered, 'Answered')}{tile(contact(total), 'Contact rate')}
        {tile(minutes(total), 'Talk minutes')}{tile(total.saved, 'Policies saved')}
      </div>
      <Days data={data} day={day} onPick={(d) => setPicked(d === data.today ? null : d)} />
      <div className="card flex min-h-0 flex-col overflow-hidden bg-white">
        <div className={`${columns} table-head shrink-0`}>
          <span>Agent</span><span>{isToday ? 'Right now' : ''}</span>
          {['Dials', 'Answered', 'Contact', 'Talk min', 'Saved', 'Callbacks'].map((h) => <span key={h} className="text-right">{h}</span>)}
        </div>
        <div className="min-h-0 overflow-auto">
          {agents.map((a) => (
            <div key={a.id} data-testid="agent-row" className={`${columns} h-11 border-b border-line`}>
              <b className="truncate font-semibold">{a.name}</b>
              <span className="flex items-center gap-2 truncate text-ink-2">
                {isToday && a.onCall && <><i className="size-2 shrink-0 rounded-full bg-good" /><span className="truncate">On a call: {a.onCall.name}</span><span className="font-mono">{mmss(Math.max(0, Math.floor((Date.now() - new Date(a.onCall.since).getTime()) / 1000)))}</span></>}
                {isToday && !a.onCall && <span className="text-ink-3">{a.lastCallAt ? `Last call ${ago(a.lastCallAt).toLowerCase()}` : 'No calls lately'}</span>}
              </span>
              {numbers(a.t)}<span className="text-right font-mono">{a.callbacks}</span>
            </div>
          ))}
        </div>
        <div className={`${columns} h-11 shrink-0 bg-pane font-semibold`}><span>Team</span><span />{numbers(total)}<span className="text-right font-mono">{agents.reduce((n, a) => n + a.callbacks, 0)}</span></div>
      </div>
    </div>
  );
}
