/**
 * The auto-dialer: pick a client, dial, wait for the call to end, take an outcome, then redial or move on.
 * Server calls are actors supplied by the page (and by tests), so this file has no network code.
 */
import { assign, fromPromise, setup } from 'xstate';
import type { ChosenPolicy, EndCallResult, Heard, NextResult, OutcomeResult, StartCallResult, Target } from '@npd/shared';

export interface Pick {
  startEntryId?: string;
  afterEntryId?: string;
  beforeEntryId?: string;
}
export interface SavedOutcome {
  outcomeId: string;
  notes: string;
  callbackAt?: string;
  callbackFor?: string;
  payments?: string[];
  nextDraft?: string;
  policies?: ChosenPolicy[];
  state?: string;
}

export interface DialerContext {
  target: Target | null;
  callId: string | null;
  maxTries: number;
  /** Where the next pick continues from. */
  after: string | null;
  pick: Pick;
  running: boolean;
  /** Stopped by an incoming call, not by the agent: the page resumes once that call is over. */
  interrupted: boolean;
  pending: 'redial' | 'next' | null;
  markedAnswered: boolean;
  /** Nobody picked up but a machine, and the dialer hung up. */
  voicemail: boolean;
  wrap: (EndCallResult & { measured: number }) | null;
  message: string;
  notice: string;
  /** Clients left in the list because it is too early or late to call them. */
  resting: number;
}

export type DialerEvent =
  | { type: 'START'; entryId?: string }
  | { type: 'PAUSE' }
  | { type: 'RESUME' }
  | { type: 'NEXT' }
  | { type: 'BACK' }
  | { type: 'REDIAL' }
  | { type: 'MARK_ANSWERED' }
  /** The first words of the call, and who they show has picked up. */
  | { type: 'HEARD'; said: string; who: Heard; /** The agent never leaves voicemails, not even on the last try. */ never?: boolean }
  | { type: 'CALL_ENDED'; talkSeconds: number }
  | { type: 'INBOUND' }
  | { type: 'SAVE'; outcome: SavedOutcome }
  | { type: 'CANCEL_OUTCOME' }
  /** An outcome was set from the list, without a call. */
  | { type: 'OUTCOME_SET'; entryId: string; action: 'next' | 'redial' };

const blank: DialerContext = {
  target: null, callId: null, maxTries: 3, after: null, pick: {}, running: false, interrupted: false, pending: null,
  markedAnswered: false, voicemail: false, wrap: null, message: 'Choose a client in the queue, then press Start.', notice: '', resting: 0,
};

/** Whether the dialer listens to who picked up. */
export const listens = (c: DialerContext) => c.running && !c.markedAnswered && !!c.target;
const LAST_TRY = 'Voicemail on the last try: leave a message after the beep.';
const SCREENED = "Call screening: say your name and why you're calling.";

