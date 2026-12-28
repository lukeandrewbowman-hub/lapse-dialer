/** Request schemas and response shapes shared by the page and the server. */
import { z } from 'zod';
import type { EntryStatus } from './rules';
import { OUTCOME_COLORS, OUTCOME_KINDS, type OutcomeColor, type OutcomeKind } from './defaults';
import { isTimeZone } from './rules';
import { IMPORT_FIELD_KEYS, type ImportField } from './import';
import { normalizePhone } from './phone';
import { STATES } from './places';

const name = z.string().trim().min(1).max(100);
const id = z.uuid();
const phone = z.string().transform((value, ctx) => {
  const digits = normalizePhone(value);
  if (!digits) ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit number' });
  return digits ?? '';
});

export const SORTS = ['urgent', 'list'] as const;
export type Sort = (typeof SORTS)[number];

export const campaignSchema = z.object({
  name,
  folderId: id.nullish(),
  carrier: z.string().trim().max(100).nullish(),
  maxTries: z.number().int().min(1).max(5).optional(),
});
export const campaignEditSchema = campaignSchema.partial().extend({ archived: z.boolean().optional() }).strict();
export const folderSchema = z.object({ name });

export const addEntrySchema = z.object({
  campaignId: id,
  name,
  phone,
  product: z.string().trim().max(100).optional(),
  lapseDate: z.iso.date().optional(),
});

const timeZone = z.string().max(60).refine(isTimeZone, 'Unknown time zone');
export const nextSchema = z.object({
  /** The agent's, for clients whose own time zone we don't know. */
  timeZone: timeZone.optional(),
  sort: z.enum(SORTS).default('urgent'),
  startEntryId: id.optional(),
  afterEntryId: id.optional(),
});
export const prevSchema = z.object({ sort: z.enum(SORTS).default('urgent'), beforeEntryId: id });

export const startCallSchema = z.union([
  z.object({ source: z.literal('dialer'), entryId: id, timeZone }),
  z.object({ source: z.literal('softphone'), phone }),
  z.object({ source: z.literal('inbound'), phone }),
]);
export const endCallSchema = z.object({
  talkSeconds: z.number().int().min(0).max(86_400),
  movedOn: z.boolean().default(false),
  /** The agent pressed Answered, so they want to pick the outcome themselves. */
  ask: z.boolean().default(false),
  /** The dialer heard a voicemail greeting and hung up. */
  voicemail: z.boolean().optional(),
});
/** A policy a payment was for. `id` is its row in a carrier's file, when it is in one. */
const chosenPolicy = z.object({
  id: id.optional(),
  name: z.string().trim().min(1).max(100),
  premiumCents: z.number().int().min(0).max(100_000_00),
  months: z.number().int().min(1).max(12),
  carrier: z.string().max(100).optional(),
  /** When it was sold, to know how much of the commission is already earned. */
  sold: z.iso.date().optional(),
});
export type ChosenPolicy = z.output<typeof chosenPolicy>;
/** With the commission that was saved, worked out when the outcome was. Null when we don't know the rate. */
export interface PaidPolicy extends ChosenPolicy {
  savedCents: number | null;
  takenBackOn: string | null;
}

export const outcomeSchema = z.object({
  outcomeId: id,
  notes: z.string().trim().max(5000).default(''),
  callbackAt: z.iso.datetime({ offset: true }).optional(),
  /** Who the callback is for, when it isn't whoever took the call. */
  callbackFor: id.optional(),
  payments: z.array(z.iso.date()).max(12).default([]),
  nextDraft: z.iso.date().optional(),
  policies: z.array(chosenPolicy).max(20).default([]),
  /** Where the client lives, which sets the commission. Kept on their file. */
  state: z.string().refine((s) => STATES.includes(s), 'Pick a state').optional(),
  /** On top of another result that day, not instead of it. */
  extra: z.boolean().optional(),
});

