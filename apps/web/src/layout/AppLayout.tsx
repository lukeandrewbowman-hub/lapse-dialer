import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, Outlet, useParams, useRouterState } from '@tanstack/react-router';
import { formatPhone } from '@npd/shared';
import { createContext, useContext, useEffect, useState } from 'react';
import { Icon, Mark, type IconName } from '../components/Icon';
import { iconOf, pluralOf } from '../components/Wins';
import { api } from '../lib/api';
import { initials } from '../lib/format';
import { useNow } from '../lib/now';
import { callbacksQuery, campaignsQuery, outcomesQuery, statsQuery } from '../lib/queries';
import { meQuery } from '../lib/session';
import { isDark, setDark } from '../lib/theme';
import { OutcomeSheet } from './OutcomeSheet';
import { PhoneProvider, useDialerState, usePhone, usePhoneState } from './PhoneProvider';
import { Reminders } from './Reminders';
import { Softphone } from './Softphone';
import { ToastProvider } from './toast';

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
const small = 'grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg text-white/70 hover:bg-white/10 hover:text-white';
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
    <div className="flex h-9 items-center gap-2 rounded-full bg-card px-3.5 text-[12.5px] font-medium text-ink-2 shadow-soft"
      title={bad ? (micBlocked ? 'Click the icon left of the address bar and set Microphone to Allow.' : 'Open CTM phone, above the dial pad: it says what it is waiting for.') : undefined}>
      <span className={`size-2 rounded-full ${bad ? 'bg-bad' : 'bg-ink-3'}`} />
      {state === 'denied' ? 'Phone login refused' : !slow ? 'Phone starting…' : micBlocked ? 'Allow the microphone, then reload' : 'Phone did not start'}
    </div>
  );
}

/** Where the agent was last working: a campaign they opened, or someone they called. Kept for this tab. */
type Work = { campaignId: string } | { phone: string; name: string };
const WORK = 'npd.lastWork';
const savedWork = (): Work | null => { try { return JSON.parse(sessionStorage.getItem(WORK) ?? 'null') as Work | null; } catch { return null; } };

