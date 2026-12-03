import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CALLBACK_LIST, hasRole } from '@npd/shared';
import { CallbackCalendar } from '../components/CallbackCalendar';
import { Icon, type IconName } from '../components/Icon';
import { Lookup } from '../components/Lookup';
import { useTitle } from '../layout/AppLayout';
import { useNow } from '../lib/now';
import { callbacksQuery, campaignsQuery, foldersQuery, statsQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

const campaignCard = 'card flex flex-col gap-1 bg-white px-5 py-4 transition hover:-translate-y-0.5 hover:shadow-[0_0_0_1.5px_var(--color-accent),0_14px_30px_-14px_rgb(14_38_76/0.35)]';

export function Home() {
  const me = useSuspenseQuery(meQuery).data!;
  useTitle(`Welcome, ${me.name}`);
  const now = useNow();
  const callbacks = useQuery(callbacksQuery).data ?? [];
  const tonight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const today = callbacks.filter((c) => new Date(c.at) < tonight);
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
        {tile('list', (all ?? []).reduce((sum, c) => sum + c.toCall, 0).toLocaleString(), 'Leads to call')}
        {tile('clock', today.filter((c) => c.userId === me.id).length, 'Your callbacks today')}
        {tile('phone', stats.dials, 'Your dials today')}{tile('mic', stats.answered, 'Answered')}
      </div>
      <div className="mt-3.5"><CallbackCalendar /></div>
      <div className="mt-5 mb-3 flex items-center gap-2">
        <h2 className="flex-1 text-[16px] font-semibold tracking-[-0.01em]">Campaigns</h2>
        {hasRole(me.role, 'manager') && <><Link to="/import" className="btn h-8">Import a file</Link><Link to="/campaigns/manage" className="btn h-8">Manage</Link></>}
      </div>
      {all && !all.length && <p className="text-ink-2">No campaigns yet.{hasRole(me.role, 'manager') ? ' Import a carrier file to start.' : ''}</p>}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3.5">
        {campaigns.map((c) => {
          // Most callbacks sit in the client's own campaign, so this one's own numbers would leave them out.
          const own = c.name === CALLBACK_LIST;
          const [toCall, total] = own ? [today.length, callbacks.length] : [c.toCall, c.total];
          const inside = (
            <>
              <small className="text-[12px] text-ink-3">{folders.find((f) => f.id === c.folderId)?.name ?? 'No folder'}</small>
              <b className="truncate text-[14.5px] font-semibold" title={c.name}>{c.name}</b>
              <span className="mt-1 flex justify-between text-ink-2"><span><b className="font-mono font-semibold text-ink">{toCall.toLocaleString()}</b> {own ? 'to call today' : 'to call'}</span><span>{total.toLocaleString()} {total === 1 ? 'client' : 'clients'}</span></span>
              <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-tint"><i className="block h-full rounded-full bg-accent" style={{ width: `${total ? (100 * (total - toCall)) / total : 0}%` }} /></span>
            </>
          );
          return own ? <Link key={c.id} to="/callbacks" className={campaignCard}>{inside}</Link>
            : <Link key={c.id} to="/campaigns/$id" params={{ id: c.id }} className={campaignCard}>{inside}</Link>;
        })}
      </div>
    </div>
  );
}
