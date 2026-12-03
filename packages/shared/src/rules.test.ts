import { describe, expect, it } from 'vitest';
import { DEFAULT_OUTCOMES } from './defaults';
import { afterCall, applyOutcome, nextTryNumber, pickNext, pickPrevious, withinCallingHours, type QueueItem } from './rules';

const now = new Date('2026-12-02T18:00:00Z');
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
const item = (id: string, o: Partial<QueueItem> = {}): QueueItem => ({ id, status: 'new', tries: 0, callbackAt: null, dnc: false, claimedBy: null, ...o });
const outcome = (name: string) => DEFAULT_OUTCOMES.find((o) => o.name === name)!;

describe('attempt streaks', () => {
  const base = { status: 'in_progress' as const, tries: 2, callbackAt: null };
  it('counts back-to-back dials', () => expect(nextTryNumber({ ...base, lastDialedAt: minutesAgo(5) }, 15, now)).toBe(3));
  it('starts over after a 15-minute gap', () => expect(nextTryNumber({ ...base, lastDialedAt: minutesAgo(16) }, 15, now)).toBe(1));
  it('starts over for a new or finished client', () => {
    expect(nextTryNumber({ ...base, status: 'new', lastDialedAt: null }, 15, now)).toBe(1);
    expect(nextTryNumber({ ...base, status: 'done', lastDialedAt: minutesAgo(1) }, 15, now)).toBe(1);
  });
});

describe('outcomes', () => {
  it('never redials a final outcome', () => {
    expect(applyOutcome(outcome('Not interested'), 1, 3)).toEqual({ status: 'answered', tries: 1, action: 'next' });
    expect(applyOutcome(outcome('Payment fixed'), 1, 3).status).toBe('converted');
    expect(applyOutcome(outcome('Do not call'), 1, 3).status).toBe('dnc');
  });
  it('redials no answer until the last try', () => {
    expect(applyOutcome(outcome('No answer'), 2, 3)).toMatchObject({ status: 'in_progress', action: 'redial' });
    expect(applyOutcome(outcome('Left voicemail'), 3, 3)).toMatchObject({ status: 'done', action: 'next' });
  });
  it('puts a callback back in the queue with fresh tries', () => {
    expect(applyOutcome(outcome('Callback scheduled'), 3, 3)).toEqual({ status: 'callback', tries: 0, action: 'next' });
  });
  it('counts 20 seconds of talk as answered', () => {
    expect(afterCall(20, 1, 3, 20)).toMatchObject({ answered: true, status: 'answered' });
    expect(afterCall(19, 3, 3, 20)).toMatchObject({ answered: false, lastTry: true, status: 'done' });
  });
});

describe('picking the next client', () => {
  const o = { maxTries: 3, now };
  it('takes due callbacks first, soonest first', () => {
    const items = [item('a'), item('b', { status: 'callback', callbackAt: minutesAgo(1) }), item('c', { status: 'callback', callbackAt: minutesAgo(9) })];
    expect(pickNext(items, o)).toMatchObject({ kind: 'client', item: { id: 'c' }, callback: true });
  });
  it('skips callbacks not yet due, finished, claimed and do-not-call clients', () => {
    const items = [
      item('a', { status: 'callback', callbackAt: new Date(now.getTime() + 60_000) }),
      item('b', { status: 'answered' }),
      item('c', { claimedBy: 'Sam' }),
      item('d', { dnc: true }),
      item('e', { status: 'in_progress', tries: 3 }),
      item('f'),
    ];
    expect(pickNext(items, o)).toMatchObject({ kind: 'client', item: { id: 'f' } });
  });
  it('continues below the client just called', () => {
    expect(pickNext([item('a'), item('b'), item('c')], { ...o, afterId: 'b' })).toMatchObject({ item: { id: 'c' } });
    expect(pickNext([item('a'), item('b')], { ...o, afterId: 'b' })).toEqual({ kind: 'end', resting: 0 });
  });
  it('starts on the chosen client even if finished, but not on a busy or blocked one', () => {
    expect(pickNext([item('a'), item('b', { status: 'answered' })], { ...o, startId: 'b' })).toMatchObject({ kind: 'client', item: { id: 'b' } });
    expect(pickNext([item('a', { claimedBy: 'Sam' })], { ...o, startId: 'a' })).toMatchObject({ kind: 'busy', by: 'Sam' });
    expect(pickNext([item('a', { dnc: true })], { ...o, startId: 'a' })).toMatchObject({ kind: 'blocked' });
  });
  it('goes back past do-not-call clients', () => {
    expect(pickPrevious([item('a'), item('b', { dnc: true }), item('c')], 'c')).toMatchObject({ item: { id: 'a' } });
    expect(pickPrevious([item('a')], 'a')).toEqual({ kind: 'end', resting: 0 });
  });
});

describe('calling hours', () => {
  const hours = { start: 8, end: 21 };
  it("uses the client's own time zone", () => {
    const at = new Date('2026-12-02T13:30:00Z'); // 8:30 am New York, 5:30 am Los Angeles
    expect(withinCallingHours('America/New_York', at, hours)).toBe(true);
    expect(withinCallingHours('America/Los_Angeles', at, hours)).toBe(false);
  });
  it('stops at 9 pm', () => {
    expect(withinCallingHours('America/Chicago', new Date('2026-12-03T03:00:00Z'), hours)).toBe(false); // 9:00 pm
    expect(withinCallingHours('America/Chicago', new Date('2026-12-03T02:59:00Z'), hours)).toBe(true);
  });
});
