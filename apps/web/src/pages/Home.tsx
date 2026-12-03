import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { hasRole } from '@npd/shared';
import { Icon, type IconName } from '../components/Icon';
import { Lookup } from '../components/Lookup';
import { useTitle } from '../layout/AppLayout';
import { campaignsQuery, foldersQuery, statsQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

export function Home() {
  useTitle('Home');
  const me = useSuspenseQuery(meQuery).data!;
  const stats = useQuery(statsQuery).data ?? { dials: 0, answered: 0, talkSeconds: 0 };
  const all = useQuery(campaignsQuery).data?.filter((c) => !c.archived);
  const folders = useQuery(foldersQuery).data ?? [];
  // Campaigns in the same folder sit together, those in none come last.
  const place = (folderId: string | null) => folders.findIndex((f) => f.id === folderId) + 1 || folders.length + 1;
  const campaigns = [...(all ?? [])].sort((a, b) => place(a.folderId) - place(b.folderId));
  const tile = (icon: IconName, value: string | number, label: string) => (
    <div className="card flex items-center gap-4 bg-white px-5 py-4">
      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-tint text-navy max-[1500px]:hidden"><Icon name={icon} className="size-5" /></span>
      <span className="min-w-0"><b className="block font-mono text-[26px] leading-8 font-semibold tracking-[-0.025em]">{value}</b><span className="text-ink-2">{label}</span></span>
    </div>
  );
  return (
    <div className="h-full overflow-auto pb-2">
      <Lookup />
      <div className="grid grid-cols-4 gap-3.5">
        {tile('phone', stats.dials, 'Your dials today')}{tile('mic', stats.answered, 'Answered')}
        {tile('chart', stats.dials ? `${((100 * stats.answered) / stats.dials).toFixed(1)}%` : '0%', 'Contact rate')}
        {tile('clock', Math.round(stats.talkSeconds / 60), 'Talk minutes')}
      </div>
      <div className="mt-6 mb-3 flex items-center gap-2">
        <h2 className="flex-1 text-[16px] font-semibold tracking-[-0.01em]">Campaigns</h2>
        {hasRole(me.role, 'manager') && <><Link to="/import" className="btn h-8">Import a file</Link><Link to="/campaigns/manage" className="btn h-8">Manage</Link></>}
      </div>
      {all && !all.length && <p className="text-ink-2">No campaigns yet.{hasRole(me.role, 'manager') ? ' Import a carrier file to start.' : ''}</p>}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3.5">
        {campaigns.map((c) => (
          <Link key={c.id} to="/campaigns/$id" params={{ id: c.id }} className="card flex flex-col gap-1 bg-white px-5 py-4 transition hover:-translate-y-0.5 hover:shadow-[0_0_0_1.5px_var(--color-accent),0_14px_30px_-14px_rgb(14_38_76/0.35)]">
            <small className="text-[12px] text-ink-3">{folders.find((f) => f.id === c.folderId)?.name ?? 'No folder'}</small>
            <b className="truncate text-[14.5px] font-semibold" title={c.name}>{c.name}</b>
            <span className="mt-1 flex justify-between text-ink-2"><span><b className="font-mono font-semibold text-ink">{c.toCall.toLocaleString()}</b> to call</span><span>{c.total.toLocaleString()} clients</span></span>
            <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-tint"><i className="block h-full rounded-full bg-accent" style={{ width: `${c.total ? (100 * (c.total - c.toCall)) / c.total : 0}%` }} /></span>
          </Link>
        ))}
      </div>
    </div>
  );
}