/** For anyone, in a list or not. The name is kept when they are new to us. */
export const clientOutcomeSchema = outcomeSchema.extend({ name: z.string().trim().max(100).default('') });

/** A callback for anyone, with or without a call first. */
export const callbackSchema = z.object({
  /** Their place in a list, when one is open. Otherwise it is found by phone number. */
  entryId: id.optional(),
  name: z.string().trim().max(100).default(''),
  phone,
  callbackAt: z.iso.datetime({ offset: true }),
  /** Who it is for, when it isn't whoever makes it. */
  callbackFor: id.optional(),
  notes: z.string().trim().max(5000).default(''),
});

export const callbackEditSchema = callbackSchema.pick({ callbackAt: true, callbackFor: true, notes: true });

const short = z.string().trim().max(300).nullable();
const date = z.iso.date().nullable();
const importRow = z.object({
  phone, firstName: short, lastName: short, email: short, address: short, city: short, state: z.string().length(2).nullable(), zip: short, dob: date,
  product: short, paidTo: date, lapseDate: date, premium: short, paymentStatus: short, lastPayment: date,
  raw: z.record(z.string().max(300), z.string().max(2000)),
});
export const importSchema = z.object({
  campaignId: z.uuid().optional(),
  name,
  carrier: z.string().trim().max(100).nullable(),
  /** Created if it doesn't exist yet. */
  folder: z.string().trim().max(100).nullable(),
  fileName: z.string().max(300),
  rowsIn: z.number().int().min(0),
  mapping: z.partialRecord(z.enum(IMPORT_FIELD_KEYS), z.number().int().min(0)),
  rows: z.array(importRow).min(1, 'No rows to import').max(20_000, 'Import at most 20,000 rows at a time'),
});
/** Clients whose file has no phone number, to look up in TLD. */
export const findPhonesSchema = z.object({
  people: z.array(z.object({ name: z.string().trim().min(1).max(600), state: z.string().length(2).nullable(), product: short })).min(1).max(5),
});
export const matchSchema = z.object({
  fileName: z.string().max(300),
  missing: z.array(z.enum(IMPORT_FIELD_KEYS)).min(1),
  columns: z.array(z.object({ index: z.number().int().min(0), head: z.string().max(300), samples: z.array(z.string().max(60)).max(5) })).min(1).max(120),
});
export const noteSchema = z.object({ body: z.string().trim().min(1).max(5000) });
export const productNameSchema = z.object({ code: z.string().trim().toUpperCase().min(1).max(100), name: z.string().trim().max(60) });

const whole = (min: number, max: number) => z.number().int().min(min).max(max);
export const settingsSchema = z.object({
  // Federal law allows sales calls from 8 AM to 9 PM where the client lives, so hours can only be made shorter.
  callingHours: z.object({ start: whole(8, 20), end: whole(9, 21) }).refine((h) => h.start < h.end, 'The start must be before the end'),
  answeredTalkSeconds: whole(5, 300),
  streakMinutes: whole(1, 240),
  claimMinutes: whole(5, 120),
  redialMinutes: whole(0, 1440),
  maxTries: whole(1, 5),
  graceDays: whole(0, 90),
  outcomeAutoSaveSeconds: whole(10, 300),
}).partial().strict();

const kind = z.enum(Object.keys(OUTCOME_KINDS) as [OutcomeKind, ...OutcomeKind[]]);
export const newOutcomeSchema = z.object({ name: z.string().trim().min(1).max(40), kind });
const color = z.enum(Object.keys(OUTCOME_COLORS) as [OutcomeColor, ...OutcomeColor[]]).nullable();
export const outcomeEditSchema = newOutcomeSchema.extend({ active: z.boolean(), color, tracked: z.boolean() }).partial().strict();
export const outcomeOrderSchema = z.object({ ids: z.array(id).min(1).max(100) });

