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
  | { type: 'CANCEL_OUTCOME' }
  /** An outcome was set from the list, without a call. */
  | { type: 'OUTCOME_SET'; entryId: string; action: 'next' | 'redial' };

const blank: DialerContext = {
  target: null, callId: null, maxTries: 3, after: null, pick: {}, running: false, pending: null,
  markedAnswered: false, wrap: null, message: 'Choose a client in the queue, then press Start.', notice: '', resting: 0,
};

export const dialerMachine = setup({
  types: { context: {} as DialerContext, events: {} as DialerEvent },
  actors: {
    take: fromPromise<NextResult, Pick>(async () => ({ kind: 'end', resting: 0 })),
    startCall: fromPromise<StartCallResult, Target>(async () => ({ ok: false, reason: 'hours', message: '' })),
    endCall: fromPromise<EndCallResult, { callId: string; talkSeconds: number; movedOn: boolean; ask?: boolean }>(async () => ({ answered: false, lastTry: false, talkSeconds: 0, auto: false })),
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
    INBOUND: { guard: 'running', actions: assign({ running: false, notice: 'Incoming call: dialing paused. Press Resume when you are done.' }) },
    // Pressed between calls: whatever is under way checks this before it dials.
    PAUSE: { actions: assign({ running: false }) },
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
            target: 'paused',
            actions: assign({ running: false, notice: 'Already at the top of the list.', pending: null }),
          },
          { target: 'finished', actions: assign({ resting: ({ event }) => (event.output.kind === 'end' ? event.output.resting : 0) }) },
        ],
        onError: { target: 'paused', actions: assign({ running: false, message: ({ event }) => `Error: ${(event.error as Error).message}` }) },
      },
    },
    picked: {
      always: [
        { guard: 'running', target: 'placing' },
        { target: 'releasing', actions: assign({ pending: 'redial', message: 'Paused. Press Resume to continue.' }) },
      ],
    },
    placing: {
      entry: assign({ markedAnswered: false, wrap: null, callId: null, message: '' }),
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
    cancelling: {
      // Paused just before the phone dialed.
      invoke: { src: 'endCall', input: ({ context }) => ({ callId: context.callId!, talkSeconds: 0, movedOn: true }), onDone: 'paused', onError: 'paused' },
      exit: assign({ pending: 'redial', message: 'Paused. Press Resume to continue.' }),
    },
    calling: {
      on: {
        PAUSE: { actions: [assign({ running: false, message: 'Paused: finish this call; nothing new will be dialed.' }), 'cancelDial'] },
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
        input: ({ context, event }) => ({ callId: context.callId!, talkSeconds: (event as { talkSeconds: number }).talkSeconds, movedOn: false, ask: context.markedAnswered }),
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
      entry: assign({ message: 'No answer, calling again. Someone picked up? Press Answered.' }),
      always: { guard: 'stopped', target: 'releasing', actions: assign({ message: 'Paused. Press Resume to continue.' }) },
      on: { MARK_ANSWERED: { target: 'wrapUp', actions: assign({ markedAnswered: true, pending: null, message: '' }) } },
      after: { redial: { target: 'placing', actions: assign({ pending: null }) } },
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
            pick: { afterEntryId: context.after ?? undefined },
            message: 'No outcome saved. Press Resume to continue.',
          })),
        },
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
