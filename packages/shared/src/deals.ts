/** Deals, what they earn, and the weekly pay that follows from them. */
import { z } from 'zod';
import { toIsoDate } from './import';
import { toCents } from './money';
import { normalizePhone } from './phone';
import { STATES } from './places';
import { kindOf } from './products';
import { isTimeZone } from './rules';

export const DEAL_STATUSES = ['pending', 'paid', 'failed'] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];

export interface Product {
  id: string;
  name: string;
  /** Who pays us, for the totals. */
  carrier: string;
  /** Paid every month while the policy lasts. The rates are then dollars: once for the agent, monthly for the business. */
  monthly: boolean;
  /** The agent's share of one month's premium, in percent. Null until someone says. */
  agentRate: number | null;
  /** What the carrier pays on each month it advances, in percent. Null until someone says. */
  businessRate: number | null;
  months: number;
  /** States where the carrier pays a different percentage. */
  stateRates: Record<string, number>;
  active: boolean;
}

export interface Deal {
  id: string;
  userId: string;
  agent: string;
  client: string;
  phone: string | null;
  state: string | null;
  productId: string;
  product: string;
  carrier: string;
  monthly: boolean;
  premiumCents: number;
  soldOn: string;
  underwriting: boolean;
  /** The day a later first payment is for. Null when it was paid the same day. */
  postdate: string | null;
  /** When coverage starts, and the day it is paid up to, which is also the next draft. */
  startsOn: string | null;
  paidTo: string | null;
  notes: string | null;
  status: DealStatus;
  /** The Monday of the week it counts in, once someone has said. */
  payWeek: string | null;
  /** When a policy that pays monthly was cancelled. */
  endedOn: string | null;
  /** Estimates, until the deal goes through. Null when the product has no rate yet. The business's is each month's when paid monthly. */
  businessCents: number | null;
  agentCents: number | null;
  receivedCents: number | null;
  chargebackCents: number | null;
  chargedBackOn: string | null;
  /** The latest result on Tracking since the deal, such as a payment fixed. */
  since: string | null;
}

export interface DealPage {
  deals: Deal[];
  agents: { id: string; name: string }[];
}

export interface PayWeek {
  /** Still waiting for an answer, or decided in this week. */
  deals: Deal[];
  agents: { id: string; name: string; baseCents: number }[];
}

/** What a deal earns the business and its agent. */
export function commission(p: Pick<Product, 'monthly' | 'agentRate' | 'businessRate' | 'months' | 'stateRates'>, premiumCents: number, state: string | null) {
  const rate = (state ? p.stateRates[state] : undefined) ?? p.businessRate;
  if (p.monthly) return { businessCents: toCents(rate), agentCents: toCents(p.agentRate) };
  return {
    businessCents: rate === null ? null : Math.round((premiumCents * p.months * rate) / 100),
    agentCents: p.agentRate === null ? null : Math.round((premiumCents * p.agentRate) / 100),
  };
}

/** Dates are yyyy-mm-dd. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
/** The Monday of a date's week. */
export const weekOf = (date: string): string => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
/** The week in which a deal's first payment should come in. */
export const dueWeek = (d: Pick<Deal, 'payWeek' | 'postdate' | 'soldOn'>): string => d.payWeek ?? weekOf(d.postdate ?? d.soldOn);

/** "Option 1: Dental, Vision & Hearing" is an option of the product after the colon. */
export function productParts(name: string): { product: string; option: string } {
  const at = name.indexOf(': ');
  return at < 0 ? { product: name, option: '' } : { product: name.slice(at + 2), option: name.slice(0, at) };
}

/** What each client bought from an agent on one day, together. */
export function salesOf(deals: Deal[]): Deal[][] {
  const sales = new Map<string, Deal[]>();
  for (const d of deals) {
    const key = [d.userId, d.soldOn, d.phone, d.client.toLowerCase()].join('|');
    sales.set(key, [...(sales.get(key) ?? []), d]);
  }
  return [...sales.values()];
}

const monthAfter = (month: string) => addDays(`${month}-28`, 5).slice(0, 7);

/** What a deal brings the business in a month (yyyy-mm), after chargebacks. Monthly policies pay from the month they start, or the one after they're sold. */
export function earnedIn(d: Deal, month: string): number {
  if (d.status === 'failed') return 0;
  const paid = (d.postdate ?? d.soldOn).slice(0, 7);
  const start = d.startsOn?.slice(0, 7) ?? monthAfter(d.soldOn.slice(0, 7));
  const first = d.monthly && start > paid ? start : paid;
  const back = month === (d.chargedBackOn?.slice(0, 7) ?? first) ? (d.chargebackCents ?? 0) : 0;
  if (!d.monthly) return (month === first ? (d.receivedCents ?? d.businessCents ?? 0) : 0) - back;
  return (month >= first && (!d.endedOn || month <= d.endedOn.slice(0, 7)) ? (d.businessCents ?? 0) : 0) - back;
}

/** Who pays upfront commission twice a week. */
export const STATEMENT_CARRIER = 'Aetna';
/** The statement a day's payments are on: Thursday's has Sunday to Wednesday, Monday's has Thursday to Saturday. */
export function statementOf(date: string): string {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, day < 4 ? 4 - day : 8 - day);
}

