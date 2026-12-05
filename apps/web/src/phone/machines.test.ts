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

  it('ignores news of a call that already failed', () => {
    vi.useFakeTimers();
    const phone = ready();
    phone.send({ type: 'DIAL', number: '5552013344' });
    phone.send({ type: 'CTM.FAILED' });
    for (const type of ['CTM.CONNECTING', 'CTM.START', 'CTM.LIVE'] as const) phone.send({ type, number: '' });
    expect(phone.getSnapshot().value).toBe('ready');
    vi.advanceTimersByTime(3_000);
    phone.send({ type: 'CTM.CONNECTING', number: '5552015566' });
    expect(phone.getSnapshot().value).toBe('dialing');
    vi.useRealTimers();
  });

  it('frees itself after a hang-up CTM never confirms, without touching the next call', () => {
    vi.useFakeTimers();
    const phone = ready();
    for (const type of ['CTM.CONNECTING', 'CTM.START'] as const) {
      phone.send({ type, number: '' });
      phone.send({ type: 'HANGUP' });
      vi.advanceTimersByTime(4_000);
      expect(phone.getSnapshot().value).toBe('ready');
    }
    phone.send({ type: 'DIAL', number: '5552013344' });
    phone.send({ type: 'HANGUP' });
    phone.send({ type: 'CTM.END' });
    phone.send({ type: 'DIAL', number: '5552015566' });
    vi.advanceTimersByTime(10_000);
    expect(phone.getSnapshot()).toMatchObject({ value: 'dialing', context: { number: '5552015566' } });
    vi.useRealTimers();
  });

  it('keeps showing the number that was dialed', () => {
    const phone = ready();
    phone.send({ type: 'DIAL', number: '5552013344' });
    phone.send({ type: 'CTM.START', number: '4654546659' });
    expect(phone.getSnapshot().context.number).toBe('5552013344');
    expect(partyNumber({ activity: { id: 4654546659 } }, true)).toBe('');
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

function dialer(queue: NextResult[], o: { action?: 'next' | 'redial'; tries?: number; auto?: boolean } = {}) {
  const dialed: string[] = [];
  const cancelled: string[] = [];
  let hangups = 0;
  const picks: unknown[] = [];
  const saved: unknown[] = [];
  const machine = dialerMachine.provide({
    actors: {
      take: fromPromise(async ({ input }) => (picks.push(input), queue.shift() ?? { kind: 'end', resting: 0 })),
      startCall: fromPromise(async ({ input }) => ({ ok: true as const, callId: `call-${input.entryId}`, tryNo: dialed.length + 1, maxTries: 3 })),
      endCall: fromPromise(async ({ input }) => ({ answered: input.talkSeconds >= 20 && !input.voicemail, lastTry: dialed.length >= (o.tries ?? 3), talkSeconds: input.talkSeconds, auto: !!o.auto && !input.ask })),
      saveOutcome: fromPromise(async ({ input }) => (saved.push(input), { action: o.action ?? 'next', movedTo: null })),
      release: fromPromise(async () => {}),
    },
    actions: { dial: (_, params) => void dialed.push(params.number), cancelDial: () => void cancelled.push(dialed.at(-1)!), hangup: () => void hangups++ },
    delays: { gap: 0, redial: 20 },
  });
  return { actor: createActor(machine).start(), dialed, cancelled, picks, saved, hangups: () => hangups };
}
const client = (n: number): NextResult => ({ kind: 'client', target: target(n) });

describe('dialer machine', () => {
  it('dials, waits for the outcome, then moves to the next client', async () => {
    const { actor, dialed, picks, saved } = dialer([client(1), client(2)], { tries: 1 });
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

  it('moves on without asking when the recording decides, unless the agent pressed Answered', async () => {
    const { actor, dialed } = dialer([client(1), client(2)], { auto: true });
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'CALL_ENDED', talkSeconds: 40 });
    await waitFor(actor, (s) => s.matches('calling') && dialed.length === 2);
    expect(dialed).toEqual(['5552010001', '5552010002']);
    actor.send({ type: 'MARK_ANSWERED' });
    actor.send({ type: 'CALL_ENDED', talkSeconds: 40 });
    await waitFor(actor, (s) => s.matches('wrapUp'));
  });

  it('asks for an outcome only after the last try when nobody answers', async () => {
    const { actor, dialed, saved } = dialer([client(1)], { tries: 2 });
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'CALL_ENDED', talkSeconds: 4 });
    await waitFor(actor, (s) => s.matches('calling') && dialed.length === 2);
    expect(dialed).toEqual(['5552010001', '5552010001']);
    actor.send({ type: 'CALL_ENDED', talkSeconds: 0 });
    await waitFor(actor, (s) => s.matches('wrapUp'));
    expect(saved).toEqual([]);
  });

  it('hangs up on voicemail and calls again, but not on the last try', async () => {
    const { actor, dialed, hangups } = dialer([client(1)]);
    actor.send({ type: 'START' });
    for (const dials of [1, 2]) {
      await waitFor(actor, (s) => s.matches('calling') && dialed.length === dials);
      actor.send({ type: 'HEARD', said: 'Hi, this is', who: '' });
      expect(hangups()).toBe(dials - 1);
      actor.send({ type: 'HEARD', said: 'Hi, this is Rosa, leave a message', who: 'nobody' });
      expect(hangups()).toBe(dials);
      actor.send({ type: 'CALL_ENDED', talkSeconds: 22 });
    }
    await waitFor(actor, (s) => s.matches('calling') && dialed.length === 3);
    actor.send({ type: 'HEARD', said: 'leave a message', who: 'nobody' });
    expect(hangups()).toBe(2);
    expect(actor.getSnapshot().context.message).toContain('leave a message');
    actor.send({ type: 'CALL_ENDED', talkSeconds: 22 });
    await waitFor(actor, (s) => s.matches('wrapUp'));
  });

  it('hangs up on voicemail on the last try too, for agents who never leave one', async () => {
    const { actor, dialed, hangups } = dialer([client(1)]);
    actor.send({ type: 'START' });
    for (const dials of [1, 2, 3]) {
      await waitFor(actor, (s) => s.matches('calling') && dialed.length === dials);
      actor.send({ type: 'HEARD', said: 'leave a message', who: 'nobody', never: true });
      expect(hangups()).toBe(dials);
      actor.send({ type: 'CALL_ENDED', talkSeconds: 22 });
    }
    await waitFor(actor, (s) => s.matches('wrapUp'));
  });

  it('stays on the line with a call screener', async () => {
    const { actor, hangups } = dialer([client(1)]);
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'HEARD', said: 'Say your name and why you are calling', who: 'screening' });
    expect(hangups()).toBe(0);
    expect(actor.getSnapshot().context.message).toContain('say your name');
  });

  it('lets the agent say a short call was answered', async () => {
    const { actor, dialed } = dialer([client(1)]);
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'CALL_ENDED', talkSeconds: 8 });
    await waitFor(actor, (s) => s.matches('redialing'));
    actor.send({ type: 'MARK_ANSWERED' });
    expect(actor.getSnapshot().value).toBe('wrapUp');
    expect(dialed).toHaveLength(1);
  });

  it('skips while paused without dialing, and Resume calls the one it landed on', async () => {
    const { actor, dialed, picks } = dialer([client(1), client(2)]);
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'CALL_ENDED', talkSeconds: 0 });
    await waitFor(actor, (s) => s.matches('redialing'));
    actor.send({ type: 'PAUSE' });
    await waitFor(actor, (s) => s.matches('paused'));
    actor.send({ type: 'NEXT' });
    await waitFor(actor, (s) => s.matches('paused') && s.context.target?.entryId === 'e2');
    expect(dialed).toEqual(['5552010001']);
    expect(picks.at(-1)).toEqual({ afterEntryId: 'e1' });
    expect(actor.getSnapshot().context.message).toContain('Next up: Client 2');
    actor.send({ type: 'RESUME' });
    await waitFor(actor, (s) => s.matches('calling'));
    expect(dialed).toEqual(['5552010001', '5552010002']);
  });

  it('never dials after Pause, however late it is pressed', async () => {
    const { actor, dialed, cancelled } = dialer([client(1)]);
    const paused = () => waitFor(actor, (s) => s.matches('paused'));
    actor.send({ type: 'START' });
    expect(actor.getSnapshot().value).toBe('picking');
    actor.send({ type: 'PAUSE' });
    await paused();
    actor.send({ type: 'RESUME' }); // back to the same client
    expect(actor.getSnapshot().value).toBe('placing');
    actor.send({ type: 'PAUSE' });
    await paused();
    expect(dialed).toEqual([]);

    actor.send({ type: 'RESUME' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'CALL_ENDED', talkSeconds: 0 });
    await waitFor(actor, (s) => s.matches('redialing'));
    actor.send({ type: 'PAUSE' });
    await paused();
    expect(dialed).toHaveLength(1);

    actor.send({ type: 'RESUME' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'PAUSE' }); // still ringing: the page hangs up
    expect(cancelled).toEqual(['5552010001']);
    actor.send({ type: 'CALL_ENDED', talkSeconds: 0 });
    await paused();
    expect(dialed).toEqual(['5552010001', '5552010001']);
  });

  it('redials the same client when the outcome says so', async () => {
    const { actor, dialed } = dialer([client(1)], { action: 'redial' });
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'CALL_ENDED', talkSeconds: 30 });
    await waitFor(actor, (s) => s.matches('wrapUp'));
    actor.send({ type: 'SAVE', outcome: { outcomeId: 'o', notes: '' } });
    await waitFor(actor, () => dialed.length === 2);
    expect(dialed).toEqual(['5552010001', '5552010001']);
  });

  it('keeps dialing when the agent skips the outcome, or presses Next between tries', async () => {
    const { actor, dialed } = dialer([client(1), client(2), client(3)]);
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'CALL_ENDED', talkSeconds: 30 });
    await waitFor(actor, (s) => s.matches('wrapUp'));
    actor.send({ type: 'CANCEL_OUTCOME' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'CALL_ENDED', talkSeconds: 0 });
    await waitFor(actor, (s) => s.matches('redialing'));
    actor.send({ type: 'NEXT' });
    await waitFor(actor, (s) => s.matches('calling'));
    expect(dialed).toEqual(['5552010001', '5552010002', '5552010003']);
  });

  it('keeps dialing when Back finds nobody above', async () => {
    const { actor, dialed, picks } = dialer([client(1), { kind: 'end', resting: 0 }, client(2)]);
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'BACK' });
    actor.send({ type: 'CALL_ENDED', talkSeconds: 0 });
    await waitFor(actor, (s) => s.matches('calling'));
    expect(picks.slice(1)).toEqual([{ beforeEntryId: 'e1' }, { afterEntryId: 'e1' }]);
    expect(dialed).toEqual(['5552010001', '5552010002']);
  });

  it('remembers that an incoming call stopped it, until the agent pauses or it dials again', async () => {
    const { actor } = dialer([client(1)]);
    const interrupted = () => actor.getSnapshot().context.interrupted;
    actor.send({ type: 'START' });
    actor.send({ type: 'INBOUND' });
    await waitFor(actor, (s) => s.matches('paused'));
    expect(interrupted()).toBe(true);
    actor.send({ type: 'RESUME' });
    await waitFor(actor, (s) => s.matches('calling'));
    expect(interrupted()).toBe(false);
    actor.send({ type: 'CALL_ENDED', talkSeconds: 0 });
    await waitFor(actor, (s) => s.matches('redialing'));
    actor.send({ type: 'INBOUND' });
    await waitFor(actor, (s) => s.matches('paused'));
    actor.send({ type: 'PAUSE' });
    expect(interrupted()).toBe(false);
  });

  it('stays paused when the agent paused, then cancels the outcome', async () => {
    const { actor, dialed } = dialer([client(1), client(2)]);
    actor.send({ type: 'START' });
    await waitFor(actor, (s) => s.matches('calling'));
    actor.send({ type: 'PAUSE' });
    actor.send({ type: 'CALL_ENDED', talkSeconds: 30 });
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
