import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams } from '@tanstack/react-router';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { hasRole } from '@npd/shared';
import { Icon, Mark, type IconName } from '../components/Icon';
import { api } from '../lib/api';
import { initials } from '../lib/format';
import { callbacksQuery, campaignsQuery, statsQuery } from '../lib/queries';
import { meQuery } from '../lib/session';
import { Activity } from './Activity';
import { OutcomeSheet } from './OutcomeSheet';
import { PhoneProvider, useDialerState, usePhone, usePhoneState } from './PhoneProvider';
import { Softphone } from './Softphone';
import { ToastProvider, useToast } from './toast';

interface Heading {
  title: string;
  /** Makes the title a link back to this campaign, or to Home when empty. */
  back?: string;
}
const TitleContext = createContext<(heading: Heading) => void>(() => {});
export function useTitle(title: string, back?: string) {
  const set = useContext(TitleContext);
  useEffect(() => set({ title, back }), [set, title, back]);
}

const nav = 'flex h-11 items-center gap-3.5 rounded-2xl px-3.5 font-medium text-white/85 transition hover:bg-white/6 hover:text-white';
const active = { className: 'bg-white/10 text-white' };
const backLink = 'flex min-w-0 items-center gap-3 text-[14.5px] font-medium hover:text-accent';
const rule = <hr className="mx-3 my-2.5 border-white/15" />;

/** Only while the phone isn't working: the phone itself shows the agent's status. */
function PhoneProblem() {
  const state = usePhoneState((s) => s.value);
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
  if (state !== 'denied' && state !== 'starting') return null;
  const bad = state === 'denied' || slow;
  return (
    <div className="flex h-9 items-center gap-2 rounded-full bg-white px-3.5 text-[12.5px] font-medium text-ink-2 shadow-soft"
      title={bad ? (micBlocked ? 'Click the icon left of the address bar and set Microphone to Allow.' : 'Open CTM phone in the menu: it says what it is waiting for.') : undefined}>
      <span className={`size-2 rounded-full ${bad ? 'bg-bad' : 'bg-ink-3'}`} />
      {state === 'denied' ? 'Phone login refused' : !slow ? 'Phone starting…' : micBlocked ? 'Allow the microphone, then reload' : 'Phone did not start'}
    </div>
  );
}

/** On any other page while dialing or talking: back to the campaign, or to the client on the phone. */
function BackToWork() {
  const { dialerCampaign } = usePhone();
  const { id, phone } = useParams({ strict: false });
  const campaign = useQuery(campaignsQuery).data?.find((c) => c.id === dialerCampaign);
  const started = useDialerState((s) => !s.matches('idle') && !s.matches('finished'));
  const dialerCall = useDialerState((s) => s.matches('calling') || s.matches('movingOn'));
  const talkingTo = usePhoneState((s) => (s.matches('dialing') || s.matches('answering') || s.matches('live') ? s.context.number : ''));
  const look = 'btn max-w-[260px] min-w-0 shrink-0';
  if (talkingTo && !dialerCall) {
    return phone === talkingTo ? null : <Link to="/clients/$phone" params={{ phone: talkingTo }} className={look}><Icon name="back" className="size-4" />Back to your call</Link>;
  }
  // A client's page already has this link as its title.
  if (!started || !campaign || id === campaign.id || phone) return null;
  return <Link to="/campaigns/$id" params={{ id: campaign.id }} className={look}><Icon name="back" className="size-4" /><span className="truncate">Back to {campaign.name}</span></Link>;
}

