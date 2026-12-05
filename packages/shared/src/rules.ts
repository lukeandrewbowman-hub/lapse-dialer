/** The dialing rules, kept free of any database so both sides can use and test them. */

export const ENTRY_STATUSES = ['new', 'in_progress', 'answered', 'callback', 'done', 'skipped', 'converted', 'dnc'] as const;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];

export interface DialState {
  status: EntryStatus;
  tries: number;
  lastDialedAt: Date | null;
  callbackAt: Date | null;
}

export const callbackDue = (e: Pick<DialState, 'status' | 'callbackAt'>, now: Date): boolean =>
  e.status === 'callback' && !!e.callbackAt && e.callbackAt <= now;

/** Can the auto-dialer pick this client on its own? */
export function isDialable(e: Pick<DialState, 'status' | 'tries' | 'callbackAt'>, maxTries: number, now: Date): boolean {
  if (e.status === 'callback') return callbackDue(e, now);
  return (e.status === 'new' || e.status === 'in_progress') && e.tries < maxTries;
}

/**
 * Which attempt the next dial is. Attempts count back-to-back dials only: after a gap longer than the
 * streak window, after a callback, or when restarting a finished client, it is attempt 1 again.
 */
export function nextTryNumber(e: DialState, streakMinutes: number, now: Date): number {
  if (e.status !== 'in_progress' || !e.lastDialedAt) return 1;
  return now.getTime() - e.lastDialedAt.getTime() > streakMinutes * 60_000 ? 1 : e.tries + 1;
}

export interface OutcomeRule {
  isFinal: boolean;
  countsAsAnswered: boolean;
  movesTo: 'converted' | 'dnc' | null;
  needsCallbackTime: boolean;
}

/** What saving an outcome does to the client's place in the queue. */
export function applyOutcome(o: OutcomeRule, tries: number, maxTries: number): { status: EntryStatus; tries: number; action: 'next' | 'redial' } {
  if (o.needsCallbackTime) return { status: 'callback', tries: 0, action: 'next' };
  if (o.movesTo) return { status: o.movesTo, tries, action: 'next' };
  if (o.isFinal) return { status: o.countsAsAnswered ? 'answered' : 'done', tries, action: 'next' };
  return tries >= maxTries ? { status: 'done', tries, action: 'next' } : { status: 'in_progress', tries, action: 'redial' };
}

/** Where a client stands once a dial ends, before any outcome is picked. */
export function afterCall(talkSeconds: number, tries: number, maxTries: number, answeredSeconds: number) {
  const answered = talkSeconds >= answeredSeconds;
  const lastTry = tries >= maxTries;
  const status: EntryStatus = answered ? 'answered' : lastTry ? 'done' : 'in_progress';
  return { answered, lastTry, status };
}

export interface QueueItem extends Pick<DialState, 'status' | 'tries' | 'callbackAt'> {
  id: string;
  dnc: boolean;
  /** Name of another agent who has this client right now. */
  claimedBy: string | null;
  /** It is too early or too late to call where this client lives. */
  resting?: boolean;
  /** Dialed by anyone lately, or on a call in CTM right now: the dialer comes back later. Start and due callbacks don't wait. */
  waiting?: boolean;
}

export type QueuePick =
  | { kind: 'client'; item: QueueItem; callback: boolean }
  | { kind: 'busy'; item: QueueItem; by: string }
  | { kind: 'blocked'; item: QueueItem }
  /** `resting`: clients left for later because of calling hours, or because they were called lately. */
  | { kind: 'end'; resting: number };

export interface PickOptions {
  maxTries: number;
  now: Date;
  /** The agent pressed Start on this client. */
  startId?: string;
  /** Continue below the client just called. */
  afterId?: string;
}

/** `items` are in queue order. Due callbacks come first, except right after pressing Start. */
export function pickNext(items: QueueItem[], o: PickOptions): QueuePick {
  const open = (x: QueueItem) => !x.dnc && !x.claimedBy && !x.resting;
  const free = (x: QueueItem) => open(x) && !x.waiting;
  if (o.startId) {
    const item = items.find((x) => x.id === o.startId);
    if (item) {
      if (item.claimedBy) return { kind: 'busy', item, by: item.claimedBy };
      if (item.dnc || item.status === 'dnc' || item.status === 'converted') return { kind: 'blocked', item };
      return { kind: 'client', item, callback: callbackDue(item, o.now) };
    }
  } else {
    const due = items
      .filter((x) => callbackDue(x, o.now) && open(x))
      .sort((a, b) => a.callbackAt!.getTime() - b.callbackAt!.getTime())[0];
    if (due) return { kind: 'client', item: due, callback: true };
  }
  const from = o.afterId ? items.findIndex((x) => x.id === o.afterId) + 1 : 0;
  const item = items.slice(from).find((x) => free(x) && isDialable(x, o.maxTries, o.now));
  if (item) return { kind: 'client', item, callback: callbackDue(item, o.now) };
  return { kind: 'end', resting: items.filter((x) => (x.resting || x.waiting) && !x.dnc && !x.claimedBy && isDialable(x, o.maxTries, o.now)).length };
}

/** The Back button: the nearest client above that can be called again. */
export function pickPrevious(items: QueueItem[], beforeId: string): QueuePick {
  const at = items.findIndex((x) => x.id === beforeId);
  for (let i = at - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.dnc || item.status === 'dnc' || item.status === 'converted') continue;
    if (item.claimedBy) return { kind: 'busy', item, by: item.claimedBy };
    return { kind: 'client', item, callback: false };
  }
  return { kind: 'end', resting: 0 };
}

export function hourIn(timeZone: string, at: Date): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(at));
}

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const withinCallingHours = (timeZone: string, at: Date, hours: { start: number; end: number }): boolean => {
  const hour = hourIn(timeZone, at);
  return hour >= hours.start && hour < hours.end;
};

/** 21 → "9 PM" */
export const hourLabel = (hour: number) => `${hour % 12 || 12} ${hour % 24 < 12 ? 'AM' : 'PM'}`;

/** What time it is for the client, such as "3:42 PM". */
export const timeIn = (timeZone: string, at: Date) =>
  new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(at).replace('\u202f', ' ');
