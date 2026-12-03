import { describe, expect, it, vi } from 'vitest';
import { createActor, fromPromise, waitFor } from 'xstate';
import type { NextResult, Target } from '@npd/shared';
import { CtmPhone, partyNumber } from './ctm';
import { dialerMachine } from './dialerMachine';
import { phoneMachine } from './phoneMachine';

describe('phone machine', () => {
  const ready = () => {
    const phone = createActor(phoneMachine).start();
    phone.send({ type: 'CTM.READY' });
    return phone;
  };

  it('returns to ready after a self-call answered and hung up', () => {
    const phone = ready();
    phone.send({ type: 'CTM.INCOMING', number: '5552013344', ringId: 'r1' });
    expect(phone.getSnapshot().value).toBe('ringing');
    phone.send({ type: 'CTM.START', number: '' });
    expect(phone.getSnapshot().value).toBe('live');
    phone.send({ type: 'CTM.END' });
    expect(phone.getSnapshot().value).toBe('ready');
    expect(phone.getSnapshot().context).toMatchObject({ direction: null, number: '' });
  });

  it('tracks a call placed from CTM’s own panel and measures talk time', () => {
    vi.useFakeTimers();
    const phone = ready();
    phone.send({ type: 'CTM.CONNECTING', number: '5552019999' });
    expect(phone.getSnapshot()).toMatchObject({ value: 'dialing', context: { direction: 'out', number: '5552019999' } });
    phone.send({ type: 'CTM.START', number: '' });
    vi.advanceTimersByTime(42_000);
    phone.send({ type: 'CTM.END' });
    expect(phone.getSnapshot()).toMatchObject({ value: 'ready', context: { lastTalkSeconds: 42 } });
    vi.useRealTimers();
  });

  it('goes back to ready when a call fails before connecting', () => {
    const phone = ready();
    phone.send({ type: 'DIAL', number: '5552013344' });
    phone.send({ type: 'CTM.FAILED' });
    expect(phone.getSnapshot()).toMatchObject({ value: 'ready', context: { lastTalkSeconds: 0 } });
  });

  it('shows the next incoming call after a missed one, and stops ringing by itself', () => {
    vi.useFakeTimers();
    const phone = ready();
    phone.send({ type: 'CTM.INCOMING', number: '5552013344', ringId: '1' });
    phone.send({ type: 'CTM.INCOMING', number: '5552015566', ringId: '2' });
    expect(phone.getSnapshot()).toMatchObject({ value: 'ringing', context: { number: '5552015566', ringId: '2' } });
    vi.advanceTimersByTime(60_000);
    expect(phone.getSnapshot().value).toBe('ready');
    vi.advanceTimersByTime(10_000);
    expect(phone.getSnapshot().context).toMatchObject({ direction: null, number: '', ringId: null });
    vi.useRealTimers();
  });

  it('stops ringing at once when a teammate answers, and still knows a call this agent answered in CTM’s panel', () => {
    const phone = ready();
    phone.send({ type: 'CTM.CHANGED' });
    phone.send({ type: 'CTM.INCOMING', number: '5552013344', ringId: '1' });
    expect(phone.getSnapshot().value).toBe('ringing');
    phone.send({ type: 'CTM.CHANGED' });
    expect(phone.getSnapshot().value).toBe('ready');
    phone.send({ type: 'CTM.LIVE', number: '' });
    expect(phone.getSnapshot()).toMatchObject({ value: 'live', context: { direction: 'in', number: '5552013344' } });
  });

  it('gives up on answering when a teammate was faster', () => {
    vi.useFakeTimers();
    const phone = ready();
    phone.send({ type: 'CTM.INCOMING', number: '5552013344', ringId: '1' });
    phone.send({ type: 'ANSWER' });
    phone.send({ type: 'CTM.CHANGED' });
    expect(phone.getSnapshot().value).toBe('answering');
    vi.advanceTimersByTime(8_000);
    expect(phone.getSnapshot().value).toBe('ready');
    vi.useRealTimers();
  });

  it('notices a live call it missed the start of', () => {
    const phone = ready();
    phone.send({ type: 'CTM.LIVE', number: '5552013344' });
    expect(phone.getSnapshot().value).toBe('live');
  });
});

it('names a status the way CTM does', () => {
  const setStatus = vi.fn();
  new CtmPhone({ setStatus } as never).setStatus('Lunch Break');
  expect(setStatus).toHaveBeenCalledWith('Lunch_Break');
});

describe('finding the number in a CTM event', () => {
  it('takes the caller on inbound and the called number on outbound', () => {
    const detail = { tracking_number: '+18885550100', caller_number: '+15552013344', call: { to: '5552017777' } };
    expect(partyNumber(detail, false)).toBe('5552013344');
    expect(partyNumber(detail, true)).toBe('5552017777');
  });
});

const target = (n: number): Target => ({ entryId: `e${n}`, name: `Client ${n}`, phone: `555201000${n}`, tryNo: 1, callback: false, timezone: null });

