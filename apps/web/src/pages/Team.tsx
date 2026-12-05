import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { formatCents, hasRole, type Dashboard } from '@npd/shared';
import { usePhone } from '../layout/PhoneProvider';
import { useToast } from '../layout/toast';
import { meQuery } from '../lib/session';
import { Title } from '../components/Title';
import { pluralOf } from '../components/Wins';
import { useTitle } from '../layout/AppLayout';
import { ago, mmss } from '../lib/format';
import { dashboardQuery } from '../lib/queries';

type Totals = Omit<Dashboard['results'][number], 'userId' | 'day'>;
const sum = (rows: Totals[]): Totals =>
  rows.reduce((a, r) => ({ dials: a.dials + r.dials, answered: a.answered + r.answered, talkSeconds: a.talkSeconds + r.talkSeconds, saved: a.saved + r.saved }),
    { dials: 0, answered: 0, talkSeconds: 0, saved: 0 });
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
    <div className="card px-4 pt-3 pb-2.5">
      <div className="mb-2"><Title icon="chart" text="Team dials, last 14 days"><span className="text-ink-3">Click a day to see it</span></Title></div>
      <div className="grid grid-cols-14 border-b border-line">
        {days.map((d) => (
          <button key={d.day} aria-label={`${dayName(d.day)}: ${d.dials} dials`} aria-pressed={d.day === day} onClick={() => onPick(d.day)}
            className={`group relative flex h-[92px] cursor-pointer flex-col items-center justify-end rounded-t-md ${d.day === day ? 'bg-canvas' : 'hover:bg-pane'}`}>
            {(d.day === day || d.dials === most) && d.dials > 0 && <span className="mb-1 font-mono text-[11.5px] text-ink-2">{d.dials.toLocaleString()}</span>}
            <i className="w-5 rounded-t bg-navy" style={{ height: d.dials ? Math.max(3, (62 * d.dials) / most) : 0 }} />
            <span className="pointer-events-none absolute bottom-full z-10 hidden rounded-lg bg-navy px-3 py-2 text-left text-[12px] whitespace-nowrap text-white group-hover:block group-focus-visible:block">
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

/** A manager joins an agent's call through CTM, as a listener. */
function Listen({ phone, name }: { phone: string; name: string }) {
  const { ctm } = usePhone();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!phone) return null;
  async function listen() {
    if (!ctm) return toast('The phone is not ready yet.');
    setBusy(true);
    toast((await ctm.listenIn(phone)) ? `Listening to the call with ${name}` : ctm.problem);
    setBusy(false);
  }
  return <button className="shrink-0 cursor-pointer font-medium text-accent hover:underline disabled:opacity-50" disabled={busy} title="Listen in through CTM" onClick={listen}>Listen</button>;
}

type Win = Dashboard['wins'][number];
/** Only deals earn commission. Saves keep what the carrier had already paid. */
const isDeal = (w: Win) => w.kind === 'deal';
const isSave = (w: Win) => !isDeal(w);
const money = (wins: Win[]) => wins.reduce((n, w) => n + w.cents, 0);

/** The day's deals and saves, with what they are worth. */
function Scoreboard({ data, wins }: { data: Dashboard; wins: Win[] }) {
  const kinds = [{ id: 'deal', name: 'Deals written' }, ...data.kinds.map((k) => ({ id: k.id, name: pluralOf(k.name).split(' ').at(-1)! }))];
  const box = (key: string, name: string, value: string | number, small: string) => (
    <div key={key} data-testid="score" className="min-w-0 border-l border-line px-2.5 first:border-0">
      <div className="truncate text-[12px] text-ink-2 first-letter:uppercase" title={name}>{name}</div>
      <b className="block font-mono text-[19px] leading-8 font-semibold">{value}</b>
      <div className="truncate text-[12px] text-ink-3">{small || '\u00a0'}</div>
    </div>
  );
  return (
    <section aria-label="Scoreboard" className="card grid shrink-0 auto-cols-fr grid-flow-col py-3 text-[13px]">
      {([['Commission', isDeal], ['Commission saved', isSave]] as const).map(([name, counts]) => {
        const own = wins.filter(counts);
        return box(name, name, formatCents(money(own)), `${formatCents(money(own.filter((w) => w.postdated)))} postdated`);
      })}
      {kinds.map((k) => {
        const own = wins.filter((w) => w.kind === k.id);
        const dated = own.filter((w) => w.postdated).length;
        return box(k.id, k.name, own.length, dated ? `${dated} postdated` : '');
      })}
    </section>
  );
}
export function TeamPage() {
  useTitle('Team');
  const query = useQuery(dashboardQuery);
  const data = query.data;
  const [picked, setPicked] = useState<string | null>(null);
  const manager = hasRole(useSuspenseQuery(meQuery).data?.role ?? 'agent', 'manager');
  if (!data) return <p className={query.error ? 'text-bad' : 'text-ink-3'}>{query.error?.message ?? 'Loading…'}</p>;
  const day = picked ?? data.today;
  const isToday = day === data.today;
  const wins = data.wins.filter((w) => w.day === day);
  const kinds = [{ id: 'deal', name: 'Deals' }, ...data.kinds.map((k) => ({ id: k.id, name: pluralOf(k.name) }))];
  const columns = { gridTemplateColumns: `minmax(0,1.9fr) repeat(${kinds.length + 4}, minmax(0,.8fr)) repeat(2, minmax(0,1.05fr))` };
  const of = (userId: string) => sum(data.results.filter((r) => r.day === day && r.userId === userId));
  const agents = data.agents.map((a) => ({ ...a, t: of(a.id), wins: wins.filter((w) => w.userId === a.id) }))
    .sort((a, b) => b.wins.length - a.wins.length || b.t.dials - a.t.dials || a.name.localeCompare(b.name));
  const numbers = (t: Totals, own: Win[], callbacks: number) => [
    t.dials.toLocaleString(), t.answered, minutes(t), callbacks, ...kinds.map((k) => own.filter((w) => w.kind === k.id).length), formatCents(money(own.filter(isDeal))), formatCents(money(own.filter(isSave))),
  ].map((v, i) => <span key={i} className={`text-right font-mono ${i > 3 && v && v !== '$0.00' ? 'font-bold text-good' : i > 3 ? 'text-ink-3' : ''}`}>{v}</span>);
  const look = 'grid shrink-0 items-center gap-1.5 px-4';
  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      <Scoreboard data={data} wins={wins} />
      <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className={`${look} table-head`} style={columns}>
          <span>{isToday ? 'Today' : dayName(day)}</span>
          {['Dials', 'Answered', 'Talk min', 'Callbacks', ...kinds.map((k) => k.name.split(' ').at(-1)!), 'Commission', 'Saved'].map((h) => <span key={h} className="truncate text-right text-[11.5px] capitalize" title={h}>{h}</span>)}
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {agents.map((a) => (
            <div key={a.id} data-testid="agent-row" className={`${look} h-14 border-b border-line`} style={columns}>
              <span className="min-w-0"><b className="block truncate font-semibold">{a.name}</b>
              {isToday && <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-ink-2">
                {a.onCall && <><i className="size-2 shrink-0 rounded-full bg-good" /><span className="truncate" title={`On a call: ${a.onCall.name}`}>{a.onCall.name}</span><span className="font-mono">{mmss(Math.max(0, Math.floor((Date.now() - new Date(a.onCall.since).getTime()) / 1000)))}</span>{manager && <Listen phone={a.onCall.phone} name={a.onCall.name} />}</>}
                {!a.onCall && <span className="truncate text-ink-3">{a.lastCallAt ? `Last call ${ago(a.lastCallAt).toLowerCase()}` : 'No calls lately'}</span>}
              </span>}</span>
              {numbers(a.t, a.wins, a.callbacks)}
            </div>
          ))}
        </div>
        <div className={`${look} h-11 bg-pane font-semibold`} style={columns}><span>Team</span>{numbers(sum(data.results.filter((r) => r.day === day)), wins, agents.reduce((n, a) => n + a.callbacks, 0))}</div>
      </div>
      <Days data={data} day={day} onPick={(d) => setPicked(d === data.today ? null : d)} />
    </div>
  );
}