export const addDncSchema = z.object({
  phones: z.array(phone).min(1, 'Enter a number').max(10_000, 'Add at most 10,000 numbers at a time'),
  reason: z.string().trim().max(200).optional(),
});
export const dashboardQuery = z.object({ timeZone });
export const trackerQuery = z.object({ since: z.iso.datetime({ offset: true }), until: z.iso.datetime({ offset: true }).optional() });

/** Whether the payments went through, or the new regular draft after them. Null takes an answer back. `later` asks again on that day. */
export const paymentSchema = z.object({ paid: z.boolean().nullable(), draft: z.boolean().default(false), later: z.iso.date().optional() });

export interface TrackedResult {
  id: string;
  at: string;
  userId: string;
  outcomeId: string;
  client: string;
  phone: string;
  campaign: string | null;
  /** The day of each payment. Empty when nobody said, which means the day of the call. */
  payments: string[];
  /** Whether they went through, once someone has answered. */
  paid: boolean | null;
  /** The regular draft from then on, which is often on another day than the back payment. */
  nextDraft: string | null;
  nextPaid: boolean | null;
  /** Put off until this day. */
  later: string | null;
  /** What the payments were for. Empty when nobody said. */
  policies: PaidPolicy[];
  /** Commission the carrier would have taken back, and when. Null unless the outcome saves a policy we know. */
  savedCents: number | null;
  takenBackOn: string | null;
  /** From before the period, and listed because it still needs an answer. */
  old: boolean;
}

/** Everyone's tracked outcomes, from every campaign and from calls outside them. Newest first. */
export interface Tracker {
  /** Those with `needsPaymentDate` have payments to follow up. */
  outcomes: Pick<Outcome, 'id' | 'name' | 'color' | 'movesTo' | 'needsPaymentDate'>[];
  agents: { id: string; name: string }[];
  rows: TrackedResult[];
}
/** Today's day is `today`; each agent and day with calls has one result. */
export interface Dashboard {
  today: string;
  agents: {
    id: string;
    name: string;
    lastCallAt: string | null;
    onCall: { name: string; phone: string; since: string; direction: 'out' | 'in' } | null;
    callbacks: number;
  }[];
  results: { userId: string; day: string; dials: number; answered: number; talkSeconds: number; saved: number }[];
  /** Tracked outcomes, in order. */
  kinds: { id: string; name: string }[];
  /** Each deal and tracked outcome of the last two weeks. `kind` is the outcome, or 'deal'. */
  wins: { userId: string; day: string; kind: string; cents: number; postdated: boolean }[];
}

export interface Callback {
  entryId: string;
  campaignId: string;
  campaign: string;
  name: string;
  phone: string;
  at: string;
  timezone: string | null;
  /** Who it is for, and what to call about. */
  userId: string | null;
  by: string | null;
  notes: string | null;
}

export interface DncPage {
  total: number;
  rows: { phone: string; name: string | null; reason: string | null; by: string | null; at: string }[];
}

export interface AuditRow {
  id: string;
  at: string;
  by: string | null;
  action: string;
  /** The user, campaign or outcome changed, by name, when it still exists. */
  target: string | null;
  detail: Record<string, unknown> | null;
}

export type ImportBody = z.input<typeof importSchema>;
export type MatchBody = z.input<typeof matchSchema>;
export interface ImportResult {
  alreadyInCampaign?: number;
  campaignId: string;
  clients: number;
  policies: number;
}
export type FindPhonesBody = z.input<typeof findPhonesSchema>;
/** One answer per person, in order. `off` when the server has no TLD keys. */
export type FindPhonesResult = { off: true } | { off: false; phones: (string | null)[] };
/** `off` when the server has no Claude key. */
export type MatchResult = { off: true } | { off: false; mapping: Partial<Record<ImportField, number>>; carrier: string | null };

export interface Directory {
  numbers: { id: string; number: string; name: string }[];
  agents: { id: string; name: string; email: string }[];
}

export interface FoundClient {
  phone: string;
  name: string;
  state: string | null;
}

export interface Note {
  id: string;
  body: string;
  by: string | null;
  at: string | null;
  /** A long number is hidden. Showing it is logged. */
  masked: boolean;
}