function dialer(queue: NextResult[], o: { action?: 'next' | 'redial' } = {}) {
  const dialed: string[] = [];
  const picks: unknown[] = [];
  const saved: unknown[] = [];
  const machine = dialerMachine.provide({
    actors: {
      take: fromPromise(async ({ input }) => (picks.push(input), queue.shift() ?? { kind: 'end', resting: 0 })),
      startCall: fromPromise(async ({ input }) => ({ ok: true as const, callId: `call-${input.entryId}`, tryNo: input.tryNo, maxTries: 3 })),
      endCall: fromPromise(async ({ input }) => ({ answered: input.talkSeconds >= 20, lastTry: false, talkSeconds: input.talkSeconds })),
      saveOutcome: fromPromise(async ({ input }) => (saved.push(input), { action: o.action ?? 'next', movedTo: null })),
      release: fromPromise(async () => {}),
    },
    actions: { dial: (_, params) => void dialed.push(params.number) },
    delays: { gap: 0 },
  });
  return { actor: createActor(machine).start(), dialed, picks, saved };
}
const client = (n: number): NextResult => ({ kind: 'client', target: target(n) });

describe('dialer machine', () => {
  it('dials, waits for the outcome, then moves to the next client', async () => {
    const { actor, dialed, picks, saved } = dialer([client(1), client(2)]);
    actor.send({ type: 'START', entryId: 'e1' });
    await waitFor(actor, (s) => s.matches('calling'));
    expect(dialed).toEqual(['5552010001']);
    actor.send({ type: 'CALL_ENDED', talkSeconds: 3 });
    await waitFor(actor, (s) => s.matches('wrapUp'));
    expect(actor.getSnapshot().context.wrap).toMatchObject({ answered: false });
    actor.send({ type: 'SAVE', outcome: { outcomeId: 'o', notes: '' } });
    await waitFor(actor, (s) => s.matches('calling'));
    expect(dialed).toEqual(['5552010001', '5552010002']);
    expect(picks).toEqual([{ startEntryId: 'e1' }, { afterEntryId: 'e1' }]);
    expect(saved).toEqual([{ callId: 'call-e1', outcome: { outcomeId: 'o', notes: '' } }]);
  });

  it('redials the same client when the outcome says so', async () => {
    const { actor, dialed } = dialer([client(1)], { action: 'redial' });
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'CALL_ENDED', talkSeconds: 0 });
    await waitFor(actor, (s) => s.matches('wrapUp'));
    actor.send({ type: 'SAVE', outcome: { outcomeId: 'o', notes: '' } });
    await waitFor(actor, () => dialed.length === 2);
    expect(dialed).toEqual(['5552010001', '5552010001']);
  });

  it('pauses without dialing anyone new when the agent cancels the outcome', async () => {
    const { actor, dialed } = dialer([client(1), client(2)]);
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'CALL_ENDED', talkSeconds: 0 });
    await waitFor(actor, (s) => s.matches('wrapUp'));
    actor.send({ type: 'CANCEL_OUTCOME' });
    await waitFor(actor, (s) => s.matches('paused'));
    expect(actor.getSnapshot().context.pending).toBe('redial');
    expect(dialed).toHaveLength(1);
  });

  it('stops after this call when paused mid-call', async () => {
    const { actor, dialed } = dialer([client(1), client(2)]);
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'PAUSE' });
    actor.send({ type: 'CALL_ENDED', talkSeconds: 30 });
    await waitFor(actor, (s) => s.matches('wrapUp'));
    actor.send({ type: 'SAVE', outcome: { outcomeId: 'o', notes: '' } });
    await waitFor(actor, (s) => s.matches('paused'));
    expect(dialed).toHaveLength(1);
    actor.send({ type: 'RESUME' });
    await waitFor(actor, (s) => s.matches('calling'));
    expect(dialed).toEqual(['5552010001', '5552010002']);
  });

  it('skips a client someone else is calling', async () => {
    const { actor, dialed, picks } = dialer([{ kind: 'busy', entryId: 'e1', name: 'Client 1', by: 'Sam' }, client(2)]);
    actor.send({ type: 'START', entryId: 'e1' });
    await waitFor(actor, (s) => s.matches('calling'));
    expect(dialed).toEqual(['5552010002']);
    expect(picks[1]).toEqual({ afterEntryId: 'e1' });
  });

  it('hangs up and saves the call when the agent presses Next mid-call', async () => {
    const { actor, dialed } = dialer([client(1), client(2)]);
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'NEXT' });
    expect(actor.getSnapshot().value).toBe('movingOn');
    actor.send({ type: 'CALL_ENDED', talkSeconds: 5 });
    await waitFor(actor, (s) => s.matches('calling') && dialed.length === 2);
    expect(dialed[1]).toBe('5552010002');
  });

  it('ignores calls it did not place', async () => {
    const { actor } = dialer([]);
    actor.send({ type: 'CALL_ENDED', talkSeconds: 50 });
    expect(actor.getSnapshot().value).toBe('idle');
    actor.send({ type: 'INBOUND' });
    expect(actor.getSnapshot().value).toBe('idle');
  });

  it('says when the list is done', async () => {
    const { actor } = dialer([]);
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('finished'));
    expect(actor.getSnapshot().context.message).toMatch(/end of this list/);
  });
});
