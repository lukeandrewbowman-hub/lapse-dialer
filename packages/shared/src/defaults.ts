export const OUTCOME_COLORS = { green: 'Bright green', light: 'Light green', yellow: 'Yellow', red: 'Red', gray: 'Gray' } as const;
export type OutcomeColor = keyof typeof OUTCOME_COLORS;

export interface OutcomeDefault {
  name: string;
  isFinal: boolean;
  countsAsAnswered: boolean;
  movesTo: 'converted' | 'dnc' | null;
  needsCallbackTime: boolean;
  /** The agent says when the payments are, and someone answers on the outcome's page whether they went through. */
  needsPaymentDate: boolean;
  /** Saved by itself when the agent doesn't answer the question. Exactly one outcome has this. */
  autoSave: boolean;
  color: OutcomeColor | null;
  /** Has its own page in the menu, with everyone's results. */
  tracked: boolean;
  /** The agent says which policies, and they are logged as a new deal with its commission. */
  logsDeal: boolean;
}

const outcome = (name: string, o: Partial<OutcomeDefault> = {}): OutcomeDefault => ({
  name,
  isFinal: true,
  countsAsAnswered: true,
  movesTo: null,
  needsCallbackTime: false,
  needsPaymentDate: false,
  autoSave: false,
  color: null,
  tracked: false,
  logsDeal: false,
  ...o,
});

/** Seeded into the outcomes table; an admin can edit them afterward. Order is display order. */
export const DEFAULT_OUTCOMES: readonly OutcomeDefault[] = [
  outcome('Payment fixed', { movesTo: 'converted', needsPaymentDate: true, color: 'green', tracked: true }),
  outcome('Already paid', { color: 'green' }),
  outcome('Will pay', { color: 'light' }),
  outcome('Callback scheduled', { needsCallbackTime: true, color: 'yellow' }),
  outcome('Not interested', { color: 'red' }),
  outcome('Cancelled policy', { color: 'red' }),
  outcome('Switched carriers', { color: 'red' }),
  outcome('Do not call', { movesTo: 'dnc', color: 'red' }),
  outcome('Not in service', { countsAsAnswered: false, color: 'gray' }),
  outcome('Wrong number', { color: 'gray' }),
  outcome('Deceased', { color: 'gray' }),
  outcome('Left voicemail', { isFinal: false, countsAsAnswered: false }),
  outcome('No answer', { isFinal: false, countsAsAnswered: false, autoSave: true }),
  outcome('Other'),
  outcome('Renewal', { movesTo: 'converted', needsPaymentDate: true, color: 'green', tracked: true }),
  outcome('Marketplace transfer', { needsPaymentDate: true, color: 'green', tracked: true }),
  outcome('Sold', { color: 'green' }),
  outcome('Reinstated', { movesTo: 'converted', logsDeal: true, color: 'green' }),
];

/** With automatic outcomes on, the agent is only asked after calls at least this long. */
export const ASK_AFTER_SECONDS = 120;

/** The campaign for callbacks to people in no other list. */
export const CALLBACK_LIST = 'Callbacks';
/** An agent's callbacks are at least this far apart. */
export const CALLBACK_MINUTES = 30;

export const DEFAULT_SETTINGS = {
  callingHours: { start: 8, end: 21 },
  answeredTalkSeconds: 20,
  streakMinutes: 15,
  claimMinutes: 20,
  redialMinutes: 60,
  maxTries: 3,
  graceDays: 31,
  outcomeAutoSaveSeconds: 30,
} as const;

export interface Settings {
  callingHours: { start: number; end: number };
  answeredTalkSeconds: number;
  streakMinutes: number;
  claimMinutes: number;
  redialMinutes: number;
  maxTries: number;
  graceDays: number;
  outcomeAutoSaveSeconds: number;
}

/** What an outcome does, in the words an admin picks from. */
export const OUTCOME_KINDS = {
  done: { label: 'Answered, finished', isFinal: true, countsAsAnswered: true, movesTo: null, needsCallbackTime: false, needsPaymentDate: false, logsDeal: false },
  saved: { label: 'Saved the policy', isFinal: true, countsAsAnswered: true, movesTo: 'converted', needsCallbackTime: false, needsPaymentDate: true, logsDeal: false },
  payment: { label: 'Took a payment', isFinal: true, countsAsAnswered: true, movesTo: null, needsCallbackTime: false, needsPaymentDate: true, logsDeal: false },
  callback: { label: 'Call back later', isFinal: true, countsAsAnswered: true, movesTo: null, needsCallbackTime: true, needsPaymentDate: false, logsDeal: false },
  retry: { label: 'Not reached, try again', isFinal: false, countsAsAnswered: false, movesTo: null, needsCallbackTime: false, needsPaymentDate: false, logsDeal: false },
  dnc: { label: 'Never call again', isFinal: true, countsAsAnswered: true, movesTo: 'dnc', needsCallbackTime: false, needsPaymentDate: false, logsDeal: false },
  deal: { label: 'Reinstated or sold: log a deal', isFinal: true, countsAsAnswered: true, movesTo: 'converted', needsCallbackTime: false, needsPaymentDate: false, logsDeal: true },
} as const;
export type OutcomeKind = keyof typeof OUTCOME_KINDS;

export function outcomeKind(o: Pick<OutcomeDefault, 'isFinal' | 'movesTo' | 'needsCallbackTime' | 'needsPaymentDate' | 'logsDeal'>): OutcomeKind {
  if (o.logsDeal) return 'deal';
  if (o.needsCallbackTime) return 'callback';
  if (o.movesTo) return o.movesTo === 'dnc' ? 'dnc' : 'saved';
  if (o.needsPaymentDate) return 'payment';
  return o.isFinal ? 'done' : 'retry';
}

/** A new outcome's color, until an admin picks another. */
export const kindColor = (kind: OutcomeKind): OutcomeColor | null => ({ saved: 'green', payment: 'light', callback: 'yellow', dnc: 'red', deal: 'green', done: null, retry: null } as const)[kind];
