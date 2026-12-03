import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { formatPhone } from '@npd/shared';
import { Icon } from '../components/Icon';
import { activityQuery } from '../lib/queries';
import { ago, mmss } from '../lib/format';

export function Activity() {
  const { data } = useQuery(activityQuery);
  return (
    <section className="card flex min-h-[150px] flex-1 flex-col overflow-hidden bg-white">
      <div className="border-b border-line px-4 py-3"><b className="text-[14.5px] font-semibold">Recent activity</b></div>
      <div className="min-h-0 flex-1 overflow-auto px-2 py-1">
        {!data?.length && <p className="p-3 text-ink-3">Your calls and outcomes show up here.</p>}
        {data?.map((a) => (
          <Link key={a.id} to="/clients/$phone" params={{ phone: a.phone }} disabled={!a.phone} className="flex items-start gap-2.5 rounded-lg px-2 py-2 hover:bg-pane">
            <span className={`mt-0.5 grid size-8 shrink-0 place-items-center rounded-full ${a.direction === 'in' ? 'bg-[#f1faf4] text-good' : 'bg-tint text-navy'}`}><Icon name={a.direction} className="size-4" /></span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{a.outcome ? `${a.outcome} · ` : ''}{a.name ?? formatPhone(a.phone)}</span>
              <small className="block truncate text-ink-3">{a.talkSeconds ? `${mmss(a.talkSeconds)} talk` : 'Not connected'}{a.name ? ` · ${formatPhone(a.phone)}` : ''}</small>
            </span>
            <span className="shrink-0 text-[11.5px] text-ink-3">{ago(a.at)}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
