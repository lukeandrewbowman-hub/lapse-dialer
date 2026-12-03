/**
 * The auto-dialer: pick a client, dial, wait for the call to end, take an outcome, then redial or move on.
 * Server calls are actors supplied by the page (and by tests), so this file has no network code.
 */
import { assign, fromPromise, setup } from 'xstate';
import type { EndCallResult, NextResult, OutcomeResult, StartCallResult, Target } from '@npd/shared';

export interface Pick {
  startEntryId?: string;
  afterEntryId?: string;
  beforeEntryId?: string;
}
export interface SavedOutcome {
  outcomeId: string;
  notes: string;
  callbackAt?: string;
}

export interface DialerContext {
  target: Target | null;
  callId: string | null;
  maxTries: number;
  /** Where the next pick continues from. */
  after: string | null;
  pick: Pick;
  running: boolean;
  pending: 'redial' | 'next' | null;
  markedAnswered: boolean;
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
  | { type: 'CALL_ENDED'; talkSeconds: number }
  | { type: 'INBOUND' }
  | { type: 'SAVE'; outcome: SavedOutcome }
  | { type: 'CANCEL_OUTCOME' };

const blank: DialerContext = {
  target: null, callId: null, maxTries: 3, after: null, pick: {}, running: false, pending: null,
  markedAnswered: false, wrap: null, message: 'Choose a client in the queue, then press Start.', notice: '', resting: 0,
};

export const dialerMachine = setup({
  types: { context: {} as DialerContext, events: {} as DialerEvent },
  actors: {
    take: fromPromise<NextResult, Pick>(async () => ({ kind: 'end', resting: 0 })),
    startCall: fromPromise<StartCallResult, Target>(async () => ({ ok: false, reason: 'hours', message: '' })),
    endCall: fromPromise<EndCallResult, { callId: string; talkSeconds: number; movedOn: boolean }>(async () => ({ answered: false, lastTry: false, talkSeconds: 0 })),
    saveOutcome: fromPromise<OutcomeResult, { callId: string; outcome: SavedOutcome }>(async () => ({ action: 'next', movedTo: null })),
    release: fromPromise<void, string>(async () => {}),
  },
  actions: {
    // Replaced by the page: these drive CTM's phone.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    dial: (_args, _params: { number: string }) => {},
    hangup: () => {},
    changed: () => {},
  },
  guards: {
    running: ({ context }) => context.running,
    redialPending: ({ context }) => context.pending === 'redial' && !!context.target,
  },
  delays: { gap: 500 },
}).createMachine({
  id: 'dialer',
  initial: 'idle',
  context: blank,
  on: {
    // Nothing the dialer didn't place can move it, but an inbound call stops it dialing anyone new.
    INBOUND: { guard: 'running', actions: assign({ running: false, notice: 'Incoming call: dialing paused. Press Resume when you are done.' }) },
  },
  states: {
    idle: {
      on: {
        START: { target: 'picking', actions: assign({ running: true, pick: ({ event }) => (event.entryId ? { startEntryId: event.entryId } : {}), notice: '' }) },
      },
    },
    picking: {
      entry: assign({ message: 'Finding the next client…', target: null }),
      invoke: {
        src: 'take',
        input: ({ context }) => context.pick,
        onDone: [
          {
            guard: ({ event }) => event.output.kind === 'client',
            target: 'placing',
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
            target: 'paused',
            actions: assign({ running: false, notice: 'Already at the top of the list.', pending: null }),
          },
          { target: 'finished', actions: assign({ resting: ({ event }) => (event.output.kind === 'end' ? event.output.resting : 0) }) },
        ],
        onError: { target: 'paused', actions: assign({ running: false, message: ({ event }) => `Error: ${(event.error as Error).message}` }) },
      },
    },
    placing: {
      entry: assign({ markedAnswered: false, wrap: null, callId: null, message: '' }),
      invoke: {
        src: 'startCall',
        input: ({ context }) => context.target!,
        onDone: [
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
            guard: ({ event }) => !event.output.ok && event.output.reason === 'hours',
            target: 'paused',
            actions: assign({ running: false, pending: 'redial', message: ({ event }) => (event.output as { message: string }).message }),
          },
          {
            target: 'picking',
            actions: assign(({ event, context }) => ({ pick: { afterEntryId: context.target!.entryId }, notice: (event.output as { message: string }).message })),
          },
        ],
        onError: { target: 'paused', actions: assign({ running: false, pending: 'redial', message: ({ event }) => `Error: ${(event.error as Error).message}` }) },
      },
    },
    calling: {
      on: {
        PAUSE: { actions: assign({ running: false, message: 'Paused: finish this call; nothing new will be dialed.' }) },
        RESUME: { actions: assign({ running: true, message: 'Resumed: continues when this call ends.' }) },
        MARK_ANSWERED: { actions: assign({ markedAnswered: true }) },
        CALL_ENDED: { target: 'ending' },
        // Moving on mid-call hangs up; the call is still saved.
        NEXT: { target: 'movingOn', actions: [assign({ running: true, pick: ({ context }) => ({ afterEntryId: context.target!.entryId }) }), 'hangup'] },
        BACK: { target: 'movingOn', actions: [assign({ running: true, pick: ({ context }) => ({ beforeEntryId: context.target!.entryId }) }), 'hangup'] },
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
        input: ({ context, event }) => ({ callId: context.callId!, talkSeconds: (event as { talkSeconds: number }).talkSeconds, movedOn: false }),
        onDone: { target: 'wrapUp', actions: assign({ wrap: ({ event }) => ({ ...event.output, measured: event.output.talkSeconds }) }) },
        onError: { target: 'wrapUp', actions: assign({ wrap: { answered: false, lastTry: false, talkSeconds: 0, measured: 0 } }) },
      },
    },
    wrapUp: {
      // The dialer never moves on until an outcome is saved or the agent cancels.
      on: {
        SAVE: { target: 'saving' },
        CANCEL_OUTCOME: {
          target: 'releasing',
          actions: assign(({ context }) => ({
            running: false,
            pending: context.wrap?.lastTry ? 'next' : 'redial',
            message: 'No outcome saved. Press Resume to continue.',
          })),
        },
        PAUSE: { actions: assign({ running: false }) },
      },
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
      on: { PAUSE: { target: 'paused', actions: assign({ running: false }) } },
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
        REDIAL: { guard: ({ context }) => !!context.target, target: 'placing', actions: assign({ running: true, pending: null }) },
        NEXT: { target: 'picking', actions: assign(({ context }) => ({ running: true, pending: null, pick: { afterEntryId: context.target?.entryId ?? context.after ?? undefined } })) },
        BACK: { guard: ({ context }) => !!(context.target ?? context.after), target: 'picking', actions: assign(({ context }) => ({ running: true, pending: null, pick: { beforeEntryId: (context.target?.entryId ?? context.after)! } })) },
      },
    },
    finished: {
      entry: assign({
        running: false, target: null,
        message: ({ context: { resting: n } }) => n ? `Done for now: ${n} client${n > 1 ? 's are' : ' is'} outside calling hours. Try again later.` : 'You reached the end of this list.',
      }),
      on: { START: { target: 'picking', actions: assign({ running: true, pick: ({ event }) => (event.entryId ? { startEntryId: event.entryId } : {}) }) } },
    },
  },
});
