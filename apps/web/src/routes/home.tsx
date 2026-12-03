import { useSuspenseQuery } from '@tanstack/react-query';
import { Shell } from '../components/Shell';
import { meQuery } from '../lib/session';

export function Home() {
  const me = useSuspenseQuery(meQuery).data!;
  return (
    <Shell me={me} title="Home">
      <div className="card bg-white p-5">
        <h2 className="text-[15px] font-semibold">Welcome, {me.name.split(' ')[0]}</h2>
        <p className="mt-1 text-ink-2">The new dialer is being built. Keep using the current dialer for calls.</p>
      </div>
    </Shell>
  );
}
