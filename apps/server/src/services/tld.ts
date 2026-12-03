/** Total Lead Domination, read only: nothing here ever sends anything but a GET to /api/egress/. */
import { createHash } from 'node:crypto';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import { maskNumbers, normalizePhone, stateCode, timeZoneFor, toCents, type TldClient, type TldFile, type TldPolicy } from '@npd/shared';
import type { Db } from '../db';
import { clients, tldCache } from '../db/schema';
import type { Env } from '../env';

const BASE = 'https://mkck.tldcrm.com/api/egress/';
const CACHE_MS = 10 * 60_000;

export type Row = Record<string, unknown>;
export interface TldAnswer {
  leads: Row[];
  policies: Row[];
  notes: Row[];
}
/** Someone in TLD with a phone number, and the policies they bought. */
export interface Person {
  phone: string;
  name: string;
  state: string | null;
  policies: string[];
}
export interface Tld {
  lookup(phone: string): Promise<TldAnswer>;
  /** Clients with this last name, plus leads with the whole name when no client has it. */
  people(firstName: string, lastName: string): Promise<Person[]>;
}
class TldRefused extends Error {}

const isRow = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);

/** TLD answers with a list, { response: list }, { response: { results: list or map } } or one record. */
export function rowsOf(answer: unknown): Row[] {
  let r = isRow(answer) && 'response' in answer ? answer.response : answer;
  if (isRow(r) && 'results' in r) r = r.results;
  if (Array.isArray(r)) return r.filter(isRow);
  if (!isRow(r)) return [];
  const values = Object.values(r);
  if (values.length && values.every(isRow)) return values as Row[];
  return Object.keys(r).some((k) => /_id$|phone|name/i.test(k)) ? [r] : [];
}

const LEAD_COLUMNS = /^(lead_id|first_name|last_name|phone|phone2|alt_phone|cell|email|address|address_?[12]|street|city|state|zip|zipcode|zip_code|postal_code|county|dob|date_of_birth|birth_date|notes?|comments?|date_created|date_modified)$/i;
const POLICY_COLUMNS = /premium|face|coverage|benefit|amount|product|carrier|plan|date_sold|sold|effective|issue|status|duration|term|mode|frequency|draft|pay|rider|lead_first_name|lead_last_name|lead_id|policy_id|date_created|date_converted/i;
const POLICY_HIDDEN = /policy_number|commission|cost|cpa|vendor|user_id|agent_id|_hash|token|bank|routing|account|card/i;

const value = (row: Row, match: RegExp, not?: RegExp) => {
  const key = Object.keys(row).find((k) => match.test(k) && !not?.test(k) && row[k] !== null && row[k] !== '');
  return key ? String(row[key]).trim() : '';
};
const leadOf = (row: Row) => value(row, /lead_?\s?id$/i);
const firstWord = (v: unknown) => String(v ?? '').split(/[\s/,]+/)[0]!.toLowerCase().replace(/[^a-z]/g, '');

/** TLD's policy rows don't say which lead they belong to, so they are checked against the client's name. */
export function belongsTo(policy: Row, lead: Row, leadId: string) {
  const id = leadOf(policy);
  if (id) return id === leadId;
  const same = (a: unknown, b: unknown) => !!firstWord(a) && firstWord(a) === firstWord(b);
  return same(policy.lead_first_name, lead.first_name) || same(policy.lead_last_name, lead.last_name);
}

/** One person per phone number, from lead or policy rows. */
export function peopleIn(rows: Row[]): Person[] {
  const people = new Map<string, Person>();
  for (const r of rows) {
    const phone = normalizePhone(r.lead_phone ?? r.phone);
    if (!phone) continue;
    const last = String(r.lead_last_name ?? r.last_name ?? '').replace(/\s*\/\s*[A-Z]{1,4}\s*$/i, '');
    const person = people.get(phone) ?? { phone, name: `${r.lead_first_name ?? r.first_name ?? ''} ${last}`.trim(), state: stateCode(r.lead_state ?? r.state), policies: [] };
    const policy = [r.carrier, r.product, r.date_sold && `sold ${day(r.date_sold)}`].filter(Boolean).join(' ');
    if (policy) person.policies.push(policy);
    people.set(phone, person);
  }
  return [...people.values()];
}

