import { sql } from 'drizzle-orm';
import {
  bigint, boolean, date, doublePrecision, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import { ENTRY_STATUSES, ROLES, type DealStatus, type OutcomeColor, type PaidPolicy } from '@npd/shared';

const id = () => uuid().primaryKey().defaultRandom();
const at = () => timestamp({ withTimezone: true });
const createdAt = () => at().notNull().defaultNow();
const updatedAt = () => at().notNull().defaultNow().$onUpdate(() => new Date());

export const roleEnum = pgEnum('role', ROLES);
export const entryStatus = pgEnum('entry_status', ENTRY_STATUSES);
export const callDirection = pgEnum('call_direction', ['out', 'in']);
export const callSource = pgEnum('call_source', ['dialer', 'softphone', 'inbound']);
export const movesTo = pgEnum('moves_to', ['converted', 'dnc']);

/* ───────── logins (columns required by Better Auth) ───────── */

export const users = pgTable('users', {
  id: id(),
  email: text().notNull().unique(),
  name: text().notNull(),
  emailVerified: boolean().notNull().default(false),
  image: text(),
  role: roleEnum().notNull().default('agent'),
  ctmUserId: text(),
  /** Calls to each client before moving on. Empty means whatever the campaign says. */
  maxTries: integer(),
  /** Seconds before an unanswered call's outcome saves itself. Empty means the team's. */
  outcomeAutoSaveSeconds: integer(),
  /** On voicemail: leave a message on the last try, or never. */
  voicemail: text().$type<'last' | 'never'>().notNull().default('last'),
  active: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

const userRef = () => uuid().references(() => users.id, { onDelete: 'set null' });
const ownedByUser = () => uuid().notNull().references(() => users.id, { onDelete: 'cascade' });

export const sessions = pgTable('sessions', {
  id: id(),
  userId: ownedByUser(),
  token: text().notNull().unique(),
  expiresAt: at().notNull(),
  ipAddress: text(),
  userAgent: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.userId)]);

export const accounts = pgTable('accounts', {
  id: id(),
  userId: ownedByUser(),
  accountId: text().notNull(),
  providerId: text().notNull(),
  accessToken: text(),
  refreshToken: text(),
  idToken: text(),
  accessTokenExpiresAt: at(),
  refreshTokenExpiresAt: at(),
  scope: text(),
  password: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.userId)]);

export const verifications = pgTable('verifications', {
  id: id(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: at().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.identifier)]);

export const rateLimits = pgTable('rate_limits', {
  id: id(),
  key: text().notNull().unique(),
  count: integer().notNull(),
  lastRequest: bigint({ mode: 'number' }).notNull(),
});

/* ───────── campaigns and clients ───────── */

export const campaignFolders = pgTable('campaign_folders', {
  id: id(),
  name: text().notNull().unique(),
  sortOrder: integer().notNull().default(0),
});

export const campaigns = pgTable('campaigns', {
  id: id(),
  folderId: uuid().references(() => campaignFolders.id, { onDelete: 'set null' }),
  name: text().notNull(),
  carrier: text(),
  sourceFile: text(),
  maxTries: integer().notNull().default(3),
  archivedAt: at(),
  createdBy: userRef(),
  createdAt: createdAt(),
});

export const clients = pgTable('clients', {
  id: id(),
  phone: text().notNull().unique(),
  firstName: text(),
  lastName: text(),
  email: text(),
  address: text(),
  city: text(),
  state: text(),
  zip: text(),
  county: text(),
  dob: date(),
  timezone: text(),
  createdAt: createdAt(),
});

export const outcomes = pgTable('outcomes', {
  id: id(),
  name: text().notNull().unique(),
  isFinal: boolean().notNull(),
  countsAsAnswered: boolean().notNull(),
  movesTo: movesTo(),
  needsCallbackTime: boolean().notNull().default(false),
  autoSave: boolean().notNull().default(false),
  color: text().$type<OutcomeColor>(),
  tracked: boolean().notNull().default(false),
  needsPaymentDate: boolean().notNull().default(false),
  logsDeal: boolean().notNull().default(false),
  sortOrder: integer().notNull().default(0),
  active: boolean().notNull().default(true),
});

export const campaignEntries = pgTable('campaign_entries', {
  id: id(),
  campaignId: uuid().notNull().references(() => campaigns.id, { onDelete: 'cascade' }),
  clientId: uuid().notNull().references(() => clients.id, { onDelete: 'cascade' }),
  position: integer().notNull(),
  status: entryStatus().notNull().default('new'),
  tries: integer().notNull().default(0),
  streakStartedAt: at(),
  lastDialedAt: at(),
  callbackAt: at(),
  /** Who the callback is for, and what to call about. */
  callbackBy: userRef(),
  callbackNote: text(),
  claimedBy: userRef(),
  claimedUntil: at(),
  outcomeId: uuid().references(() => outcomes.id),
  outcomeAt: at(),
}, (t) => [
  uniqueIndex().on(t.campaignId, t.clientId),
  index().on(t.campaignId, t.status, t.position),
  index().on(t.callbackAt).where(sql`callback_at is not null`),
]);

export const entryPolicies = pgTable('entry_policies', {
  id: id(),
  entryId: uuid().notNull().references(() => campaignEntries.id, { onDelete: 'cascade' }),
  productCode: text(),
  productKind: text(),
  premiumCents: integer(),
  lapseDate: date(),
  /** Set when the carrier gave no lapse date, so ours is only an estimate. */
  paidTo: date(),
  lastPayment: date(),
  lastPaymentAmountCents: integer(),
  paymentStatus: text(),
  raw: jsonb().notNull().default({}),
}, (t) => [index().on(t.entryId)]);

export const calls = pgTable('calls', {
  id: id(),
  entryId: uuid().references(() => campaignEntries.id, { onDelete: 'set null' }),
  clientId: uuid().references(() => clients.id, { onDelete: 'set null' }),
  userId: userRef(),
  direction: callDirection().notNull(),
  fromNumber: text(),
  toNumber: text(),
  ctmCallId: text().unique(),
  startedAt: createdAt(),
  answeredAt: at(),
  endedAt: at(),
  talkSeconds: integer(),
  outcomeId: uuid().references(() => outcomes.id),
  notes: text(),
  source: callSource().notNull(),
}, (t) => [index().on(t.clientId, t.startedAt.desc()), index().on(t.userId, t.startedAt)]);

/** Every final outcome and who got it, whether or not there was a call. Corrections replace the first try. */
export const outcomeLog = pgTable('outcome_log', {
  id: id(),
  userId: ownedByUser(),
  clientId: uuid().notNull().references(() => clients.id, { onDelete: 'cascade' }),
  outcomeId: uuid().notNull().references(() => outcomes.id),
  callId: uuid().references(() => calls.id, { onDelete: 'set null' }),
  campaignId: uuid().references(() => campaigns.id, { onDelete: 'set null' }),
  at: createdAt(),
  paymentDate: date(),
  /** Any payments after the first. */
  morePayments: jsonb().$type<string[]>().notNull().default([]),
  paid: boolean(),
  paidAt: at(),
  /** The regular draft after the back payment, and whether it went through. */
  nextDraft: date(),
  nextPaid: boolean(),
  /** What the payments were for, with the commission saved. */
  policies: jsonb().$type<PaidPolicy[]>().notNull().default([]),
  /** Don't ask whether it went through until this day. */
  laterOn: date(),
}, (t) => [index().on(t.at)]);

/** What agents sell, and what it pays. */
export const products = pgTable('products', {
  id: id(),
  name: text().notNull().unique(),
  /** Who pays us, for the totals. */
  carrier: text().notNull().default('Other'),
  /** Paid every month while the policy lasts. The rates are then dollars, not percentages. */
  monthly: boolean().notNull().default(false),
  agentRate: doublePrecision(),
  businessRate: doublePrecision(),
  months: integer().notNull().default(9),
  stateRates: jsonb().$type<Record<string, number>>().notNull().default({}),
  sortOrder: integer().notNull().default(0),
  active: boolean().notNull().default(true),
});

/** One row per policy sold. The amounts are kept once it goes through, so new rates never change past pay. */
export const deals = pgTable('deals', {
  id: id(),
  userId: ownedByUser(),
  client: text().notNull(),
  phone: text(),
  state: text(),
  productId: uuid().notNull().references(() => products.id),
  premiumCents: integer().notNull(),
  soldOn: date().notNull(),
  underwriting: boolean().notNull().default(false),
  postdate: date(),
  notes: text(),
  status: text().$type<DealStatus>().notNull().default('pending'),
  payWeek: date(),
  businessCents: integer(),
  agentCents: integer(),
  receivedCents: integer(),
  chargebackCents: integer(),
  /** When a policy that pays monthly was cancelled. */
  endedOn: date(),
  startsOn: date(),
  paidTo: date(),
  chargedBackOn: date(),
  /** A lapsed policy put back in force: a new deal, with new commission. */
  reinstated: boolean().notNull().default(false),
  createdAt: createdAt(),
}, (t) => [index().on(t.soldOn), index().on(t.payWeek)]);

/** No longer used: base pay isn't kept here. */
export const basePay = pgTable('base_pay', {
  id: id(),
  userId: ownedByUser(),
  startsOn: date().notNull(),
  weeklyCents: integer().notNull(),
}, (t) => [uniqueIndex().on(t.userId, t.startsOn)]);

export const clientNotes = pgTable('client_notes', {
  id: id(),
  clientId: uuid().notNull().references(() => clients.id, { onDelete: 'cascade' }),
  userId: userRef(),
  body: text().notNull(),
  createdAt: createdAt(),
}, (t) => [index().on(t.clientId)]);

export const doNotCall = pgTable('do_not_call', {
  phone: text().primaryKey(),
  reason: text(),
  addedBy: userRef(),
  addedAt: createdAt(),
});

export const importJobs = pgTable('import_jobs', {
  id: id(),
  campaignId: uuid().references(() => campaigns.id, { onDelete: 'set null' }),
  userId: userRef(),
  fileName: text().notNull(),
  rowsIn: integer().notNull(),
  rowsKept: integer().notNull(),
  rowsSkipped: integer().notNull(),
  mapping: jsonb().notNull(),
  createdAt: createdAt(),
});

/** No longer used: files are read without anyone choosing columns. */
export const columnMappings = pgTable('column_mappings', {
  id: id(),
  signature: text().notNull().unique(),
  mapping: jsonb().notNull(),
  carrier: text(),
  updatedAt: updatedAt(),
});

export const productNames = pgTable('product_names', {
  code: text().primaryKey(),
  displayName: text().notNull(),
  kind: text(),
  updatedBy: userRef(),
});

export const tldCache = pgTable('tld_cache', {
  phone: text().primaryKey(),
  payload: jsonb().notNull(),
  fetchedAt: createdAt(),
});

export const smsMessages = pgTable('sms_messages', {
  id: id(),
  clientId: uuid().references(() => clients.id, { onDelete: 'set null' }),
  userId: userRef(),
  fromNumber: text().notNull(),
  toNumber: text().notNull(),
  body: text().notNull(),
  ctmStatus: text(),
  createdAt: createdAt(),
});

export const settings = pgTable('settings', {
  key: text().primaryKey(),
  value: jsonb().notNull(),
});

export const auditLog = pgTable('audit_log', {
  id: id(),
  userId: userRef(),
  action: text().notNull(),
  targetType: text().notNull(),
  targetId: text(),
  detail: jsonb(),
  at: createdAt(),
}, (t) => [index().on(t.at)]);

