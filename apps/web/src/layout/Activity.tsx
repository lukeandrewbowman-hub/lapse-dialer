import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { formatPhone, type Activity as Call } from '@npd/shared';
import { Icon, type IconName } from '../components/Icon';
import { Title } from '../components/Title';
import { vendorOf } from '../lib/contacts';
import { ago, mmss } from '../lib/format';
import { activityQuery, outcomesQuery } from '../lib/queries';

const COLORS = { green: 'text-good', light: 'text-good', yellow: 'text-accent', red: 'text-bad', gray: 'text-ink-2' };

export function Activity() {
  const { data } = useQuery(activityQuery);
  const outcomes = useQuery(outcomesQuery).data ?? [];
  /** What came of a call: its icon, words and color. */
  function result(a: Call): [IconName, string, string] {
    const o = outcomes.find((x) => x.name === a.outcome);
    const icon = o?.needsCallbackTime ? 'calendar' : a.direction === 'in' ? 'in' : 'phone';
    if (a.outcome) return [icon, a.outcome, o?.color ? COLORS[o.color] : 'text-ink-2'];
    return a.talkSeconds ? [icon, 'Answered', 'text-good'] : [icon, a.direction === 'in' ? 'Incoming call' : 'Dial attempt', 'text-ink-2'];
  }
  return (
    <section className="card flex min-h-0 flex-1 flex-col overflow-hidden pt-4">
      <div className="px-5 pb-2"><Title icon="pulse" text="Recent activity" /></div>
      <div className="min-h-0 flex-1 overflow-auto px-3 pb-2">
        {!data?.length && <p className="p-2 text-ink-3">Your calls and outcomes show up here.</p>}
        {data?.map((a) => {
          const [icon, text, color] = result(a);
          return (
            <Link key={a.id} to="/clients/$phone" params={{ phone: a.phone }} disabled={!a.phone} title={formatPhone(a.phone)} className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-canvas">
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-canvas"><Icon name={icon} /></span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2"><b className="flex-1 truncate font-semibold">{vendorOf(a.phone)?.name ?? a.name ?? formatPhone(a.phone)}</b><small className="text-[12px] whitespace-nowrap text-ink-3">{ago(a.at)}</small></span>
                <span className={`mt-0.5 block truncate ${color}`}>{text}{!!a.talkSeconds && <span className="text-ink-3"> · {mmss(a.talkSeconds)}</span>}</span>
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
