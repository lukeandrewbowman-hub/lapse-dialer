/** Deals, what they earn, and the weekly pay that follows from them. */
import { z } from 'zod';
import { normalizePhone } from './phone';
import { STATES } from './places';

export const DEAL_STATUSES = ['pending', 'paid', 'failed'] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];

export interface Product {
  id: string;
  name: string;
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
  premiumCents: number;
  soldOn: string;
  underwriting: boolean;
  /** The day a later first payment is for. Null when it was paid the same day. */
  postdate: string | null;
  notes: string | null;
  status: DealStatus;
  /** The Monday of the week it counts in, once someone has said. */
  payWeek: string | null;
  /** Estimates, until the deal goes through. Null when the product has no rate yet. */
  businessCents: number | null;
  agentCents: number | null;
  receivedCents: number | null;
  chargebackCents: number | null;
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
export function commission(p: Pick<Product, 'agentRate' | 'businessRate' | 'months' | 'stateRates'>, premiumCents: number, state: string | null) {
  const rate = (state ? p.stateRates[state] : undefined) ?? p.businessRate;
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

const cents = z.number().int().min(0).max(100_000_00);
const day = z.iso.date();
const monday = day.refine((d) => weekOf(d) === d, 'Pick a Monday');
const state = z.string().refine((s) => STATES.includes(s), 'Pick a state').nullable();
const policy = z.object({ productId: z.uuid(), premiumCents: cents });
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
  postdate: day.nullable(),
  notes: z.string().trim().max(2000),
  /** Only admins can log a deal for someone else. */
  userId: z.uuid().optional(),
});
export const newDealsSchema = deal.extend({ policies: z.array(policy).min(1).max(10) });
export const dealEditSchema = deal.extend({
  ...policy.shape,
  /** Admins only. */
  money: z.object({ agentCents: cents, receivedCents: cents.nullable(), chargebackCents: cents.nullable() }).partial().optional(),
});
export const dealRange = z.object({ since: day, until: day.optional() });

/** `later` moves the deal to next week. `pending` takes an answer back. */
export const dealResultSchema = z.object({ week: monday, result: z.enum([...DEAL_STATUSES, 'later']) });
export const payWeekQuery = z.object({ week: monday });
export const basePaySchema = z.object({ userId: z.uuid(), week: monday, weeklyCents: cents });

const percent = z.number().min(0).max(1000);
export const productSchema = z.object({
  name: z.string().trim().min(1).max(60),
  agentRate: percent.nullable(),
  businessRate: percent.nullable(),
  months: z.number().int().min(1).max(12),
  stateRates: z.record(z.string(), percent).refine((r) => Object.keys(r).every((s) => STATES.includes(s)), 'Pick a state'),
  active: z.boolean(),
}).partial().strict();

export type DealEdit = z.input<typeof dealEditSchema>;
export type NewDeals = z.input<typeof newDealsSchema>;
