import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams } from '@tanstack/react-router';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { hasRole } from '@npd/shared';
import { Icon, Mark } from '../components/Icon';
import { api } from '../lib/api';
import { initials } from '../lib/format';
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

const nav = 'flex h-10 items-center gap-3 rounded-[10px] px-3 font-medium text-white/75 transition hover:bg-white/8 hover:text-white [&>svg]:opacity-80';
const active = { className: 'bg-white/12 text-white shadow-[inset_0_0_0_1px_rgb(255_255_255/0.08)]' };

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
    <div className="flex h-9 items-center gap-2 rounded-full bg-white px-3.5 text-[12.5px] font-medium text-ink-2 shadow-soft" data-testid="phone-status"
      title={tone === 'bad' ? (micBlocked ? 'Click the icon left of the address bar and set Microphone to Allow.' : 'Open CTM phone in the menu: it says what it is waiting for.') : undefined}>
      <span className={`size-2 rounded-full ${tone === 'ok' ? 'bg-good' : tone === 'bad' ? 'bg-bad' : 'bg-ink-3'}`} />{text}
    </div>
  );
}

function Kpis() {
  const s = useQuery(statsQuery).data ?? { dials: 0, answered: 0, talkSeconds: 0 };
  const kpi = (value: string | number, label: string) => (
    <span className="text-[12.5px] text-ink-2"><b className="mr-1.5 font-mono text-[15px] font-semibold text-ink">{value}</b>{label}</span>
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
    <label className={`${nav} cursor-pointer`} title="How many times the dialer calls each client for you before moving on"><Icon name="repeat" /><span className="flex-1">My tries</span>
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
    <aside className="flex min-h-0 flex-col overflow-y-auto bg-linear-to-b from-[#0e3a73] to-navy-2 px-3.5 pt-5 pb-3.5 text-white">
      <Link to="/" className="flex items-center gap-3 px-1.5 pb-6 text-[15.5px] font-semibold tracking-[-0.01em]"><Mark />North Point Dialer</Link>
      <nav className="flex flex-col gap-1">
        <Link to="/" className={nav} activeProps={active} activeOptions={{ exact: true }}><Icon name="home" />Home</Link>
        <div className={`${nav} relative ${openCampaign ? active.className : ''}`}>
          <Icon name="list" />
          <select aria-label="Campaign" className="absolute inset-0 cursor-pointer appearance-none truncate rounded-[10px] bg-transparent pr-9 pl-[42px] outline-none" value={openCampaign ?? ''}
            onChange={(e) => e.target.value && navigate({ to: '/campaigns/$id', params: { id: e.target.value } })}>
            <option value="" className="text-ink">Campaigns</option>
            {campaigns.filter((c) => !c.archived).map((c) => <option key={c.id} value={c.id} className="text-ink">{c.name}</option>)}
          </select>
          <Icon name="down" className="pointer-events-none ml-auto size-4" />
        </div>
        <Link to="/callbacks" className={nav} activeProps={active}><Icon name="clock" />Callbacks
          {due.length > 0 && <span className="ml-auto rounded-full bg-[#f0a63a] px-2 font-mono text-[11.5px] font-semibold text-ink" title="Callbacks due now">{due.length}</span>}
        </Link>
        <Link to="/dashboard" className={nav} activeProps={active}><Icon name="chart" />Team</Link>
        <Link to="/do-not-call" className={nav} activeProps={active}><Icon name="block" />Do Not Call</Link>
        {hasRole(me.role, 'manager') && <Link to="/campaigns/manage" className={nav} activeProps={active}><Icon name="folder" />Manage campaigns</Link>}
        {hasRole(me.role, 'manager') && <Link to="/import" className={nav} activeProps={active}><Icon name="upload" />Import a file</Link>}
        {hasRole(me.role, 'admin') && <Link to="/settings" className={nav} activeProps={active}><Icon name="sliders" />Settings</Link>}
      </nav>
      <nav className="mt-auto flex flex-col gap-1">
        <MyTries tries={me.maxTries} />
        <button className={`${nav} cursor-pointer`} onClick={() => openDrawer()}><Icon name="phone" />CTM phone</button>
      </nav>
      <div className="mt-2.5 flex items-center gap-2.5 border-t border-white/10 px-1.5 pt-3.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white/14 text-[12px] font-semibold">{initials(me.name)}</span>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{me.name}</div>
          <div className="text-[11.5px] text-white/65 capitalize">{me.role}</div>
        </div>
        <button className="grid size-8 cursor-pointer place-items-center rounded-lg text-white/70 hover:bg-white/10 hover:text-white" aria-label="Sign out" title="Sign out" onClick={signOut}><Icon name="exit" /></button>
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
            <main className="my-2.5 grid min-h-0 min-w-0 grid-rows-[64px_minmax(0,1fr)] rounded-l-[20px] bg-canvas">
              <header className="flex items-center gap-4 pr-5 pl-6">
                <h1 className="truncate text-[19px] font-semibold tracking-[-0.015em]">{title}</h1>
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
