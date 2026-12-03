/** Request schemas and response shapes shared by the page and the server. */
import { z } from 'zod';
import type { EntryStatus } from './rules';
import { isTimeZone } from './rules';
import { IMPORT_FIELD_KEYS, type ImportField } from './import';
import { normalizePhone } from './phone';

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

export const nextSchema = z.object({
  sort: z.enum(SORTS).default('urgent'),
  startEntryId: id.optional(),
  afterEntryId: id.optional(),
});
export const prevSchema = z.object({ sort: z.enum(SORTS).default('urgent'), beforeEntryId: id });

const timeZone = z.string().max(60).refine(isTimeZone, 'Unknown time zone');
export const startCallSchema = z.union([
  z.object({ source: z.literal('dialer'), entryId: id, timeZone }),
  z.object({ source: z.literal('softphone'), phone }),
  z.object({ source: z.literal('inbound'), phone }),
]);
export const endCallSchema = z.object({
  talkSeconds: z.number().int().min(0).max(86_400),
  movedOn: z.boolean().default(false),
});
export const outcomeSchema = z.object({
  outcomeId: id,
  notes: z.string().trim().max(5000).default(''),
  callbackAt: z.iso.datetime({ offset: true }).optional(),
});

const short = z.string().trim().max(300).nullable();
const date = z.iso.date().nullable();
const importRow = z.object({
  phone, firstName: short, lastName: short, email: short, address: short, city: short, state: z.string().length(2).nullable(), zip: short, dob: date,
  product: short, paidTo: date, lapseDate: date, premium: short, paymentStatus: short, lastPayment: date,
  raw: z.record(z.string().max(300), z.string().max(2000)),
});
const heads = z.array(z.string().max(300)).min(1).max(300);
export const importSchema = z.object({
  name,
  carrier: z.string().trim().max(100).nullable(),
  /** Created if it doesn't exist yet. */
  folder: z.string().trim().max(100).nullable(),
  fileName: z.string().max(300),
  rowsIn: z.number().int().min(0),
  heads,
  mapping: z.partialRecord(z.enum(IMPORT_FIELD_KEYS), z.number().int().min(0)),
  rows: z.array(importRow).min(1, 'No rows to import').max(20_000, 'Import at most 20,000 rows at a time'),
});
export const savedMappingSchema = z.object({ heads });
export const matchSchema = z.object({
  fileName: z.string().max(300),
  missing: z.array(z.enum(IMPORT_FIELD_KEYS)).min(1),
  columns: z.array(z.object({ index: z.number().int().min(0), head: z.string().max(300), samples: z.array(z.string().max(60)).max(5) })).min(1).max(120),
});
export const noteSchema = z.object({ body: z.string().trim().min(1).max(5000) });
export const productNameSchema = z.object({ code: z.string().trim().toUpperCase().min(1).max(100), name: z.string().trim().max(60) });

export type ImportBody = z.input<typeof importSchema>;
export type MatchBody = z.input<typeof matchSchema>;
export interface ImportResult {
  campaignId: string;
  clients: number;
  policies: number;
}
export interface SavedMapping {
  mapping: Partial<Record<ImportField, number>>;
  carrier: string | null;
}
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
  sold: string;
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
  status: EntryStatus;
  tries: number;
  outcome: string | null;
  callbackAt: string | null;
  dnc: boolean;
  claimedBy: string | null;
  kinds: string[];
  lapseDate: string | null;
  dials: number;
  today: number;
}

export interface Target {
  entryId: string;
  name: string;
  phone: string;
  tryNo: number;
  callback: boolean;
}

export type NextResult =
  | { kind: 'client'; target: Target }
  | { kind: 'busy'; entryId: string; name: string; by: string }
  | { kind: 'blocked'; entryId: string; name: string }
  | { kind: 'end' };

export type StartCallResult =
  | { ok: true; callId: string; tryNo: number; maxTries: number }
  | { ok: false; reason: 'hours' | 'dnc' | 'busy'; message: string };

export interface EndCallResult {
  answered: boolean;
  lastTry: boolean;
  talkSeconds: number;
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
  policies: { id: string; code: string | null; kind: string | null; premiumCents: number | null; lapseDate: string | null; lastPayment: string | null; paymentStatus: string | null; campaign: string }[];
  notes: Note[];
  calls: { id: string; at: string; by: string | null; talkSeconds: number | null; outcome: string | null; direction: 'out' | 'in' }[];
}

export interface Stats {
  dials: number;
  answered: number;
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
