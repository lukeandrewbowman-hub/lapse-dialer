import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { formatPhone, timeIn, type Callback } from '@npd/shared';
import { ScheduleCallback } from '../components/ScheduleCallback';
import { useTitle } from '../layout/AppLayout';
import { ago } from '../lib/format';
import { callbacksQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

const columns = 'grid grid-cols-[130px_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.6fr)_74px] items-center gap-3 px-4';

function when(c: Callback) {
  const d = new Date(c.at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
}

export function CallbacksPage() {
  useTitle('Callbacks');
  const me = useSuspenseQuery(meQuery).data!;
  const query = useQuery(callbacksQuery);
  const [mine, setMine] = useState(false);
  const all = (query.data ?? []).filter((c) => !mine || c.userId === me.id);
  const now = new Date();
  const isToday = (c: Callback) => new Date(c.at).toDateString() === now.toDateString();
  const due = all.filter((c) => new Date(c.at) <= now);
  const later = all.filter((c) => new Date(c.at) > now);
  const groups: [string, Callback[]][] = [['Due now', due], ['Later today', later.filter(isToday)], ['Coming up', later.filter((c) => !isToday(c))]];
  return (
    <div className="h-full overflow-auto pb-2">
      <div className="mb-3.5 flex items-center gap-3">
        <div className="grid grid-cols-2 gap-0.5 rounded-lg bg-[#dfe6f0] p-[3px]">
          {([[false, 'Everyone'], [true, 'Mine']] as const).map(([value, text]) => (
            <button key={text} aria-pressed={mine === value} onClick={() => setMine(value)} className={`h-8 cursor-pointer rounded-md px-4 font-medium ${mine === value ? 'bg-white shadow-sm' : 'text-ink-2'}`}>{text}</button>
          ))}
        </div>
        <span className="text-ink-2">The dialer calls these first once they are due.</span>
        <div className="ml-auto"><ScheduleCallback /></div>
      </div>
      {query.error && <p className="text-bad">{query.error.message}</p>}
      {query.data && !all.length && <p className="text-ink-2">No callbacks waiting.</p>}
      {groups.filter(([, rows]) => rows.length).map(([title, rows]) => (
        <section key={title} className="card mb-3.5 overflow-hidden bg-white">
          <h2 className={`flex h-10 items-center gap-2 border-b border-line px-4 font-semibold ${title === 'Due now' ? 'text-[#b36a08]' : ''}`}>{title}<span className="font-mono text-ink-3">{rows.length}</span></h2>
          {rows.map((c) => (
            <div key={c.entryId} data-testid="callback-row" className={`${columns} min-h-[52px] border-b border-line py-1.5 last:border-0`}>
              <div><b className="font-semibold">{when(c)}</b>
                <div className="text-[12px] text-ink-3">{title === 'Due now' ? ago(c.at) : c.timezone ? `${timeIn(c.timezone, new Date(c.at))} there` : ''}</div></div>
              <div className="min-w-0"><div className="truncate font-medium">{c.name}</div><div className="font-mono text-[12px] text-ink-2">{formatPhone(c.phone)}</div></div>
              <div className="min-w-0"><div className="truncate">{c.campaign}</div><div className="truncate text-[12px] text-ink-3">{c.by}</div></div>
              <span className="line-clamp-2 text-ink-2" title={c.notes ?? undefined}>{c.notes}</span>
              <Link to="/campaigns/$id" params={{ id: c.campaignId }} search={{ client: c.entryId }} className="btn h-8">Open</Link>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
