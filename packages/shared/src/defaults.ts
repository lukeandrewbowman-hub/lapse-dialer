export interface OutcomeDefault {
  name: string;
  isFinal: boolean;
  countsAsAnswered: boolean;
  movesTo: 'converted' | 'dnc' | null;
  needsCallbackTime: boolean;
}

const outcome = (name: string, o: Partial<OutcomeDefault> = {}): OutcomeDefault => ({
  name,
  isFinal: true,
  countsAsAnswered: true,
  movesTo: null,
  needsCallbackTime: false,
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
  outcome('No answer', { isFinal: false, countsAsAnswered: false }),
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