export const dialerMachine = setup({
  types: { context: {} as DialerContext, events: {} as DialerEvent },
  actors: {
    take: fromPromise<NextResult, Pick>(async () => ({ kind: 'end', resting: 0 })),
    startCall: fromPromise<StartCallResult, Target>(async () => ({ ok: false, reason: 'hours', message: '' })),
    endCall: fromPromise<EndCallResult, { callId: string; talkSeconds: number; movedOn: boolean; ask?: boolean; voicemail?: boolean }>(async () => ({ answered: false, lastTry: false, talkSeconds: 0, auto: false })),
    saveOutcome: fromPromise<OutcomeResult, { callId: string; outcome: SavedOutcome }>(async () => ({ action: 'next', movedTo: null })),
    release: fromPromise<void, string>(async () => {}),
  },
  actions: {
    // Replaced by the page: these drive CTM's phone.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    dial: (_args, _params: { number: string }) => {},
    hangup: () => {},
    /** Hangs up only if nobody has picked up yet. */
    cancelDial: () => {},
    changed: () => {},
    // A callback is called out of turn, so the list continues from where it was.
    toNext: assign(({ context }) => ({ running: true, pending: null, pick: { afterEntryId: context.after ?? context.target?.entryId } })),
    toPrevious: assign(({ context }) => ({ running: true, pending: null, pick: { beforeEntryId: context.target?.entryId ?? context.after ?? undefined } })),
    stayPaused: assign({ running: false, interrupted: false }),
    /** Dialing again, so an earlier incoming call no longer matters. */
    carryOn: assign({ interrupted: ({ context }) => context.interrupted && !context.running }),
  },
  guards: {
    running: ({ context }) => context.running,
    stopped: ({ context }) => !context.running,
    redialPending: ({ context }) => context.pending === 'redial' && !!context.target,
  },
  delays: { gap: 500, redial: 3000 },
}).createMachine({
  id: 'dialer',
  initial: 'idle',
  context: blank,
  on: {
    // Nothing the dialer didn't place can move it, but an inbound call stops it dialing anyone new.
    INBOUND: { guard: 'running', actions: assign({ running: false, interrupted: true }) },
    // Pressed between calls: whatever is under way checks this before it dials.
    PAUSE: { actions: assign({ running: false, interrupted: false }) },
  },
  states: {
    idle: {
      on: {
        START: { target: 'picking', actions: assign({ running: true, pick: ({ event }) => (event.entryId ? { startEntryId: event.entryId } : {}), notice: '' }) },
      },
    },
    picking: {
      entry: ['carryOn', assign({ message: 'Finding the next client…', target: null })],
      invoke: {
        src: 'take',
        input: ({ context }) => context.pick,
        onDone: [
          {
            guard: ({ event }) => event.output.kind === 'client',
            target: 'picked',
            actions: assign(({ event, context }) => {
              const target = (event.output as Extract<NextResult, { kind: 'client' }>).target;
              return { target, after: target.callback ? context.after : target.entryId, notice: target.callback ? `Callback: ${target.name}` : '' };
            }),
          },
          {
            guard: ({ event }) => event.output.kind === 'busy' || event.output.kind === 'blocked',
            target: 'picking',
            reenter: true,
            actions: assign(({ event }) => {
              const o = event.output as Extract<NextResult, { kind: 'busy' | 'blocked' }>;
              return {
                pick: { afterEntryId: o.entryId },
                notice: o.kind === 'busy' ? `${o.name} is being called by ${o.by}` : `${o.name} is on the Do Not Call list`,
              };
            }),
          },
          {
            guard: ({ context }) => !!context.pick.beforeEntryId,
            target: 'picking',
            reenter: true,
            actions: assign({ pick: ({ context }) => ({ afterEntryId: context.pick.beforeEntryId }), notice: 'Nobody above to call, so moving to the next client.' }),
          },
          { target: 'finished', actions: assign({ resting: ({ event }) => (event.output.kind === 'end' ? event.output.resting : 0) }) },
        ],
        onError: { target: 'paused', actions: assign({ running: false, message: ({ event }) => `Error: ${(event.error as Error).message}` }) },
      },
    },
    picked: {
      always: [
        { guard: 'running', target: 'placing' },
        { target: 'releasing', actions: assign({ pending: 'redial', message: ({ context }) => `Paused. Next up: ${context.target!.name}. Press Resume to call.` }) },
      ],
    },
    placing: {
      entry: ['carryOn', assign({ markedAnswered: false, voicemail: false, wrap: null, callId: null, message: '' })],
      invoke: {
        src: 'startCall',
        input: ({ context }) => context.target!,
        onDone: [
          {
            guard: ({ event, context }) => event.output.ok && !context.running,
            target: 'cancelling',
            actions: assign({ callId: ({ event }) => (event.output as { callId: string }).callId }),
          },
          {
            guard: ({ event }) => event.output.ok,
            target: 'calling',
            actions: [
              assign(({ event, context }) => {
                const o = event.output as Extract<StartCallResult, { ok: true }>;
                return { callId: o.callId, maxTries: o.maxTries, target: { ...context.target!, tryNo: o.tryNo } };
              }),
              { type: 'dial', params: ({ context }) => ({ number: context.target!.phone }) },
            ],
          },
          {
            target: 'picking',
            actions: assign(({ event, context }) => ({ pick: { afterEntryId: context.target!.entryId }, notice: (event.output as { message: string }).message })),
          },
        ],
        onError: { target: 'paused', actions: assign({ running: false, pending: 'redial', message: ({ event }) => `Error: ${(event.error as Error).message}` }) },
      },
    },
    cancelling: {
      // Paused just before the phone dialed.
      invoke: { src: 'endCall', input: ({ context }) => ({ callId: context.callId!, talkSeconds: 0, movedOn: true }), onDone: 'paused', onError: 'paused' },
      exit: assign({ pending: 'redial', message: 'Paused. Press Resume to continue.' }),
    },
    calling: {
      on: {
        PAUSE: { actions: [assign({ running: false, message: 'Paused: finish this call; nothing new will be dialed.' }), 'cancelDial'] },
        RESUME: { actions: assign({ running: true, message: 'Resumed: continues when this call ends.' }) },
        MARK_ANSWERED: { actions: assign({ markedAnswered: true, message: '' }) },
        HEARD: [
          // On the last try the agent can leave a message.
          {
            guard: ({ context, event }) => listens(context) && event.who === 'nobody' && (!!event.never || context.target!.tryNo < context.maxTries),
            actions: [assign({ voicemail: true }), 'hangup'],
          },
          {
            guard: ({ context }) => listens(context),
            actions: assign({ message: ({ event }) => (event.who === 'nobody' ? LAST_TRY : event.who === 'screening' ? SCREENED : event.who ? '' : `Heard: ${event.said.slice(-90)}`) }),
          },
        ],
        CALL_ENDED: { target: 'ending' },
        // Moving on mid-call hangs up; the call is still saved.
        NEXT: { target: 'movingOn', actions: ['toNext', 'hangup'] },
        BACK: { target: 'movingOn', actions: ['toPrevious', 'hangup'] },
      },
    },
    movingOn: {
      // Waits for CTM to confirm the hang-up, so the next dial never overlaps this call.
      on: { CALL_ENDED: { target: 'closingCall' } },
      after: { 8000: 'closingCall' },
    },
    closingCall: {
      invoke: {
        src: 'endCall',
        input: ({ context, event }) => ({ callId: context.callId!, talkSeconds: event.type === 'CALL_ENDED' ? event.talkSeconds : 0, movedOn: true }),
        onDone: 'picking',
        onError: 'picking',
      },
    },
    ending: {
      entry: assign({ message: '' }),
      invoke: {
        src: 'endCall',
        input: ({ context, event }) => ({ callId: context.callId!, talkSeconds: (event as { talkSeconds: number }).talkSeconds, movedOn: false, ask: context.markedAnswered, voicemail: context.voicemail }),
        onDone: [
          // The recording decides the outcome, so there is nothing to wait for.
          {
            guard: ({ event, context }) => event.output.auto && context.running,
            target: 'gap',
            actions: assign(({ context }) => ({ pending: 'next' as const, pick: { afterEntryId: context.after ?? undefined } })),
          },
          {
            guard: ({ event }) => event.output.auto,
            target: 'paused',
            actions: assign(({ context }) => ({ pending: 'next' as const, pick: { afterEntryId: context.after ?? undefined }, message: 'Paused. Press Resume to continue.' })),
          },
          {
            guard: ({ event, context }) => !event.output.answered && !event.output.lastTry && !context.markedAnswered,
            target: 'redialing',
            actions: assign({ pending: 'redial', wrap: ({ event }) => ({ ...event.output, measured: event.output.talkSeconds }) }),
          },
          { target: 'wrapUp', actions: assign({ wrap: ({ event }) => ({ ...event.output, measured: event.output.talkSeconds }) }) },
        ],
        onError: { target: 'wrapUp', actions: assign({ wrap: { answered: false, lastTry: false, talkSeconds: 0, auto: false, measured: 0 } }) },
      },
    },
    redialing: {
      // Nobody answered and tries are left, so there is nothing to ask. The wait is for an agent whose short call was a real one.
      entry: assign({ message: ({ context }) => `${context.voicemail ? 'Voicemail' : 'No answer'}, calling again. Someone picked up? Press Answered.` }),
      always: { guard: 'stopped', target: 'releasing', actions: assign({ message: 'Paused. Press Resume to continue.' }) },
      on: {
        MARK_ANSWERED: { target: 'wrapUp', actions: assign({ markedAnswered: true, pending: null, message: '' }) },
        NEXT: { target: 'skipping', actions: 'toNext' },
        BACK: { target: 'skipping', actions: 'toPrevious' },
      },
      after: { redial: { target: 'placing', actions: assign({ pending: null }) } },
    },
    wrapUp: {
      // The dialer never moves on until an outcome is saved or the agent skips it.
      on: {
        SAVE: { target: 'saving' },
        CANCEL_OUTCOME: [
          { guard: 'running', target: 'skipping', actions: 'toNext' },
          {
            target: 'releasing',
            actions: assign(({ context }) => ({
              pending: context.interrupted || context.wrap?.lastTry ? 'next' : 'redial',
              pick: { afterEntryId: context.after ?? undefined },
              message: 'No outcome saved. Press Resume to continue.',
            })),
          },
        ],
      },
    },
    skipping: {
      invoke: { src: 'release', input: ({ context }) => context.target!.entryId, onDone: 'picking', onError: 'picking' },
    },
    releasing: {
      invoke: { src: 'release', input: ({ context }) => context.target!.entryId, onDone: 'paused', onError: 'paused' },
    },
    saving: {
      invoke: {
        src: 'saveOutcome',
        input: ({ context, event }) => ({ callId: context.callId!, outcome: (event as Extract<DialerEvent, { type: 'SAVE' }>).outcome }),
        onDone: [
          {
            guard: 'running',
            target: 'gap',
            actions: assign(({ event, context }) => ({ pending: event.output.action, pick: { afterEntryId: context.after ?? undefined } })),
          },
          {
            target: 'paused',
            actions: assign(({ event, context }) => ({ pending: event.output.action, pick: { afterEntryId: context.after ?? undefined }, message: 'Saved. Press Resume to continue.' })),
          },
        ],
        onError: { target: 'wrapUp', actions: assign({ notice: ({ event }) => (event.error as Error).message }) },
      },
    },
    gap: {
      entry: assign({ message: ({ context }) => (context.pending === 'redial' ? 'Calling again…' : 'Next client…') }),
      always: { guard: 'stopped', target: 'paused' },
      after: {
        gap: [
          { guard: 'redialPending', target: 'placing', actions: assign({ pending: null }) },
          { target: 'picking', actions: assign({ pending: null }) },
        ],
      },
    },
    paused: {
      entry: assign({ running: false }),
      on: {
        RESUME: [
          { guard: 'redialPending', target: 'placing', actions: assign({ running: true, pending: null, notice: '' }) },
          { target: 'picking', actions: assign({ running: true, pending: null, notice: '' }) },
        ],
        START: { target: 'picking', actions: assign({ running: true, pending: null, pick: ({ event }) => (event.entryId ? { startEntryId: event.entryId } : {}) }) },
        OUTCOME_SET: {
          // Resume must not call someone who has just been dealt with.
          guard: ({ context, event }) => event.action === 'next' && event.entryId === context.target?.entryId,
          actions: assign({ pending: 'next', pick: ({ event }) => ({ afterEntryId: event.entryId }), message: 'Saved. Press Resume to continue.' }),
        },
        REDIAL: { guard: ({ context }) => !!context.target, target: 'placing', actions: assign({ running: true, pending: null }) },
        // Paused, Next and Back only move: Resume calls whoever they land on.
        NEXT: { target: 'picking', actions: ['toNext', 'stayPaused'] },
        BACK: { guard: ({ context }) => !!(context.target ?? context.after), target: 'picking', actions: ['toPrevious', 'stayPaused'] },
      },
    },
    finished: {
      entry: assign({
        running: false, interrupted: false, target: null,
        message: ({ context: { resting: n } }) => n ? `Done for now: ${n} client${n > 1 ? 's' : ''} outside calling hours or called lately. Try again later.` : 'You reached the end of this list.',
      }),
      on: { START: { target: 'picking', actions: assign({ running: true, pick: ({ event }) => (event.entryId ? { startEntryId: event.entryId } : {}) }) } },
    },
  },
});
