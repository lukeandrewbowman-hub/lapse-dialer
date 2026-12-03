import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams } from '@tanstack/react-router';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { hasRole } from '@npd/shared';
import { api } from '../lib/api';
import { callbacksQuery, campaignsQuery, statsQuery } from '../lib/queries';
import { meQuery } from '../lib/session';
import { Activity } from './Activity';
import { OutcomeSheet } from './OutcomeSheet';
import { PhoneProvider, usePhone, usePhoneState } from './PhoneProvider';
import { Softphone } from './Softphone';
import { ToastProvider, useToast } from './toast';

const TitleContext = createContext<(title: string) => void>(() => {});
export function useTitle(title: string) {
  const set = useContext(TitleContext);
  useEffect(() => set(title), [set, title]);
}

const nav = 'flex h-[38px] items-center rounded-lg px-3 text-[13.5px] font-medium text-white/90 hover:bg-white/10';
const active = { className: 'bg-white/15 text-white' };

function PhoneStatus() {
  const state = usePhoneState((s) => s.value);
  const status = usePhoneState((s) => s.context.status);
  const [slow, setSlow] = useState(false);
  const [micBlocked, setMicBlocked] = useState(false);
  useEffect(() => {
    const t = setTimeout(async () => {
      const mic = await navigator.permissions?.query({ name: 'microphone' as PermissionName }).catch(() => null);
      setMicBlocked(mic?.state === 'denied');
      setSlow(true);
    }, 25_000);
    return () => clearTimeout(t);
  }, []);
  const [text, tone] =
    state === 'denied' ? ['Phone login refused', 'bad']
    : state === 'starting' ? [slow ? (micBlocked ? 'Allow the microphone, then reload' : 'Phone did not start') : 'Phone starting…', slow ? 'bad' : '']
    : [status ? `Phone: ${status}` : 'Phone ready', 'ok'];
  return (
    <div className="flex h-8 items-center gap-2 rounded-lg bg-white px-3 text-[12.5px] text-ink-2 shadow-[0_0_0_1px_var(--color-line)]" data-testid="phone-status"
      title={tone === 'bad' ? (micBlocked ? 'Click the icon left of the address bar and set Microphone to Allow.' : 'Open CTM phone in the menu: it says what it is waiting for.') : undefined}>
      <span className={`size-2 rounded-full ${tone === 'ok' ? 'bg-good' : tone === 'bad' ? 'bg-bad' : 'bg-ink-3'}`} />{text}
    </div>
  );
}

function Kpis() {
  const s = useQuery(statsQuery).data ?? { dials: 0, answered: 0, talkSeconds: 0 };
  const kpi = (value: string | number, label: string) => (
    <span className="text-[12.5px] text-ink-2"><b className="mr-1 font-mono text-[14px] font-semibold text-ink">{value}</b>{label}</span>
  );
  return (
    <div className="ml-auto flex items-center gap-5">
      {kpi(s.dials, 'dials')}{kpi(s.answered, 'answered')}
      {kpi(s.dials ? `${((100 * s.answered) / s.dials).toFixed(1)}%` : '0%', 'contact')}
      {kpi(Math.round(s.talkSeconds / 60), 'talk min')}
    </div>
  );
}

/** Callbacks due now. Says so once when one this agent promised comes due. */
function useDueCallbacks(me: string) {
  const toast = useToast();
  const callbacks = useQuery(callbacksQuery).data;
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!callbacks) return;
    const mine = callbacks.filter((c) => c.userId === me && new Date(c.at) <= new Date());
    const fresh = known.current && mine.find((c) => !known.current!.has(c.entryId + c.at));
    if (fresh) toast(`Callback due: ${fresh.name}`);
    known.current = new Set(mine.map((c) => c.entryId + c.at));
  });
  return (callbacks ?? []).filter((c) => new Date(c.at) <= new Date());
}

/** Each person's own number of calls to a client before the dialer moves on. */
function MyTries({ tries }: { tries: number | null }) {
  const client = useQueryClient();
  const toast = useToast();
  async function save(value: string) {
    await api('/me', { method: 'PATCH', body: { maxTries: value ? Number(value) : null } }).catch((e: Error) => toast(e.message));
    for (const key of ['me', 'campaigns']) void client.invalidateQueries({ queryKey: [key] });
  }
  return (
    <label className={`${nav} cursor-pointer justify-between`} title="How many times the dialer calls each client for you before moving on">My tries
      <select aria-label="My tries per client" className="cursor-pointer bg-transparent text-right outline-none" value={tries ?? ''} onChange={(e) => save(e.target.value)}>
        <option value="" className="text-ink">Standard</option>
        {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n} className="text-ink">{n}</option>)}
      </select>
    </label>
  );
}

