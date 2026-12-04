/** Reminds the agent of their own callbacks: 10 minutes ahead, and again when the time comes. */
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { formatPhone } from '@npd/shared';
import { Icon } from '../components/Icon';
import { desktopAlert } from '../lib/alerts';
import { useNow } from '../lib/now';
import { callbacksQuery } from '../lib/queries';
import { meQuery } from '../lib/session';
import { usePhoneState } from './PhoneProvider';

export function Reminders() {
  const me = useSuspenseQuery(meQuery).data!;
  const now = useNow();
  // Beside the phone during a call, so it never covers Hang up.
  const idle = usePhoneState((s) => !(s.matches('ringing') || s.matches('answering') || s.matches('dialing') || s.matches('live')));
  const callbacks = useQuery(callbacksQuery).data ?? [];
  const [closed, setClosed] = useState<string[]>([]);
  const shown = callbacks
    .filter((c) => c.userId === me.id)
    .map((c) => {
      const minutes = Math.ceil((new Date(c.at).getTime() - now.getTime()) / 60_000);
      return { ...c, minutes, key: `${c.entryId} ${c.at} ${minutes > 0 ? 'soon' : 'due'}` };
    })
    .filter((c) => c.minutes <= 10 && c.minutes > -60 && !closed.includes(c.key));
  const title = (minutes: number) => (minutes > 0 ? `Callback in ${minutes} min` : (minutes > -5 ? 'Callback due now' : 'Callback past due'));

  const announced = useRef(new Set<string>());
  useEffect(() => {
    for (const c of shown) {
      if (announced.current.has(c.key)) continue;
      announced.current.add(c.key);
      desktopAlert(title(c.minutes), `${c.name}, ${formatPhone(c.phone)}`);
    }
  });

  return (
    <div className={`fixed bottom-[18px] z-20 flex w-[330px] flex-col gap-2 max-[1400px]:w-[300px] ${idle ? 'right-[18px]' : 'right-[366px] max-[1400px]:right-[336px]'}`}>
      {shown.slice(0, 3).map((c) => {
        const close = () => setClosed((keys) => [...keys, c.key]);
        return (
          <div key={c.key} role="alert" className="rounded-2xl bg-card p-4 shadow-pop">
            <div className={`flex items-center gap-2 font-semibold ${c.minutes > 0 ? 'text-warn' : 'text-bad'}`}><Icon name="clock" className="size-4" />{title(c.minutes)}</div>
            <div className="mt-1 truncate">{c.name} <span className="text-ink-2">{formatPhone(c.phone)}</span></div>
            {c.notes && <p className="line-clamp-2 text-ink-2">{c.notes}</p>}
            <div className="mt-3 flex gap-2">
              <Link to="/campaigns/$id" params={{ id: c.campaignId }} search={{ client: c.entryId }} className="btn-primary h-8 flex-1" onClick={close}>Open client</Link>
              <button className="btn h-8" onClick={close}>Dismiss</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