/** Days after the last paid-up day on which the carrier ends a policy and takes back commission. */
const TAKEN_BACK_AFTER = 45;
const monthsBetween = (from: string, to: string) =>
  (+to.slice(0, 4) - +from.slice(0, 4)) * 12 + +to.slice(5, 7) - +from.slice(5, 7) - (to.slice(8) < from.slice(8) ? 1 : 0);

export interface CarrierPolicy {
  productCode: string | null;
  productKind: string | null;
  premiumCents: number | null;
  lapseDate: string | null;
  /** Set when the lapse date is our estimate. */
  paidTo: string | null;
  raw: unknown;
}

/**
 * The commission the carrier takes back when a policy ends: the months it advanced that the client hasn't paid for yet.
 * Matches Aetna's statements of November and December 2026 to the cent. Null when we don't know what the policy pays.
 */
export function atRisk(policy: CarrierPolicy, products: (Pick<Product, 'name' | 'monthly' | 'agentRate' | 'businessRate' | 'months' | 'stateRates'>)[], state: string | null) {
  const raw = Object.entries((policy.raw ?? {}) as Record<string, string>).map(([head, value]) => [head.replace(/[^a-z]/gi, '').toUpperCase(), value] as const);
  const dated = (...heads: string[]) => heads.map((h) => toIsoDate(raw.find(([head]) => head === h)?.[1])).find(Boolean) ?? null;
  const kind = kindOf(policy.productKind) ?? kindOf(policy.productCode);
  const product = kind && products.find((p) => !p.monthly && kindOf(p.name) === kind);
  if (!product || !policy.premiumCents) return null;
  const starts = dated('ORIGEFFDATE', 'EFFECTIVEDATE', 'ISSUEDATE');
  // A commission statement only has the day after the month that went unpaid.
  const due = dated('PREMIUMDUEDATE');
  const paidTo = due ? addDays(due, -30) : (dated('PAIDTODATE') ?? policy.paidTo);
  const paid = starts && (due ? monthsBetween(starts, due) - 1 : paidTo ? monthsBetween(starts, paidTo) : 0);
  const { businessCents } = commission({ ...product, months: Math.max(0, product.months - Math.max(0, paid || 0)) }, policy.premiumCents, state);
  return !businessCents ? null : { cents: businessCents, on: policy.lapseDate && !policy.paidTo ? policy.lapseDate : paidTo && addDays(paidTo, TAKEN_BACK_AFTER) };
}

/** One line of an expected statement. */
export interface StatementLine {
  statement: string;
  /** A deal, commission taken back, or commission that returns because the payment was fixed. */
  kind: 'deal' | 'back' | 'saved';
  date: string;
  client: string;
  phone: string | null;
  detail: string;
  /** Null when it can't count yet. */
  cents: number | null;
}

const cents = z.number().int().min(0).max(100_000_00);
const day = z.iso.date();
const monday = day.refine((d) => weekOf(d) === d, 'Pick a Monday');
const state = z.string().refine((s) => STATES.includes(s), 'Pick a state').nullable();
const deal = z.object({
  client: z.string().trim().min(1).max(100),
  phone: z.string().nullable().transform((value, ctx) => {
    if (!value?.trim()) return null;
    const digits = normalizePhone(value);
    if (!digits) ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit number' });
    return digits;
  }),
  state,
  soldOn: day,
  underwriting: z.boolean(),
  notes: z.string().trim().max(2000),
  /** Only admins can log a deal for someone else. */
  userId: z.uuid().optional(),
});
/** A client's policies, new ones and ones already logged (with an id). */
export const saleSchema = deal.extend({
  policies: z.array(z.object({
    id: z.uuid().optional(),
    productId: z.uuid(),
    premiumCents: cents,
    postdate: day.nullable().default(null),
    startsOn: day.nullable().default(null),
    paidTo: day.nullable().default(null),
    /** Admins only. */
    money: z.object({ agentCents: cents, receivedCents: cents.nullable(), chargebackCents: cents.nullable(), chargedBackOn: day.nullable(), endedOn: day.nullable() }).partial().optional(),
  })).max(20),
  removed: z.array(z.uuid()).max(20).default([]),
});
export const dealRange = z.object({ since: day, until: day.optional() });
export const statementRange = z.object({ since: day, until: day, timeZone: z.string().refine(isTimeZone, 'Unknown time zone') });

/** `later` moves the deal to next week. `pending` takes an answer back. */
export const dealResultSchema = z.object({ week: monday, result: z.enum([...DEAL_STATUSES, 'later']) });
export const payWeekQuery = z.object({ week: monday });
export const basePaySchema = z.object({ userId: z.uuid(), week: monday, weeklyCents: cents });

const percent = z.number().min(0).max(1000);
export const productSchema = z.object({
  name: z.string().trim().min(1).max(60),
  carrier: z.string().trim().min(1).max(30),
  monthly: z.boolean(),
  agentRate: percent.nullable(),
  businessRate: percent.nullable(),
  months: z.number().int().min(1).max(12),
  stateRates: z.record(z.string(), percent).refine((r) => Object.keys(r).every((s) => STATES.includes(s)), 'Pick a state'),
  active: z.boolean(),
}).partial().strict();

export type Sale = z.input<typeof saleSchema>;
