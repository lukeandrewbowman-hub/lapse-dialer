/**
 * Mounted once for the whole signed-in session: CTM's hidden phone, the phone machine and the dialer machine.
 * Changing pages never touches them, so a call keeps going while the agent moves around.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useSelector } from '@xstate/react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createActor, fromPromise, type ActorRefFrom, type SnapshotFrom } from 'xstate';
import { ASK_AFTER_SECONDS, type ChosenPolicy, type EndCallResult, type NextResult, type OutcomeResult, type StartCallResult, type Target } from '@npd/shared';
import { api } from '../lib/api';
import { myTimeZone } from '../lib/format';
import { clientQuery, tldQuery, voicemailQuery } from '../lib/queries';
import { meQuery } from '../lib/session';
import { CtmPhone, isAway, isOnline, loadCtmScript } from '../phone/ctm';
import { dialerMachine, listens } from '../phone/dialerMachine';
import { Ear } from '../phone/ear';
import { dialSoundFor, dialVolume, Hum } from '../phone/hum';
import { phoneMachine } from '../phone/phoneMachine';
import { useToast } from './toast';

type PhoneActor = ActorRefFrom<typeof phoneMachine>;
type DialerActor = ActorRefFrom<typeof dialerMachine>;

/** Without `entryId`, the outcome goes wherever the client is listed. */
export type Listed = Pick<Target, 'name' | 'phone' | 'timezone'> & {
  entryId?: string;
  /** Corrects an outcome already saved, on this tracked result or call. */
  edit?: { id: string; outcomeId: string | null; userId: string | null; payments: string[]; nextDraft: string | null; policies: ChosenPolicy[] };
  /** A result added by hand, with this outcome picked. */
  pick?: string;
  onSaved?(action: OutcomeResult['action']): void;
};

interface OnScreen {
  name: string;
  phone: string;
}

interface PhoneKit {
  phone: PhoneActor;
  ctm: CtmPhone | null;
  dialer: DialerActor;
  dialerCampaign: string | null;
  /** Points the dialer at a campaign. False while it is busy with another one. */
  useCampaign(campaignId: string): boolean;
  /** Asks to share the tab's sound, so that voicemails can be recognized. Call it from a click. */
  hearCalls(): Promise<void>;
  /** A call from the dial pad, outside the dialer. Opens that number's file. */
  callNumber(number: string): Promise<void>;
  hangUp(): boolean;
  openDrawer(why?: string): void;
  /** The client whose page is open: Call rings them. */
  onScreen: OnScreen | null;
  setOnScreen(client: OnScreen | null): void;
  /** The CTM number this agent calls from; empty for their CTM default. Remembered on this computer. */
  callerId: string;
  setCallerId(id: string): void;
  /** Changes the agent's CTM status, and keeps it when CTM changes it back. */
  setStatus(status: string): void;
  /** The client whose outcome is being set outside the dialer. */
  outcomeFor: Listed | null;
  setOutcomeFor(client: Listed | null): void;
  /** Reloads the queue, stats and activity. */
  refresh(): void;
}

const PhoneContext = createContext<PhoneKit | null>(null);
export function usePhone() {
  const kit = useContext(PhoneContext);
  if (!kit) throw new Error('usePhone outside PhoneProvider');
  return kit;
}

export const dialerBusy = (s: SnapshotFrom<typeof dialerMachine>) => !(s.matches('idle') || s.matches('paused') || s.matches('finished'));

const CHECK = 'Press the blue button to start the phone';

