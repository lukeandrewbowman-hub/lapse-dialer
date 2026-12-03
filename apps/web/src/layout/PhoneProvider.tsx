/**
 * Mounted once for the whole signed-in session: CTM's hidden phone, the phone machine and the dialer machine.
 * Changing pages never touches them, so a call keeps going while the agent moves around.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useSelector } from '@xstate/react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createActor, fromPromise, type ActorRefFrom, type SnapshotFrom } from 'xstate';
import type { EndCallResult, NextResult, OutcomeResult, StartCallResult } from '@npd/shared';
import { api } from '../lib/api';
import { myTimeZone } from '../lib/format';
import { CtmPhone, isAway, loadCtmScript } from '../phone/ctm';
import { dialerMachine } from '../phone/dialerMachine';
import { phoneMachine } from '../phone/phoneMachine';
import { useToast } from './toast';

type PhoneActor = ActorRefFrom<typeof phoneMachine>;
type DialerActor = ActorRefFrom<typeof dialerMachine>;

interface PhoneKit {
  phone: PhoneActor;
  ctm: CtmPhone | null;
  dialer: DialerActor;
  dialerCampaign: string | null;
  /** Points the dialer at a campaign. False while it is busy with another one. */
  useCampaign(campaignId: string): boolean;
  /** A call from the dial pad, outside the dialer. */
  callNumber(number: string): Promise<void>;
  openDrawer(why?: string): void;
}

const PhoneContext = createContext<PhoneKit | null>(null);
export function usePhone() {
  const kit = useContext(PhoneContext);
  if (!kit) throw new Error('usePhone outside PhoneProvider');
  return kit;
}

export const dialerBusy = (s: SnapshotFrom<typeof dialerMachine>) => !(s.matches('idle') || s.matches('paused') || s.matches('finished'));