/** On any other page: back to the call, the campaign being dialed, or wherever the agent was last working. */
function BackToWork() {
  const { dialerCampaign, onScreen } = usePhone();
  const { phone } = useParams({ strict: false });
  const path = useRouterState({ select: (s) => s.location.pathname });
  const onCampaign = /^\/campaigns\/([^/]+)$/.exec(path)?.[1];
  const campaigns = useQuery(campaignsQuery).data;
  const started = useDialerState((s) => !s.matches('idle') && !s.matches('finished'));
  const dialerCall = useDialerState((s) => s.matches('calling') || s.matches('movingOn'));
  const talkingTo = usePhoneState((s) => (s.matches('dialing') || s.matches('answering') || s.matches('live') ? s.context.number : ''));
  const [work, setWork] = useState(savedWork);
  const remember = (w: Work) => { sessionStorage.setItem(WORK, JSON.stringify(w)); setWork(w); };
  useEffect(() => { if (onCampaign) remember({ campaignId: onCampaign }); }, [onCampaign]);
  useEffect(() => {
    if (talkingTo) remember({ phone: talkingTo, name: onScreen?.phone === talkingTo ? onScreen.name : '' });
  }, [talkingTo, onScreen]);
  const look = 'btn max-w-[260px] min-w-0 shrink-0';
  const back = (text: string) => <><Icon name="back" className="size-4" /><span className="truncate">{text}</span></>;
  const toCampaign = (id: string) => {
    const campaign = campaigns?.find((c) => c.id === id);
    // A client's page already has this link as its title.
    if (!campaign || onCampaign === id || phone) return null;
    return <Link to="/campaigns/$id" params={{ id }} className={look}>{back(`Back to ${campaign.name}`)}</Link>;
  };
  if (talkingTo && !dialerCall) {
    return onScreen?.phone === talkingTo ? null : <Link to="/clients/$phone" params={{ phone: talkingTo }} className={look}>{back('Back to your call')}</Link>;
  }
  if (started && dialerCampaign) return toCampaign(dialerCampaign);
  if (!work) return null;
  if ('campaignId' in work) return toCampaign(work.campaignId);
  if (phone === work.phone) return null;
  return <Link to="/clients/$phone" params={{ phone: work.phone }} className={look}>{back(`Back to ${work.name || formatPhone(work.phone)}`)}</Link>;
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

function Sidebar() {
  const me = useSuspenseQuery(meQuery).data!;
  const tracked = (useQuery(outcomesQuery).data ?? []).filter((o) => o.tracked);
  const [dark, redraw] = useState(isDark);
  const now = useNow();
  const due = (useQuery(callbacksQuery).data ?? []).filter((c) => new Date(c.at) <= now);
  const client = useQueryClient();
  async function signOut() {
    await api('/auth/sign-out', { method: 'POST', body: {} });
    client.clear();
    // A full reload also drops CTM's phone.
    window.location.assign('/login');
  }
  return (
    <aside className="flex min-h-0 flex-col overflow-y-auto bg-navy-2 px-3 pt-5 pb-4 text-[14px] text-white">
      <Link to="/" className="flex items-center gap-3 px-1.5 pb-6 text-[15px] font-semibold tracking-[-0.015em] whitespace-nowrap"><Mark />North Point Insurance</Link>
      <nav className="flex flex-col gap-1">
        <Link to="/" className={nav} activeProps={active} activeOptions={{ exact: true }}><Icon name="home" />Home</Link>
        <Link to="/campaigns" className={nav} activeProps={active}><Icon name="horn" />Campaigns</Link>
        <Link to="/callbacks" className={nav} activeProps={active}><Icon name="clock" />Callbacks
          {due.length > 0 && <span className="ml-auto rounded-full bg-[#d03535] px-2 font-mono text-[12px] font-semibold text-white" title="Callbacks past due">{due.length}</span>}
        </Link>
        <Link to="/dashboard" className={nav} activeProps={active}><Icon name="people" />Team</Link>
        <Link to="/deals" className={nav} activeProps={active}><Icon name="trophy" />Deals</Link>
        {tracked.map((o, i) => <Link key={o.id} to="/results/$id" params={{ id: o.id }} className={nav} activeProps={active}><Icon name={iconOf(i)} />{pluralOf(o.name)}</Link>)}
        <Link to="/do-not-call" className={nav} activeProps={active}><Icon name="block" />Do Not Call</Link>
      </nav>
      <div className="mt-auto" />
      {rule}
      <div className="-mr-1 flex items-center pt-1">
        <Link to="/settings" aria-label={`${me.name}, settings`} title="Your settings" className="flex min-w-0 flex-1 items-center gap-2 rounded-xl p-1 text-[13px] hover:bg-white/8" activeProps={active}>
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-white/14 text-[12px] font-semibold">{initials(me.name)}</span>
          <span className="min-w-0"><span className="block truncate font-semibold">{me.name}</span><span className="block text-[11.5px] text-white/65 capitalize">{me.role}</span></span>
        </Link>
        <button className={small} aria-label={dark ? 'Light mode' : 'Dark mode'} title={dark ? 'Light mode' : 'Dark mode'} onClick={() => { setDark(!dark); redraw(!dark); }}><Icon name={dark ? 'sun' : 'moon'} /></button>
        <button className={small} aria-label="Sign out" title="Sign out" onClick={signOut}><Icon name="exit" /></button>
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
                <div className="flex min-h-0 flex-col gap-4"><Softphone /></div>
              </div>
            </main>
          </div>
          <Reminders />
          <OutcomeSheet />
        </TitleContext.Provider>
      </PhoneProvider>
    </ToastProvider>
  );
}