export function PhoneProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const element = useRef<HTMLElement>(null);
  const [ctm, setCtm] = useState<CtmPhone | null>(null);
  const [drawer, setDrawer] = useState<{ open: boolean; why: string }>({ open: false, why: '' });
  const openDrawer = useCallback((why = '') => setDrawer({ open: true, why }), []);
  const [checking, setChecking] = useState(true);
  const checkingRef = useRef(checking);
  checkingRef.current = checking;
  const navigate = useNavigate();
  const [outcomeFor, setOutcomeFor] = useState<Listed | null>(null);
  const [onScreen, setOnScreen] = useState<OnScreen | null>(null);
  const onScreenRef = useRef(onScreen);
  onScreenRef.current = onScreen;
  const [callerId, setCallerId] = useState(() => localStorage.getItem('npd.callerId') ?? '');
  useEffect(() => localStorage.setItem('npd.callerId', callerId), [callerId]);
  const callerIdRef = useRef(callerId);
  callerIdRef.current = callerId;
  const ctmRef = useRef<CtmPhone | null>(null);
  ctmRef.current = ctm;

  const phone = useMemo(() => createActor(phoneMachine).start(), []);
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const campaignRef = useRef(campaignId);
  campaignRef.current = campaignId;

  const refresh = useCallback(() => {
    for (const key of ['entries', 'stats', 'activity', 'campaigns', 'client', 'dashboard', 'callbacks', 'parked', 'tracker']) void queryClient.invalidateQueries({ queryKey: [key] });
  }, [queryClient]);

  /** False when CTM's phone can't hang up from here. */
  const hangUp = useCallback(() => {
    phone.send({ type: 'HANGUP' });
    return !!ctmRef.current?.hangup();
  }, [phone]);

  const dialer = useMemo(() => {
    const logic = dialerMachine.provide({
      actors: {
        take: fromPromise(async ({ input }) => {
          const { beforeEntryId, ...rest } = input;
          const path = `/campaigns/${campaignRef.current}/${beforeEntryId ? 'prev' : 'next'}`;
          return api<NextResult>(path, { method: 'POST', body: beforeEntryId ? { beforeEntryId } : { ...rest, timeZone: myTimeZone() } });
        }),
        startCall: fromPromise(({ input }) => api<StartCallResult>('/calls', { method: 'POST', body: { source: 'dialer', entryId: input.entryId, timeZone: myTimeZone() } })),
        endCall: fromPromise(({ input }) => api<EndCallResult>(`/calls/${input.callId}`, { method: 'PATCH', body: { talkSeconds: input.talkSeconds, movedOn: input.movedOn, ask: input.ask, voicemail: input.voicemail } })),
        saveOutcome: fromPromise(({ input }) => api<OutcomeResult>(`/calls/${input.callId}/outcome`, { method: 'POST', body: input.outcome })),
        release: fromPromise(async ({ input }) => void (await api(`/entries/${input}/release`, { method: 'POST', body: {} }))),
      },
      actions: {
        dial: (_, { number }) => {
          phone.send({ type: 'DIAL', number });
          if (!ctmRef.current?.call(number, callerIdRef.current)) openDrawer('Dial here: the phone did not accept the number');
        },
        hangup: () => void hangUp(),
        cancelDial: () => void (phone.getSnapshot().matches('dialing') && hangUp()),
      },
    });
    return createActor(logic).start();
    // A new dialer for each campaign.
  }, [campaignId, phone, openDrawer, hangUp]);
  useEffect(() => () => void dialer.stop(), [dialer]);
  const dialerRef = useRef(dialer);
  dialerRef.current = dialer;

  const useCampaign = useCallback(
    (id: string) => {
      if (id === campaignRef.current) return true;
      if (campaignRef.current && dialerBusy(dialer.getSnapshot())) return false;
      setCampaignId(id);
      return true;
    },
    [dialer],
  );

  // Phone events drive the dialer: a call ending, an inbound ring, the agent stepping away.
  const otherCall = useRef<Promise<string | null> | null>(null);
  const tookCall = useRef(false);
  const deadDials = useRef(0);
  useEffect(() => {
    let previous = phone.getSnapshot();
    const sub = phone.subscribe((snap) => {
      const was = previous;
      previous = snap;
      if (snap.value === was.value && snap.context.status === was.context.status) return;
      if (snap.matches('live')) deadDials.current = 0;
      if (snap.matches('ringing') && !was.matches('ringing')) {
        tookCall.current = false;
        dialer.send({ type: 'INBOUND' });
        toast('Incoming call');
      }
      // Answered: log the call and open the caller's file.
      if (snap.matches('live') && !was.matches('live') && snap.context.direction === 'in' && snap.context.number) {
        const number = snap.context.number;
        tookCall.current = true;
        otherCall.current = api<StartCallResult>('/calls', { method: 'POST', body: { source: 'inbound', phone: number } })
          .then((r) => (r.ok ? r.callId : null))
          .catch(() => null);
        void navigate({ to: '/clients/$phone', params: { phone: number } });
      }
      if (snap.matches('ready') && (was.matches('dialing') || was.matches('live') || was.matches('ringing') || was.matches('answering'))) {
        const talkSeconds = snap.context.lastTalkSeconds;
        // A phone that really is offline would use up every client's tries.
        const d = dialer.getSnapshot();
        if (was.matches('dialing') && d.matches('calling') && d.context.running && /offline|not.?ready/i.test(snap.context.status) && ++deadDials.current >= 3) {
          deadDials.current = 0;
          dialer.send({ type: 'PAUSE' });
          toast("CTM's phone is offline and calls aren't connecting. Close any other CTM phone, then reload this page.");
        }
        dialer.send({ type: 'CALL_ENDED', talkSeconds });
        void otherCall.current?.then((id) => id && api(`/calls/${id}`, { method: 'PATCH', body: { talkSeconds } })).catch(() => {}).finally(refresh);
        // The dialer asks after its own calls. Any other long one is worth an outcome too.
        const number = was.context.number;
        if (otherCall.current && number && talkSeconds >= ASK_AFTER_SECONDS) {
          const tld = queryClient.getQueryData(tldQuery(number).queryKey);
          const name = (tld?.state === 'found' && tld.client.name) || queryClient.getQueryData(clientQuery(number).queryKey)?.client?.name || '';
          setOutcomeFor({ name, phone: number, timezone: null });
        }
        otherCall.current = null;
        refresh();
      }
      // Only the agent's own choice. CTM also reports Busy or Offline by itself, even in the middle of dialing.
      const stepped = isAway(snap.context.status) && !!kept.current.status;
      const { running, interrupted } = dialer.getSnapshot().context;
      if (snap.context.status !== was.context.status && stepped && (running || interrupted)) {
        dialer.send({ type: 'PAUSE' });
        toast(`You set yourself ${snap.context.status.toLowerCase()}: dialing paused`);
      }
    });
    return () => sub.unsubscribe();
  }, [phone, dialer, toast, refresh, navigate, queryClient]);

  // An incoming call only interrupts the dialer: once it is over, and its outcome box is closed, dialing continues.
  const phoneReady = useSelector(phone, (s) => s.matches('ready'));
  const interrupted = useSelector(dialer, (s) => s.matches('paused') && s.context.interrupted);
  useEffect(() => {
    if (!interrupted || !phoneReady || outcomeFor) return;
    const t = setTimeout(() => {
      // Answering opened the caller's file.
      if (tookCall.current && campaignRef.current) void navigate({ to: '/campaigns/$id', params: { id: campaignRef.current } });
      dialer.send({ type: 'RESUME' });
    }, 5000);
    return () => clearTimeout(t);
  }, [interrupted, phoneReady, outcomeFor, dialer, navigate]);

  // The dialer hangs up on voicemail before the last try.
  const ear = useMemo(() => new Ear(), []);
  useEffect(() => () => ear.close(), [ear]);
  const detects = useQuery(voicemailQuery).data?.on;
  const warned = useRef(false);
  const hearCalls = useCallback(async () => {
    if (!detects || (await ear.open()) || warned.current) return;
    warned.current = true;
    toast('Voicemail detection is off. To turn it on, reload the page and share this tab with its sound.');
  }, [detects, ear, toast]);
  const onLine = useSelector(phone, (s) => s.matches('live'));
  const neverVoicemail = useQuery(meQuery).data?.voicemail === 'never';
  const listening = useSelector(dialer, (s) => (s.matches('calling') && listens(s.context) ? s.context.callId : null));
  useEffect(() => {
    if (onLine && listening) return ear.listen((said, who) => dialer.send({ type: 'HEARD', said, who, never: neverVoicemail }));
  }, [onLine, listening, ear, dialer, neverVoicemail]);

  // A soft sound while an outgoing call rings, for the calls the agent chose in My settings. CTM reports a call started
  // while it still rings, so with the tab shared the sound lasts until a voice or recording is heard; without it, until CTM says the call started.
  const hum = useMemo(() => new Hum(), []);
  useEffect(() => () => hum.close(), [hum]);
  const stage = useSelector(phone, (s) => (s.matches('dialing') ? 'dialing' : s.matches('live') && s.context.direction === 'out' ? 'live' : ''));
  const kind = useSelector(dialer, (s) => (!s.matches('calling') ? 'single' : s.context.markedAnswered ? 'answered' : 'dialer'));
  const [voiceHeard, setVoiceHeard] = useState(false);
  useEffect(() => {
    if (!stage) return setVoiceHeard(false);
    return ear.onVoice(() => setVoiceHeard(true));
  }, [stage, ear]);
  const wanted = dialSoundFor();
  const humming = !!stage && !voiceHeard && (stage === 'dialing' || ear.hears) && kind !== 'answered' && (wanted === 'both' || wanted === kind);
  useEffect(() => {
    if (stage) console.info('[dial sound]', humming ? 'on' : 'off', { stage, kind, voiceHeard, tabShared: ear.hears, wanted });
  }, [stage, kind, voiceHeard, humming, ear, wanted]);
  useEffect(() => {
    if (!humming) return;
    hum.start(dialVolume());
    // Nobody rings for long: a silent pickup still ends it.
    const quiet = setTimeout(() => hum.stop(), 45_000);
    return () => {
      clearTimeout(quiet);
      hum.stop();
    };
  }, [humming, hum]);

  // Keep the queue and stats current as the dialer moves.
  useEffect(() => {
    let last = dialer.getSnapshot().value;
    const sub = dialer.subscribe((snap) => {
      if (snap.value !== last && (snap.matches('calling') || snap.matches('wrapUp') || snap.matches('paused'))) refresh();
      last = snap.value;
    });
    return () => sub.unsubscribe();
  }, [dialer, refresh]);

  // CTM's phone can go back online by itself: when the agent is also signed in to CTM somewhere else, or when the
  // team's settings don't allow Offline. So the status picked in the softphone is set again until it sticks.
  const kept = useRef({ status: '', at: 0, tries: 0, waiting: false });
  const setStatus = useCallback((status: string) => {
    kept.current = { status: isOnline(status) ? '' : status, at: Date.now(), tries: 0, waiting: false };
    ctmRef.current?.setStatus(status);
  }, []);
  const drawerOpen = useRef(false);
  drawerOpen.current = drawer.open;
  /** True when CTM's change to online was not the agent's doing and is being undone. */
  const undoOnline = useCallback(() => {
    const k = kept.current;
    if (!k.status) return false;
    const since = Date.now() - k.at;
    if (drawerOpen.current && since > 5000) {
      k.status = ''; // they picked Ready in CTM's own panel
      return false;
    }
    if (k.waiting) return true;
    if (since > 30_000) k.tries = 0;
    k.at = Date.now();
    if (++k.tries <= 3) {
      k.waiting = true;
      setTimeout(() => {
        k.waiting = false;
        if (kept.current === k && k.status) ctmRef.current?.setStatus(k.status);
      }, 1200);
      return true;
    }
    const other = /offline/i.test(k.status) && ctmRef.current?.statusList().find((s) => !isOnline(s) && !/offline/i.test(s));
    if (other) {
      setStatus(other);
      toast(`CTM doesn't allow Offline for your team, so you are on ${other}`);
      return true;
    }
    k.status = '';
    toast('CTM keeps putting you back online. Close any other CTM phone you have open.');
    return false;
  }, [setStatus, toast]);

  // Start CTM's phone and listen to it.
  useEffect(() => {
    let stop = () => {};
    let cancelled = false;
    let late: ReturnType<typeof setTimeout> | undefined;
    const askForCheck = () => {
      setChecking(true);
      openDrawer(CHECK);
    };
    void loadCtmScript().then(() => {
      if (cancelled || !element.current) return;
      const adapter = new CtmPhone(element.current as HTMLElement & Record<string, unknown>);
      stop = adapter.listen((event) => {
        // When the agent is Away or Offline, signing the phone in again would flip them back online.
        const dialing = dialerRef.current.getSnapshot().context.running;
        if (event.type === 'CTM.TOKEN_NEEDED' && !kept.current.status && (dialing || !isAway(phone.getSnapshot().context.status))) adapter.signIn();
        if (event.type === 'CTM.STATUS') {
          if (isOnline(event.status) && undoOnline()) return;
          // Picked in CTM's own panel: keep that too. The station check and calls change the status by themselves.
          const wasOnline = isOnline(phone.getSnapshot().context.status);
          const picked = drawerOpen.current && !checkingRef.current && phone.getSnapshot().matches('ready');
          if (picked && isAway(event.status) && (wasOnline || kept.current.status)) kept.current = { status: event.status, at: Date.now(), tries: kept.current.tries, waiting: false };
        }
        if (event.type === 'CTM.CHECK' && event.needed) askForCheck();
        if (event.type === 'CTM.READY' || (event.type === 'CTM.CHECK' && !event.needed)) {
          setChecking(false);
          setDrawer((d) => (d.why === CHECK ? { open: false, why: '' } : d));
        }
        if (event.type === 'CTM.INCOMING' && !adapter.has('answer')) openDrawer('Press Answer here');
        if (event.type === 'CTM.START' && phone.getSnapshot().context.direction === 'in') setDrawer((d) => ({ ...d, open: false }));
        phone.send(event);
        // Paused or moved on before CTM had started the call, when there was nothing to hang up yet.
        const d = dialerRef.current.getSnapshot();
        if ((event.type === 'CTM.CONNECTING' || event.type === 'CTM.START') && d.matches('movingOn')) hangUp();
        if (event.type === 'CTM.CONNECTING' && d.matches('calling') && !d.context.running && phone.getSnapshot().matches('dialing')) hangUp();
      });
      setCtm(adapter);
      // The only sign-in: with CTM's own `auto` as well, the second one reloaded the phone while it was connecting.
      adapter.signIn();
      adapter.autoLaunch();
      // CTM can announce the check before its panel is listening.
      late = setTimeout(() => phone.getSnapshot().matches('starting') && askForCheck(), 12_000);
    });
    return () => {
      cancelled = true;
      clearTimeout(late);
      stop();
    };
  }, [phone, openDrawer, undoOnline, hangUp]);

  const callNumber = useCallback(
    async (number: string) => {
      if (!phone.getSnapshot().matches('ready')) return toast("The phone isn't ready yet");
      if (dialerBusy(dialer.getSnapshot())) return toast('Pause dialing first');
      // The dialing sound needs to hear the tab to know when someone picks up. Asked once, while the click still counts.
      if (dialSoundFor() === 'both' || dialSoundFor() === 'single') void ear.open();
      if (onScreenRef.current?.phone !== number) void navigate({ to: '/clients/$phone', params: { phone: number } });
      const started = await api<StartCallResult>('/calls', { method: 'POST', body: { source: 'softphone', phone: number } }).catch((e: Error) => {
        toast(e.message);
        return null;
      });
      if (!started) return;
      if (!started.ok) return toast(started.message);
      otherCall.current = Promise.resolve(started.callId);
      phone.send({ type: 'DIAL', number });
      if (!ctm?.call(number, callerIdRef.current)) openDrawer('Dial here: the phone did not accept the number');
    },
    [phone, dialer, ctm, toast, openDrawer, navigate, ear],
  );

  const kit: PhoneKit = { phone, ctm, dialer, dialerCampaign: campaignId, useCampaign, hearCalls, callNumber, hangUp, openDrawer, onScreen, setOnScreen, callerId, setCallerId, setStatus, outcomeFor, setOutcomeFor, refresh };

  return (
    <PhoneContext.Provider value={kit}>
      {children}
      <div
        aria-hidden={!drawer.open}
        className={`fixed top-0 right-0 z-40 flex h-full w-[380px] flex-col bg-card transition-transform ${drawer.open ? 'shadow-2xl' : 'translate-x-full'}`}
      >
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <b>CTM phone</b>
          <span className="flex-1 truncate text-ink-2">{drawer.why}</span>
          <button className="btn h-7 px-2" aria-label="Hide CTM phone" onClick={() => setDrawer({ open: false, why: '' })}>✕</button>
        </div>
        {/* CTM adds its own <ctm-device-embed> beside the phone. The check's button is in there, so it goes on top until the phone starts. */}
        <div className={`flex min-h-0 flex-1 flex-col overflow-y-auto bg-white text-black scheme-light *:block *:shrink-0 ${checking ? '[&>ctm-device-embed]:order-first' : ''}`}>
          <ctm-phone-embed ref={element} access="/api/ctm/phone-access" refresh="/api/ctm/phone-access" />
        </div>
      </div>
    </PhoneContext.Provider>
  );
}

/** Tells the softphone whose page this is. */
export function useOnScreen(name: string, phone: string) {
  const { setOnScreen } = usePhone();
  useEffect(() => {
    setOnScreen(phone ? { name, phone } : null);
    return () => setOnScreen(null);
  }, [setOnScreen, name, phone]);
}

export const usePhoneState = <T,>(pick: (s: SnapshotFrom<typeof phoneMachine>) => T) => useSelector(usePhone().phone, pick);
export const useDialerState = <T,>(pick: (s: SnapshotFrom<typeof dialerMachine>) => T) => useSelector(usePhone().dialer, pick);
