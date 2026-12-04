/**
 * What CTM's phone is doing, driven only by CTM's events. Every call ends back in `ready`, whoever
 * placed it, so the app can never get stuck "On a call".
 */
import { assign, cancel, raise, setup } from 'xstate';
import { isAway, type PhoneEvent } from './ctm';

export interface PhoneContext {
  status: string;
  direction: 'out' | 'in' | null;
  number: string;
  ringId: string | null;
  connectedAt: number | null;
  muted: boolean;
  held: boolean;
  /** Set when the call just ended: seconds connected, as measured here. */
  lastTalkSeconds: number;
  /** When CTM last said a call was over. */
  endedAt: number;
}

export type PhoneMachineEvent =
  | PhoneEvent
  | { type: 'DIAL'; number: string }
  | { type: 'ANSWER' }
  | { type: 'DECLINE' }
  /** Sent with every hang-up. CTM says nothing when it has no call to end, so the phone then frees itself. */
  | { type: 'HANGUP' }
  | { type: 'GIVE_UP' }
  | { type: 'TOGGLE_MUTE' }
  | { type: 'TOGGLE_HOLD' };

const talk = (c: PhoneContext, now: number) => (c.connectedAt ? Math.max(0, Math.round((now - c.connectedAt) / 1000)) : 0);
const fresh = { direction: null, number: '', ringId: null, connectedAt: null, muted: false, held: false } as const;

export const phoneMachine = setup({
  types: { context: {} as PhoneContext, events: {} as PhoneMachineEvent },
  actions: {
    endCall: assign(({ context }) => ({ ...fresh, lastTalkSeconds: talk(context, Date.now()), endedAt: Date.now() })),
    /** Without CTM's word for it, a call that turns out to be on must show again. */
    giveUp: assign(({ context }) => ({ ...fresh, lastTalkSeconds: talk(context, Date.now()), endedAt: 0 })),
    /** Keeps the caller for a few seconds: if this agent answered in CTM's own panel, the call goes live right after. */
    stopRinging: assign({ lastTalkSeconds: 0 }),
    connect: assign({ connectedAt: () => Date.now() }),
    takeNumber: assign({ number: ({ context, event }) => ('number' in event && event.number ? event.number : context.number) }),
    /** The number that was dialed is certain; the one in CTM's events is a guess. */
    keepNumber: assign({ number: ({ context, event }) => context.number || ('number' in event ? event.number : '') }),
  },
  guards: {
    /** A call that fails at once can be announced after it ended. Taking that for a new call left a nameless one on screen. */
    isNew: ({ context }) => Date.now() - context.endedAt > 2000,
  },
}).createMachine({
  id: 'phone',
  initial: 'starting',
  context: { status: '', lastTalkSeconds: 0, endedAt: 0, ...fresh },
  on: {
    'CTM.STATUS': { actions: assign({ status: ({ event }) => event.status }) },
    'CTM.DENIED': { target: '.denied' },
    HANGUP: { actions: [cancel('giveUp'), raise({ type: 'GIVE_UP' }, { id: 'giveUp', delay: 4000 })] },
  },
  states: {
    starting: { on: { 'CTM.READY': 'ready' } },
    denied: { on: { 'CTM.READY': 'ready' } },
    ready: {
      after: { 10_000: { actions: assign(fresh) } },
      on: {
        DIAL: { target: 'dialing', actions: assign({ direction: 'out', number: ({ event }) => event.number }) },
        // A call placed from CTM's own panel.
        'CTM.CONNECTING': { guard: 'isNew', target: 'dialing', actions: [assign({ direction: 'out' }), 'takeNumber'] },
        'CTM.INCOMING': { target: 'ringing', actions: assign({ direction: 'in', number: ({ event }) => event.number, ringId: ({ event }) => event.ringId }) },
        'CTM.START': { guard: 'isNew', target: 'live', actions: [assign({ direction: ({ context }) => context.direction ?? 'out' }), 'takeNumber', 'connect'] },
        'CTM.LIVE': { guard: 'isNew', target: 'live', actions: [assign({ direction: ({ context }) => context.direction ?? 'out' }), 'takeNumber', 'connect'] },
      },
    },
    ringing: {
      after: { 60_000: { target: 'ready', actions: 'stopRinging' } },
      on: {
        ANSWER: 'answering',
        // CTM's phone can't be told to reject a ringing call, so this only closes our popup; teammates can still answer.
        DECLINE: { target: 'ready', actions: 'endCall' },
        'CTM.CHANGED': { target: 'ready', actions: 'stopRinging' },
        'CTM.INCOMING': { target: 'ringing', reenter: true, actions: assign({ number: ({ event }) => event.number, ringId: ({ event }) => event.ringId }) },
        'CTM.START': { target: 'live', actions: 'connect' },
        'CTM.LIVE': { target: 'live', actions: 'connect' },
        'CTM.END': { target: 'ready', actions: 'endCall' },
        'CTM.FAILED': { target: 'ready', actions: 'endCall' },
      },
    },
    // Pressed Answer; a teammate may still have been faster.
    answering: {
      after: { 8_000: { target: 'ready', actions: 'stopRinging' } },
      on: {
        'CTM.START': { target: 'live', actions: 'connect' },
        'CTM.LIVE': { target: 'live', actions: 'connect' },
        'CTM.END': { target: 'ready', actions: 'endCall' },
        'CTM.FAILED': { target: 'ready', actions: 'endCall' },
      },
    },
    dialing: {
      entry: cancel('giveUp'),
      on: {
        DIAL: { target: 'dialing', reenter: true, actions: assign({ direction: 'out', number: ({ event }) => event.number }) },
        GIVE_UP: { target: 'ready', actions: 'giveUp' },
        'CTM.CONNECTING': { actions: 'keepNumber' },
        'CTM.START': { target: 'live', actions: ['keepNumber', 'connect'] },
        'CTM.LIVE': { target: 'live', actions: ['keepNumber', 'connect'] },
        'CTM.END': { target: 'ready', actions: 'endCall' },
        'CTM.FAILED': { target: 'ready', actions: 'endCall' },
      },
    },
    live: {
      entry: cancel('giveUp'),
      on: {
        GIVE_UP: { target: 'ready', actions: 'giveUp' },
        'CTM.LIVE': { actions: 'keepNumber' },
        TOGGLE_MUTE: { actions: assign({ muted: ({ context }) => !context.muted }) },
        TOGGLE_HOLD: { actions: assign({ held: ({ context }) => !context.held }) },
        'CTM.END': { target: 'ready', actions: 'endCall' },
        'CTM.FAILED': { target: 'ready', actions: 'endCall' },
      },
    },
  },
});

export const phoneAway = (status: string) => isAway(status);