/** Null when the TLD keys aren't set. */
export function createTld(env: Env): Tld | null {
  const { TLD_API_ID: id, TLD_API_KEY: key } = env;
  if (!id || !key) return null;
  const get = async (path: string, params: Record<string, string> = {}) => {
    const response = await fetch(`${BASE}${path}?${new URLSearchParams(params)}`, {
      headers: { 'tld-api-id': id, 'tld-api-key': key },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401 || response.status === 403) throw new TldRefused('TLD refused the API key.');
    if (!response.ok) throw new Error(`TLD answered ${response.status} for ${path}`);
    return (await response.json()) as unknown;
  };

  /** TLD lists its own column names. Asked once; empty when it doesn't say. */
  const columns = new Map<string, Promise<string[]>>();
  const columnsOf = (endpoint: string) => {
    if (!columns.has(endpoint)) {
      const names = new Set<string>();
      const collect = (x: unknown, depth = 0): void => {
        if (depth > 7 || names.size > 4000 || x == null) return;
        const add = (s: string) => /^[a-z][a-z0-9_]{1,50}$/.test(s) && names.add(s);
        if (typeof x === 'string') add(x);
        else if (Array.isArray(x)) x.forEach((y) => collect(y, depth + 1));
        else if (typeof x === 'object') Object.entries(x).forEach(([k, v]) => (add(k), collect(v, depth + 1)));
      };
      columns.set(endpoint, get(`${endpoint}/docs`).then((x) => (collect(x), [...names])).catch(() => {
        columns.delete(endpoint);
        return [];
      }));
    }
    return columns.get(endpoint)!;
  };

  async function rows(endpoint: string, params: Record<string, string>, want: RegExp, hidden?: RegExp) {
    const names = (await columnsOf(endpoint)).filter((k) => want.test(k) && !hidden?.test(k));
    if (names.length >= 3) {
      try {
        const found = rowsOf(await get(endpoint, { ...params, columns: names.join(',') }));
        if (found.length) return found;
      } catch (error) {
        if (error instanceof TldRefused) throw error; // otherwise it disliked a column: ask for its defaults
      }
    }
    return rowsOf(await get(endpoint, params));
  }

  let notesEndpoint: string | null = null;
  async function notesFor(ids: string[]): Promise<Row[]> {
    for (const endpoint of notesEndpoint ? [notesEndpoint] : ['notes', 'lead_notes', 'leads_notes', 'leadnotes', 'comments']) {
      const found = await get(endpoint, { lead_id: ids.join(','), limit: '200' }).then(rowsOf).catch(() => null);
      if (!found?.length) continue;
      let mine = found.filter((n) => ids.includes(leadOf(n)));
      // Rows that don't name a lead only count if TLD really filtered them: a lead that isn't theirs must return nothing.
      if (!mine.length && !found.some(leadOf)) {
        const other = await get(endpoint, { lead_id: '1', limit: '5' }).then(rowsOf).catch(() => [{}]);
        if (!other.length) mine = found;
      }
      if (mine.length) {
        notesEndpoint = endpoint;
        return mine;
      }
    }
    return [];
  }

  return {
    async lookup(phone) {
      const hasPhone = (row: Row) => Object.entries(row).some(([k, v]) => /phone|cell/i.test(k) && normalizePhone(v) === phone);
      let leads: Row[] = [];
      for (const param of ['phone', 'search']) {
        leads = (await rows('leads', { [param]: phone, limit: '50' }, LEAD_COLUMNS)).filter(hasPhone);
        if (leads.length) break;
      }
      const changed = (r: Row) => String(r.date_modified ?? r.date_created ?? '');
      leads = leads.sort((a, b) => changed(b).localeCompare(changed(a))).slice(0, 5);
      const ids = leads.map((l) => String(l.lead_id ?? l.id ?? ''));
      const [policies, notes] = await Promise.all([
        Promise.all(leads.map(async (lead, i) => (ids[i] ? (await rows('policies', { lead_id: ids[i]!, limit: '50' }, POLICY_COLUMNS, POLICY_HIDDEN)).filter((p) => belongsTo(p, lead, ids[i]!)) : []))),
        ids.some(Boolean) ? notesFor(ids.filter(Boolean)) : [],
      ]);
      return { leads, policies: policies.flat(), notes };
    },
    async people(firstName, lastName) {
      const has = (v: unknown, part: string) => String(v ?? '').toLowerCase().includes(part.toLowerCase());
      // On a policy, the client's own columns start with "lead_". If TLD dislikes one, the leads can still be searched.
      const columns = 'lead_first_name,lead_last_name,lead_phone,lead_state,product,carrier,date_sold';
      const policies = await get('policies', { lead_last_name_like: lastName, date_sold_has: '1', limit: '500', columns })
        .then(rowsOf)
        .catch((error): Row[] => {
          if (error instanceof TldRefused) throw error;
          return [];
        });
      const clients = policies.filter((p) => has(p.lead_last_name, lastName));
      if (peopleIn(clients).some((p) => has(p.name, firstName))) return peopleIn(clients);
      // TLD often keeps the middle initial with the first name, so that only has to start the same.
      const leads = rowsOf(await get('leads', { first_name_like_right: firstName, last_name_like: lastName, limit: '500', columns: 'first_name,last_name,phone,state' }));
      return peopleIn([...clients, ...leads.filter((l) => has(l.first_name, firstName) && has(l.last_name, lastName))]);
    },
  };
}

const day = (v: unknown) => String(v ?? '').slice(0, 10).replace(/^0000.*/, '');
const SHOWN = /^(product|carrier|premium|date_sold|lead_.*|policy_id|date_created|date_posted|date_modified)$/i;

/** One policy as agents see it, or null for a row with nothing in it. */
function toPolicy(p: Row): TldPolicy | null {
  const sold = day(p.date_sold || value(p, /sold|effective|issue|converted/i));
  const quoted = !sold || Object.entries(p).some(([k, v]) => /status|stage|type/i.test(k) && /quot/i.test(String(v)));
  const extra = Object.entries(p)
    .filter(([k]) => !SHOWN.test(k) && !POLICY_HIDDEN.test(k) && !/face|coverage|benefit/i.test(k))
    .map(([k, v]): [string, string] => {
      const isMoney = /amount|premium|fee/i.test(k);
      const shown = /date/i.test(k) ? day(v) : isMoney && toCents(v) ? `$${(toCents(v)! / 100).toFixed(2)}` : String(v ?? '').trim();
      return [k.replace(/_/g, ' ').replace(/^date /, '').replace(/\b\w/g, (c) => c.toUpperCase()), shown];
    })
    .filter(([k, v]) => v && !/quot/i.test(v) && !/^\$?0(\.0+)?$/.test(v) && !(/convert/i.test(k) && v === sold));
  const policy = {
    code: String(p.product || value(p, /product|plan/i, /carrier|id$/i)),
    carrier: String(p.carrier || value(p, /carrier/i, /id$/i)),
    premiumCents: toCents(p.premium || value(p, /premium/i)),
    faceCents: toCents(value(p, /face|coverage.?amount|benefit.?amount|^coverage$|^benefit$|death.?benefit/i)) || null,
    sold,
    quoted,
    extra: extra.slice(0, 6),
  };
  return policy.code || policy.carrier || policy.premiumCents ? policy : null;
}

/** TLD's file on a client. Notes still hold their full text here; `forAgents` hides long numbers. */
export function toFile({ leads, policies, notes }: TldAnswer): TldFile {
  if (!leads.length) return { state: 'missing' };
  // The newest lead wins; older ones fill its gaps.
  const lead: Row = {};
  for (const l of [...leads].reverse()) for (const [k, v] of Object.entries(l)) if (v !== null && v !== '') lead[k] = v;
  const client: TldClient = {
    name: [lead.first_name, String(lead.last_name ?? '').replace(/\s*\/\s*[A-Z]{1,4}\s*$/, '')].filter(Boolean).join(' ').trim(),
    email: value(lead, /email/i),
    address: [value(lead, /^(address|address_?1|street)$/i), value(lead, /^address_?2$/i)].filter(Boolean).join(', '),
    city: value(lead, /^city$/i),
    state: value(lead, /^state$/i),
    zip: value(lead, /^(zip|zipcode|zip_code|postal_code)$/i),
    county: value(lead, /^county$/i),
    dob: day(value(lead, /^(dob|date_of_birth|birth_date)$/i)),
  };
  const onLead = leads.flatMap((l) => Object.keys(l).filter((k) => /^(notes?|comments?)$/i.test(k)).map((k): Row => ({ note: l[k], date_created: l.date_modified })));
  const all = [...notes, ...onLead].map((n) => {
    const body = value(n, /^(note|notes|comment|comments|body|text|message|content|description)$/i) || value(n, /note|comment|body|text|message/i, /id$|date/i);
    const at = day(value(n, /date_created|created|date|time/i)) || null;
    const id = `tld-${createHash('sha256').update(`${at}${body}`).digest('hex').slice(0, 16)}`;
    return { id, body, at, by: value(n, /user_name|author|creator|agent_name|modifier_name|^user$|first_name/i) || null, masked: false };
  });
  const unique = new Map(all.filter((n) => n.body).map((n) => [n.id, n]));
  return {
    state: 'found',
    client,
    policies: policies.map(toPolicy).filter((p) => p !== null).sort((a, b) => Number(a.quoted) - Number(b.quoted)).slice(0, 30),
    notes: [...unique.values()].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')).slice(0, 60),
  };
}

export const hideNumbers = <T extends { body: string; masked: boolean }>(note: T): T => {
  const body = maskNumbers(note.body);
  return { ...note, body, masked: body !== note.body };
};

/** From the cache when it's under 10 minutes old, otherwise from TLD. */
export async function tldFile(db: Db, tld: Tld | null, phone: string): Promise<TldFile> {
  if (!tld) return { state: 'off' };
  const fresh = new Date(Date.now() - CACHE_MS);
  const [hit] = await db.select().from(tldCache).where(and(eq(tldCache.phone, phone), gt(tldCache.fetchedAt, fresh)));
  if (hit) return hit.payload as TldFile;
  const file = toFile(await tld.lookup(phone));
  await db.delete(tldCache).where(lt(tldCache.fetchedAt, fresh));
  await db.insert(tldCache).values({ phone, payload: file }).onConflictDoUpdate({ target: tldCache.phone, set: { payload: file, fetchedAt: new Date() } });
  if (file.state === 'found') {
    // So their calls show a name everywhere. A name we already have stays.
    const [firstName, ...rest] = file.client.name.split(/\s+/);
    const name = { firstName: firstName || null, lastName: rest.join(' ') || null };
    if (firstName) {
      await db.insert(clients).values({ phone, ...name })
        .onConflictDoUpdate({ target: clients.phone, set: name, setWhere: and(isNull(clients.firstName), isNull(clients.lastName)) });
    }
    // Knowing where a client lives lets calling hours follow their clock.
    const state = stateCode(file.client.state);
    const timezone = timeZoneFor(state, file.client.zip);
    if (timezone) await db.update(clients).set({ state, timezone }).where(and(eq(clients.phone, phone), isNull(clients.timezone)));
  }
  return file;
}
