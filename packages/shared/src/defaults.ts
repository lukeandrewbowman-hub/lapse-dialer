export interface OutcomeDefault {
  name: string;
  isFinal: boolean;
  countsAsAnswered: boolean;
  movesTo: 'converted' | 'dnc' | null;
  needsCallbackTime: boolean;
  /** Saved by itself when the agent doesn't answer the question. Exactly one outcome has this. */
  autoSave: boolean;
}

const outcome = (name: string, o: Partial<OutcomeDefault> = {}): OutcomeDefault => ({
  name,
  isFinal: true,
  countsAsAnswered: true,
  movesTo: null,
  needsCallbackTime: false,
  autoSave: false,
  ...o,
});

/** Seeded into the outcomes table; an admin can edit them afterward. Order is display order. */
export const DEFAULT_OUTCOMES: readonly OutcomeDefault[] = [
  outcome('Payment fixed', { movesTo: 'converted' }),
  outcome('Will pay'),
  outcome('Callback scheduled', { needsCallbackTime: true }),
  outcome('Not interested'),
  outcome('Wrong number'),
  outcome('Do not call', { movesTo: 'dnc' }),
  outcome('Left voicemail', { isFinal: false, countsAsAnswered: false }),
  outcome('No answer', { isFinal: false, countsAsAnswered: false, autoSave: true }),
  outcome('Other'),
];

export const DEFAULT_SETTINGS = {
  callingHours: { start: 8, end: 21 },
  answeredTalkSeconds: 20,
  streakMinutes: 15,
  claimMinutes: 20,
  maxTries: 3,
  graceDays: 31,
  outcomeAutoSaveSeconds: 30,
} as const;

export interface Settings {
  callingHours: { start: number; end: number };
  answeredTalkSeconds: number;
  streakMinutes: number;
  claimMinutes: number;
  maxTries: number;
  graceDays: number;
  outcomeAutoSaveSeconds: number;
}

/** What an outcome does, in the words an admin picks from. */
export const OUTCOME_KINDS = {
  done: { label: 'Answered, finished', isFinal: true, countsAsAnswered: true, movesTo: null, needsCallbackTime: false },
  saved: { label: 'Saved the policy', isFinal: true, countsAsAnswered: true, movesTo: 'converted', needsCallbackTime: false },
  callback: { label: 'Call back later', isFinal: true, countsAsAnswered: true, movesTo: null, needsCallbackTime: true },
  retry: { label: 'Not reached, try again', isFinal: false, countsAsAnswered: false, movesTo: null, needsCallbackTime: false },
  dnc: { label: 'Never call again', isFinal: true, countsAsAnswered: true, movesTo: 'dnc', needsCallbackTime: false },
} as const;
export type OutcomeKind = keyof typeof OUTCOME_KINDS;

export function outcomeKind(o: Pick<OutcomeDefault, 'isFinal' | 'movesTo' | 'needsCallbackTime'>): OutcomeKind {
  if (o.needsCallbackTime) return 'callback';
  if (o.movesTo) return o.movesTo === 'dnc' ? 'dnc' : 'saved';
  return o.isFinal ? 'done' : 'retry';
}