function Sidebar() {
  const me = useSuspenseQuery(meQuery).data!;
  const campaigns = useQuery(campaignsQuery).data ?? [];
  const { openDrawer } = usePhone();
  const { id: openCampaign } = useParams({ strict: false });
  const due = useDueCallbacks(me.id);
  const client = useQueryClient();
  const navigate = useNavigate();
  async function signOut() {
    await api('/auth/sign-out', { method: 'POST', body: {} });
    client.clear();
    // A full reload also drops CTM's phone.
    window.location.assign('/login');
  }
  return (
    <aside className="flex min-h-0 flex-col bg-linear-to-b from-navy to-navy-2 px-3.5 pt-5 pb-3.5 text-white">
      <Link to="/" className="px-2 pb-5 text-[15px] font-semibold">North Point Dialer</Link>
      <nav className="flex flex-col gap-1">
        <Link to="/" className={nav} activeProps={active} activeOptions={{ exact: true }}>Home</Link>
        <select aria-label="Campaign" className={`${nav} cursor-pointer appearance-none bg-transparent outline-none`} value={openCampaign ?? ''}
          onChange={(e) => e.target.value && navigate({ to: '/campaigns/$id', params: { id: e.target.value } })}>
          <option value="" className="text-ink">Campaigns…</option>
          {campaigns.filter((c) => !c.archived).map((c) => <option key={c.id} value={c.id} className="text-ink">{c.name}</option>)}
        </select>
        <Link to="/callbacks" className={nav} activeProps={active}>Callbacks
          {due.length > 0 && <span className="ml-auto rounded-full bg-[#f0a63a] px-2 font-mono text-[11.5px] font-semibold text-ink" title="Callbacks due now">{due.length}</span>}
        </Link>
        <Link to="/dashboard" className={nav} activeProps={active}>Team</Link>
        <Link to="/do-not-call" className={nav} activeProps={active}>Do Not Call</Link>
        {hasRole(me.role, 'manager') && <Link to="/campaigns/manage" className={nav} activeProps={active}>Manage campaigns</Link>}
        {hasRole(me.role, 'manager') && <Link to="/import" className={nav} activeProps={active}>Import a file</Link>}
        {hasRole(me.role, 'admin') && <Link to="/settings" className={nav} activeProps={active}>Settings</Link>}
      </nav>
      <nav className="mt-auto flex flex-col gap-1">
        <MyTries tries={me.maxTries} />
        <button className={`${nav} cursor-pointer`} onClick={() => openDrawer()}>CTM phone</button>
      </nav>
      <div className="mt-2.5 flex items-center gap-2 border-t border-white/10 px-2 pt-3">
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{me.name}</div>
          <div className="text-[11.5px] text-white/65 capitalize">{me.role}</div>
        </div>
        <button className="cursor-pointer rounded-md px-2 py-1 text-white/80 hover:bg-white/10" onClick={signOut}>Sign out</button>
      </div>
    </aside>
  );
}

export function AppLayout() {
  const [title, setTitle] = useState('');
  return (
    <ToastProvider>
      <PhoneProvider>
        <TitleContext.Provider value={setTitle}>
          <div className="grid h-screen grid-cols-[232px_minmax(0,1fr)]">
            <Sidebar />
            <main className="my-2.5 grid min-h-0 min-w-0 grid-rows-[56px_minmax(0,1fr)] rounded-l-[20px] bg-canvas">
              <header className="flex items-center gap-4 pr-5 pl-6">
                <h1 className="truncate text-[15px] font-semibold">{title}</h1>
                <Kpis />
                <PhoneStatus />
              </header>
              <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_330px] gap-4 pr-[18px] pb-[18px] pl-[22px] max-[1400px]:grid-cols-[minmax(0,1fr)_300px] max-[1400px]:gap-3">
                <div className="min-h-0 min-w-0"><Outlet /></div>
                <div className="flex min-h-0 flex-col gap-4"><Softphone /><Activity /></div>
              </div>
            </main>
          </div>
          <OutcomeSheet />
        </TitleContext.Provider>
      </PhoneProvider>
    </ToastProvider>
  );
}
