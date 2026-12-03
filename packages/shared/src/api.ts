/** Request schemas and response shapes shared by the page and the server. */
import { z } from 'zod';
import type { EntryStatus } from './rules';
import { isTimeZone } from './rules';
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
  policies: { id: string; product: string | null; premiumCents: number | null; lapseDate: string | null; lastPayment: string | null; campaign: string }[];
  notes: { id: string; body: string; by: string | null; at: string }[];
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