export interface TldPolicy {
  code: string;
  carrier: string;
  premiumCents: number | null;
  faceCents: number | null;
  /** Empty when TLD has no sold date. */
  sold: string;
  /** TLD says this was only quoted. */
  quoted: boolean;
  extra: [string, string][];
}
export interface TldClient {
  name: string;
  email: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  county: string;
  dob: string;
}
/** `off` when the server has no TLD keys. */
export type TldFile = { state: 'off' | 'missing' } | { state: 'found'; client: TldClient; policies: TldPolicy[]; notes: Note[] };

export interface Outcome {
  id: string;
  name: string;
  isFinal: boolean;
  countsAsAnswered: boolean;
  movesTo: 'converted' | 'dnc' | null;
  needsCallbackTime: boolean;
  needsPaymentDate: boolean;
  logsDeal: boolean;
  autoSave: boolean;
  color: OutcomeColor | null;
  active: boolean;
  tracked: boolean;
}

export interface Folder {
  id: string;
  name: string;
}

export interface Campaign {
  id: string;
  name: string;
  folderId: string | null;
  carrier: string | null;
  maxTries: number;
  archived: boolean;
  total: number;
  toCall: number;
}

export interface QueueEntry {
  id: string;
  clientId: string;
  name: string;
  phone: string;
  timezone: string | null;
  status: EntryStatus;
  tries: number;
  outcome: string | null;
  callbackAt: string | null;
  dnc: boolean;
  claimedBy: string | null;
  kinds: string[];
  lapseDate: string | null;
  /** Set when the lapse date is only our estimate. */
  paidTo: string | null;
  dials: number;
  today: number;
  /** Out of tries with no final outcome: back in the queue at this time, with fresh tries. */
  backAt?: string | null;
}

export interface Target {
  entryId: string;
  name: string;
  phone: string;
  tryNo: number;
  callback: boolean;
  timezone: string | null;
}

export type NextResult =
  | { kind: 'client'; target: Target }
  | { kind: 'busy'; entryId: string; name: string; by: string }
  | { kind: 'blocked'; entryId: string; name: string }
  | { kind: 'end'; resting: number };

export type StartCallResult =
  | { ok: true; callId: string; tryNo: number; maxTries: number }
  | { ok: false; reason: 'hours' | 'dnc' | 'busy'; message: string };

export interface EndCallResult {
  answered: boolean;
  lastTry: boolean;
  talkSeconds: number;
  /** The outcome comes from the recording, so there is nothing to ask. */
  auto: boolean;
}

export interface CallState {
  talkSeconds: number | null;
  answered: boolean;
  /** CTM's own talk time has replaced the time measured in the page. */
  synced: boolean;
}

export interface OutcomeResult {
  action: 'next' | 'redial';
  movedTo: 'converted' | 'dnc' | null;
}

export interface ClientFile {
  phone: string;
  client: { id: string; name: string; email: string | null; address: string | null; city: string | null; state: string | null; zip: string | null } | null;
  dnc: boolean;
  policies: { id: string; code: string | null; kind: string | null; premiumCents: number | null; lapseDate: string | null; paidTo: string | null; lastPayment: string | null; paymentStatus: string | null; campaign: string }[];
  notes: Note[];
  calls: { id: string; at: string; userId: string | null; by: string | null; outcomeId: string | null; talkSeconds: number | null; outcome: string | null; direction: 'out' | 'in'; payments: string[]; nextDraft: string | null; policies: PaidPolicy[] }[];
}

export interface Stats {
  /** Outbound calls; `answered` counts only these. */
  dials: number;
  answered: number;
  /** Incoming calls this agent answered. */
  inbound: number;
  /** Outbound and inbound together. */
  talkSeconds: number;
}

export interface Activity {
  id: string;
  at: string;
  name: string | null;
  phone: string;
  direction: 'out' | 'in';
  talkSeconds: number | null;
  outcome: string | null;
}