function Kpis() {
  const s = useQuery(statsQuery).data ?? { dials: 0, answered: 0, talkSeconds: 0 };
  const kpi = (icon: IconName | null, value: string | number, label: string) => (
    <span className="flex items-center gap-2.5 px-4 whitespace-nowrap text-ink-2">{icon && <Icon name={icon} className="size-[18px] text-ink max-[1400px]:hidden" />}<span><b className="mr-1 font-mono text-[14.5px] font-semibold text-ink">{value}</b>{label}</span></span>
  );
  return (
    <div className="ml-auto flex items-center divide-x divide-line" title="You, today">
      {kpi('phone', s.dials, 'dials')}{kpi('check', s.answered, 'answered')}
      {kpi(null, s.dials ? `${((100 * s.answered) / s.dials).toFixed(1)}%` : '0%', 'contact rate')}
      {kpi('clock', Math.round(s.talkSeconds / 60), 'talk min')}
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
    <aside className="flex min-h-0 flex-col overflow-y-auto bg-navy-2 px-3 pt-5 pb-4 text-[14px] text-white">
      <Link to="/" className="flex items-center gap-3.5 px-2.5 pb-6 text-[15.5px] font-semibold tracking-[-0.01em]"><Mark />North Point Dialer</Link>
      <nav className="flex flex-col gap-1">
        <Link to="/" className={nav} activeProps={active} activeOptions={{ exact: true }}><Icon name="home" />Home</Link>
        <div className={`${nav} relative has-[select:open]:bg-white/10 ${openCampaign ? active.className : ''}`}>
          <Icon name="horn" /><span className="flex-1 truncate">{campaigns.find((c) => c.id === openCampaign)?.name ?? 'Campaigns'}</span><Icon name="down" className="size-4" />
          <select aria-label="Campaign" className="menu-over" value={openCampaign ?? ''}
            onChange={(e) => e.target.value && navigate({ to: '/campaigns/$id', params: { id: e.target.value } })}>
            <option value="" hidden>Campaigns</option>
            {campaigns.filter((c) => !c.archived).map((c) => <option key={c.id} value={c.id} className="text-ink">{c.name}</option>)}
          </select>
        </div>
        <Link to="/callbacks" className={nav} activeProps={active}><Icon name="clock" />Callbacks
          {due.length > 0 && <span className="ml-auto rounded-full bg-[#3b6cc4] px-2 font-mono text-[12px] font-semibold text-white" title="Callbacks due now">{due.length}</span>}
        </Link>
        <Link to="/dashboard" className={nav} activeProps={active}><Icon name="people" />Team</Link>
        <Link to="/tracking" className={nav} activeProps={active}><Icon name="check" />Tracking</Link>
        <Link to="/do-not-call" className={nav} activeProps={active}><Icon name="block" />Do Not Call</Link>
        {rule}
        {hasRole(me.role, 'manager') && <Link to="/campaigns/manage" className={nav} activeProps={active}><Icon name="chart" />Manage campaigns</Link>}
        {hasRole(me.role, 'manager') && <Link to="/import" className={nav} activeProps={active}><Icon name="upload" />Import a file</Link>}
        <Link to="/settings" className={nav} activeProps={active}><Icon name="gear" />Settings</Link>
      </nav>
      <nav className="mt-auto flex flex-col gap-1">
        <button className={`${nav} cursor-pointer`} onClick={() => openDrawer()}><Icon name="phone" />CTM phone</button>
      </nav>
      {rule}
      <div className="flex items-center gap-3 px-1.5 pt-1">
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
  const [{ title, back }, setTitle] = useState<Heading>({ title: '' });
  return (
    <ToastProvider>
      <PhoneProvider>
        <TitleContext.Provider value={setTitle}>
          <div className="grid h-screen grid-cols-[232px_minmax(0,1fr)] overflow-hidden">
            <Sidebar />
            <main className="grid min-h-0 min-w-0 grid-rows-[72px_minmax(0,1fr)]">
              <header className="flex items-center gap-4 pr-5 pl-6">
                {back === undefined ? <h1 className="truncate text-[19px] font-semibold tracking-[-0.015em]">{title}</h1>
                  : back ? <Link to="/campaigns/$id" params={{ id: back }} className={backLink}><Icon name="back" className="size-5" /><span className="truncate">{title}</span></Link>
                  : <Link to="/" className={backLink}><Icon name="back" className="size-5" />{title}</Link>}
                <BackToWork />
                <Kpis />
                <PhoneProblem />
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
