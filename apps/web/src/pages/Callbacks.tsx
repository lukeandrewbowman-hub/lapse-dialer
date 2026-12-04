import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { formatPhone, timeIn, type Callback } from '@npd/shared';
import { DeleteCallback, EditCallback, ScheduleCallback } from '../components/ScheduleCallback';
import { useTitle } from '../layout/AppLayout';
import { usePhone } from '../layout/PhoneProvider';
import { ago } from '../lib/format';
import { useNow } from '../lib/now';
import { callbacksQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

const columns = 'grid grid-cols-[130px_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.6fr)_auto] items-center gap-3 px-4';

function when(c: Callback) {
  const d = new Date(c.at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
}

export function CallbacksPage() {
  useTitle('Callbacks');
  const me = useSuspenseQuery(meQuery).data!;
  const query = useQuery(callbacksQuery);
  const { setOutcomeFor } = usePhone();
  const [mine, setMine] = useState(false);
  const all = (query.data ?? []).filter((c) => !mine || c.userId === me.id);
  const now = useNow();
  const isToday = (c: Callback) => new Date(c.at).toDateString() === now.toDateString();
  const soon = (c: Callback) => new Date(c.at).getTime() - now.getTime() < 3_600_000;
  const later = all.filter((c) => new Date(c.at) > now);
  const groups: [string, Callback[], string, string][] = [
    ['Past due', all.filter((c) => new Date(c.at) <= now), 'bg-bad text-white', 'bg-soft-red'],
    ['Coming up soon', later.filter(soon), 'bg-[#f8cb2e] text-[#3d2a00]', 'bg-soft-yellow'],
    ['Later today', later.filter((c) => !soon(c) && isToday(c)), 'bg-soft-blue text-accent', ''],
    ['Another day', later.filter((c) => !soon(c) && !isToday(c)), 'bg-canvas', ''],
  ];
  return (
    <div className="h-full overflow-auto pb-2">
      <div className="mb-3.5 flex items-center gap-5 border-b border-line">
        <div className="flex self-end">
          {([[false, 'Everyone'], [true, 'Mine']] as const).map(([value, text]) => (
            <button key={text} aria-pressed={mine === value} onClick={() => setMine(value)} className="tab">{text}</button>
          ))}
        </div>
        <span className="text-ink-2">The dialer calls these first once they are due.</span>
        <div className="ml-auto pb-2.5"><ScheduleCallback className="btn-primary" /></div>
      </div>
      {query.error && <p className="text-bad">{query.error.message}</p>}
      {query.data && !all.length && <p className="text-ink-2">No callbacks waiting.</p>}
      {groups.filter(([, rows]) => rows.length).map(([title, rows, head, tint]) => (
        <section key={title} className="card mb-3.5 overflow-hidden">
          <h2 className={`flex h-11 items-center gap-2.5 px-4 text-[15px] font-semibold ${head}`}>{title}<span className="font-mono opacity-75">{rows.length}</span></h2>
          {rows.map((c) => (
            <div key={c.entryId} data-testid="callback-row" className={`${columns} min-h-[52px] border-b border-line py-1.5 last:border-0 ${tint}`}>
              <div><b className={`font-semibold ${title === 'Past due' ? 'text-bad' : ''}`}>{when(c)}</b>
                <div className="text-[12px] text-ink-3">{title === 'Past due' ? `Past due, ${ago(c.at).toLowerCase()}` : c.timezone ? `${timeIn(c.timezone, new Date(c.at))} there` : ''}</div></div>
              <div className="min-w-0"><div className="truncate font-medium">{c.name}</div><div className="font-mono text-[12px] text-ink-2">{formatPhone(c.phone)}</div></div>
              <div className="min-w-0"><div className="truncate">{c.campaign}</div><div className="truncate text-[12px] text-ink-3">{c.by}</div></div>
              <span className="line-clamp-2 text-ink-2" title={c.notes ?? undefined}>{c.notes}</span>
              <div className="flex gap-2">
                <EditCallback callback={c} />
                <button className="btn h-8" onClick={() => setOutcomeFor({ entryId: c.entryId, name: c.name, phone: c.phone, timezone: c.timezone })}>Set outcome</button>
                <Link to="/campaigns/$id" params={{ id: c.campaignId }} search={{ client: c.entryId }} className="btn h-8">Open</Link>
                <DeleteCallback callback={c} />
              </div>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