export function PhoneProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const element = useRef<HTMLElement>(null);
  const [ctm, setCtm] = useState<CtmPhone | null>(null);
  const [drawer, setDrawer] = useState<{ open: boolean; why: string }>({ open: false, why: '' });
  const openDrawer = useCallback((why = '') => setDrawer({ open: true, why }), []);
  const ctmRef = useRef<CtmPhone | null>(null);
  ctmRef.current = ctm;

  const phone = useMemo(() => createActor(phoneMachine).start(), []);
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const campaignRef = useRef(campaignId);
  campaignRef.current = campaignId;

  const refresh = useCallback(() => {
    for (const key of ['entries', 'stats', 'activity', 'campaigns', 'client']) void queryClient.invalidateQueries({ queryKey: [key] });
  }, [queryClient]);

  const dialer = useMemo(() => {
    const logic = dialerMachine.provide({
      actors: {
        take: fromPromise(async ({ input }) => {
          const { beforeEntryId, ...rest } = input;
          const path = `/campaigns/${campaignRef.current}/${beforeEntryId ? 'prev' : 'next'}`;
          return api<NextResult>(path, { method: 'POST', body: beforeEntryId ? { beforeEntryId } : rest });
        }),
        startCall: fromPromise(({ input }) => api<StartCallResult>('/calls', { method: 'POST', body: { source: 'dialer', entryId: input.entryId, timeZone: myTimeZone() } })),
        endCall: fromPromise(({ input }) => api<EndCallResult>(`/calls/${input.callId}`, { method: 'PATCH', body: { talkSeconds: input.talkSeconds, movedOn: input.movedOn } })),
        saveOutcome: fromPromise(({ input }) => api<OutcomeResult>(`/calls/${input.callId}/outcome`, { method: 'POST', body: input.outcome })),
        release: fromPromise(async ({ input }) => void (await api(`/entries/${input}/release`, { method: 'POST', body: {} }))),
      },
      actions: {
        dial: (_, { number }) => {
          phone.send({ type: 'DIAL', number });
          if (!ctmRef.current?.call(number)) openDrawer('Dial here: the phone did not accept the number');
        },
        hangup: () => void ctmRef.current?.hangup(),
      },
    });
    return createActor(logic).start();
    // A new dialer for each campaign.
  }, [campaignId, phone, openDrawer]);
  useEffect(() => () => void dialer.stop(), [dialer]);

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
  const softCall = useRef<string | null>(null);
  useEffect(() => {
    let previous = phone.getSnapshot();
    const sub = phone.subscribe((snap) => {
      const was = previous;
      previous = snap;
      if (snap.value === was.value && snap.context.status === was.context.status) return;
      if (snap.matches('ringing') && !was.matches('ringing')) {
        dialer.send({ type: 'INBOUND' });
        toast('Incoming call');
      }
      if (snap.matches('ready') && (was.matches('dialing') || was.matches('live') || was.matches('ringing'))) {
        const talkSeconds = snap.context.lastTalkSeconds;
        dialer.send({ type: 'CALL_ENDED', talkSeconds });
        if (softCall.current) {
          void api(`/calls/${softCall.current}`, { method: 'PATCH', body: { talkSeconds } }).finally(refresh);
          softCall.current = null;
        }
        refresh();
      }
      if (snap.context.status !== was.context.status && isAway(snap.context.status) && dialer.getSnapshot().context.running) {
        dialer.send({ type: 'PAUSE' });
        toast(`You set yourself ${snap.context.status.toLowerCase()}: dialing paused`);
      }
    });
    return () => sub.unsubscribe();
  }, [phone, dialer, toast, refresh]);

  // Keep the queue and stats current as the dialer moves.
  useEffect(() => {
    let last = dialer.getSnapshot().value;
    const sub = dialer.subscribe((snap) => {
      if (snap.value !== last && (snap.matches('calling') || snap.matches('wrapUp') || snap.matches('paused'))) refresh();
      last = snap.value;
    });
    return () => sub.unsubscribe();
  }, [dialer, refresh]);

  // Start CTM's phone and listen to it.
  useEffect(() => {
    let stop = () => {};
    let cancelled = false;
    void loadCtmScript().then(() => {
      if (cancelled || !element.current) return;
      const adapter = new CtmPhone(element.current as HTMLElement & Record<string, unknown>);
      stop = adapter.listen((event) => {
        // When the agent is Away or Offline, signing the phone in again would flip them back online.
        if (event.type === 'CTM.TOKEN_NEEDED' && !isAway(phone.getSnapshot().context.status)) adapter.signIn();
        if (event.type === 'CTM.INCOMING' && !adapter.has('answer')) openDrawer('Press Answer here');
        if (event.type === 'CTM.START' && phone.getSnapshot().context.direction === 'in') setDrawer((d) => ({ ...d, open: false }));
        phone.send(event);
      });
      setCtm(adapter);
      adapter.signIn();
      adapter.autoLaunch();
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [phone, openDrawer]);

  const callNumber = useCallback(
    async (number: string) => {
      if (!phone.getSnapshot().matches('ready')) return toast("The phone isn't ready yet");
      if (dialerBusy(dialer.getSnapshot())) return toast('Pause dialing first');
      const started = await api<StartCallResult>('/calls', { method: 'POST', body: { source: 'softphone', phone: number } }).catch((e: Error) => {
        toast(e.message);
        return null;
      });
      if (!started) return;
      if (!started.ok) return toast(started.message);
      softCall.current = started.callId;
      phone.send({ type: 'DIAL', number });
      if (!ctm?.call(number)) openDrawer('Dial here: the phone did not accept the number');
    },
    [phone, dialer, ctm, toast, openDrawer],
  );

  const kit: PhoneKit = { phone, ctm, dialer, dialerCampaign: campaignId, useCampaign, callNumber, openDrawer };

  return (
    <PhoneContext.Provider value={kit}>
      {children}
      <div
        aria-hidden={!drawer.open}
        className={`fixed top-0 right-0 z-40 flex h-full w-[380px] flex-col bg-white shadow-2xl transition-transform ${drawer.open ? '' : 'translate-x-full'}`}
      >
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <b>CTM phone</b>
          <span className="flex-1 truncate text-ink-2">{drawer.why}</span>
          <button className="btn h-7 px-2" aria-label="Hide CTM phone" onClick={() => setDrawer({ open: false, why: '' })}>✕</button>
        </div>
        <div className="min-h-0 flex-1">
          <ctm-phone-embed ref={element} access="/api/ctm/phone-access" refresh="/api/ctm/phone-access" auto="true" />
        </div>
      </div>
    </PhoneContext.Provider>
  );
}

export const usePhoneState = <T,>(pick: (s: SnapshotFrom<typeof phoneMachine>) => T) => useSelector(usePhone().phone, pick);
export const useDialerState = <T,>(pick: (s: SnapshotFrom<typeof dialerMachine>) => T) => useSelector(usePhone().dialer, pick);
