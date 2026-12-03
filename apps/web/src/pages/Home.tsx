import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { hasRole } from '@npd/shared';
import { Lookup } from '../components/Lookup';
import { useTitle } from '../layout/AppLayout';
import { campaignsQuery, foldersQuery, statsQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

export function Home() {
  useTitle('Home');
  const me = useSuspenseQuery(meQuery).data!;
  const stats = useQuery(statsQuery).data ?? { dials: 0, answered: 0, talkSeconds: 0 };
  const campaigns = (useQuery(campaignsQuery).data ?? []).filter((c) => !c.archived);
  const folders = useQuery(foldersQuery).data ?? [];
  const groups = [...folders.map((f) => ({ name: f.name, items: campaigns.filter((c) => c.folderId === f.id) })), { name: 'No folder', items: campaigns.filter((c) => !c.folderId || !folders.some((f) => f.id === c.folderId)) }]
    .filter((g) => g.items.length);
  const tile = (value: string | number, label: string) => (
    <div className="card flex flex-col gap-1 bg-white px-4 py-3.5">
      <b className="font-mono text-[24px] font-medium">{value}</b><span className="text-ink-2">{label}</span>
    </div>
  );
  return (
    <div className="h-full overflow-auto pb-2">
      <Lookup />
      <div className="grid grid-cols-4 gap-3.5">
        {tile(stats.dials, 'Your dials today')}{tile(stats.answered, 'Answered')}
        {tile(stats.dials ? `${((100 * stats.answered) / stats.dials).toFixed(1)}%` : '0%', 'Contact rate')}
        {tile(Math.round(stats.talkSeconds / 60), 'Talk minutes')}
      </div>
      <div className="mt-6 mb-3 flex items-center gap-2">
        <h2 className="flex-1 text-[14px] font-semibold">Campaigns</h2>
        {hasRole(me.role, 'manager') && <><Link to="/import" className="btn h-8">Import a file</Link><Link to="/campaigns/manage" className="btn h-8">Manage</Link></>}
      </div>
      {!groups.length && <p className="text-ink-2">No campaigns yet.{hasRole(me.role, 'manager') ? ' Import a carrier file to start.' : ''}</p>}
      {groups.map((g) => (
        <div key={g.name} className="mb-4">
          {groups.length > 1 && <div className="mb-2 text-[11.5px] font-semibold tracking-wide text-ink-3 uppercase">{g.name}</div>}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3">
            {g.items.map((c) => (
              <Link key={c.id} to="/campaigns/$id" params={{ id: c.id }} className="card flex flex-col gap-1 bg-white px-4 py-3.5 hover:shadow-[0_0_0_1.5px_#0f56a8]">
                <b className="truncate">{c.name}</b>
                <span className="text-ink-2">{c.toCall.toLocaleString()} to call · {c.total.toLocaleString()} clients</span>
              </Link>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
