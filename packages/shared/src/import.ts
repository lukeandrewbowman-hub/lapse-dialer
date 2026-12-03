/** Reading carrier files: finding the header row, matching columns and cleaning rows. Runs in the page; the server only receives clean rows. */
import { normalizePhone } from './phone';
import { stateCode } from './places';

export type Cell = string | number | boolean | null | undefined;

interface Field {
  label: string;
  /** Sent to Claude when the header text alone doesn't settle it. */
  about: string;
  match: RegExp;
  not?: RegExp;
}

export const IMPORT_FIELDS = {
  name: { label: 'Full name', about: 'client full name', match: /^(primary[ _]*)?(insured|member|client|owner|policy[ _]*holder|customer|applicant|subscriber)?('?s)?[ _]*(full[ _]*)?name$/i, not: /agent|producer|writ|agency|beneficiar|payor|company|carrier|plan|product/i },
  first: { label: 'First name', about: 'client first name', match: /first/i, not: /agent|producer|writ|beneficiar|payor|date|prem|pay/i },
  last: { label: 'Last name', about: 'client last name', match: /last[ _]*name|surname|^last$/i, not: /agent|producer|writ|beneficiar|payor/i },
  phone: { label: 'Phone', about: 'client best phone (cell preferred)', match: /phone|cell|mobile|tel\b|telephone/i, not: /fax|agent|producer|writ|agency|work|business|office|ext/i },
  alt: { label: 'Other phone', about: 'client second phone', match: /phone|cell|mobile|tel\b|telephone/i, not: /fax|agent|producer|writ|agency|ext/i },
  email: { label: 'Email', about: 'client email', match: /e-?mail/i, not: /agent|producer|writ|agency/i },
  product: { label: 'Plan / product', about: 'plan, product or coverage name (e.g. cancer, heart attack, dental)', match: /plan|product|coverage|policy[ _]*(type|desc|name)|line[ _]*of[ _]*bus|\blob\b|benefit|form[ _]*(name|desc)|rider/i, not: /amount|status|date|number|#|\bno\b|\bid\b|count/i },
  paidTo: { label: 'Paid-to date', about: 'date premiums are paid up to', match: /paid[ _-]*(to|thru|through|up)|\bptd\b|paid[ _]*date|due[ _]*date|next[ _]*due/i },
  lapse: { label: 'Lapse / cancel date', about: 'lapse, cancel or termination date', match: /lapse|grace[ _]*(end|exp)|cancel|terminat|term[ _]*date/i, not: /reason|status|code|type/i },
  premium: { label: 'Premium', about: 'premium per payment (modal or monthly)', match: /premium|modal|bill(ed|ing)?[ _]*amount|amount[ _]*due|monthly|^amount$/i, not: /annual|total|ytd|year|face|benefit|coverage/i },
  payStatus: { label: 'Payment status', about: 'payment, billing or draft status, or decline reason', match: /pay(ment)?[ _]*status|bill(ing)?[ _]*status|draft[ _]*status|declin|\bnsf\b|return(ed)?[ _]*reason|reject/i },
  payDate: { label: 'Last payment date', about: 'date of the last payment or failed draft', match: /last[ _]*(pay|draft|bill|prem)|payment[ _]*date|draft[ _]*date|return(ed)?[ _]*date|paid[ _]*on/i },
  address: { label: 'Address', about: 'client street address', match: /address|street/i, not: /e-?mail|agent|producer|agency|city|state|zip|2$/i },
  city: { label: 'City', about: 'client city', match: /city/i, not: /agent|agency/i },
  state: { label: 'State', about: 'client state', match: /^(st|state|province|res(ident)?[ _]*state|.*[ _]state)$/i, not: /status|statement|agent|agency/i },
  zip: { label: 'Zip', about: 'client zip code', match: /\bzip|postal/i, not: /agent|agency/i },
  dob: { label: 'Date of birth', about: 'client date of birth', match: /birth|\bdob\b/i, not: /agent|beneficiar/i },
} as const satisfies Record<string, Field>;

export type ImportField = keyof typeof IMPORT_FIELDS;
export const IMPORT_FIELD_KEYS = Object.keys(IMPORT_FIELDS) as [ImportField, ...ImportField[]];
/** Which column (by position) holds each field. */
export type Mapping = Partial<Record<ImportField, number>>;

/** Columns that are never stored or sent anywhere. */
export const isSensitive = (head: string) => /\bssn\b|social[ _]*sec|routing|bank|account[ _]*(#|no|num)|\bacct|card[ _]*(#|no|num)|tax[ _]*id/i.test(head);

const text = (v: Cell) => String(v ?? '').replace(/\s+/g, ' ').trim();
const pad = (n: number) => String(n).padStart(2, '0');

function isoDate(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCMonth() === month - 1 && d.getUTCDate() === day && year > 1900 && year < 2200 ? `${year}-${pad(month)}-${pad(day)}` : null;
}

/** Any date a carrier writes → yyyy-mm-dd, with no time zone involved. */
export function toIsoDate(value: Cell): string | null {
  const s = text(value);
  let m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})(?!\d)/);
  if (m) return isoDate(+m[1]!, +m[2]!, +m[3]!);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/);
  if (m) return isoDate(m[3]!.length === 4 ? +m[3]! : +m[3]! + (+m[3]! < 50 ? 2000 : 1900), +m[1]!, +m[2]!);
  if (/^\d{5}(\.\d+)?$/.test(s) && +s > 20_000 && +s < 80_000) return new Date((Math.floor(+s) - 25_569) * 864e5).toISOString().slice(0, 10); // Excel's day number
  if (!/[a-z]{3}/i.test(s) || !/\d{4}/.test(s)) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : isoDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

export interface Table {
  heads: string[];
  body: Cell[][];
}

/** Carrier files often start with a title or blank rows, so the header is the row that looks most like column names. */
export function readTable(grid: Cell[][]): Table | null {
  let best = 0;
  let at = -1;
  grid.slice(0, 20).forEach((row, i) => {
    const cells = row.map(text).filter(Boolean);
    const score = cells.length < 2 ? 0 : cells.filter((c) => c.length < 60 && Object.values(IMPORT_FIELDS).some((f) => f.match.test(c))).length;
    if (score > best) [best, at] = [score, i];
  });
  if (at < 0) return null;
  const body = grid.slice(at + 1).filter((r) => r.some((v) => text(v)));
  const width = Math.max(grid[at]!.length, ...body.slice(0, 50).map((r) => r.length));
  return { heads: Array.from({ length: width }, (_, i) => text(grid[at]![i]) || `Column ${i + 1}`), body };
}

const DATES: ImportField[] = ['paidTo', 'lapse', 'payDate', 'dob'];

/** Matches columns by their header, checking that the values underneath look right. */
export function matchColumns({ heads, body }: Table): Mapping {
  const mapping: Mapping = {};
  const taken = new Set<number>();
  const looksRight = (key: ImportField, column: number) => {
    const values = body.slice(0, 25).map((r) => r[column]).filter((v) => text(v));
    const half = (test: (v: Cell) => unknown) => values.filter(test).length >= values.length / 2;
    if (key === 'phone' || key === 'alt') return half(normalizePhone);
    if (DATES.includes(key)) return half(toIsoDate);
    if (key === 'premium') return half((v) => /\d/.test(text(v)) && !/[a-z]/i.test(text(v)));
    return true;
  };
  for (const key of IMPORT_FIELD_KEYS) {
    const { match, not }: Field = IMPORT_FIELDS[key];
    const found = heads.map((_, i) => i).filter((i) => !taken.has(i) && match.test(heads[i]!) && !not?.test(heads[i]!) && looksRight(key, i));
    if (key === 'phone') {
      const rank = (i: number) => (/cell|mobile/i.test(heads[i]!) ? 0 : /primary|home/i.test(heads[i]!) ? 1 : 2);
      found.sort((a, b) => rank(a) - rank(b));
    }
    if (found.length) taken.add((mapping[key] = found[0]!));
  }
  if (mapping.name !== undefined) {
    delete mapping.first;
    delete mapping.last;
  }
  return mapping;
}

export interface ImportRow {
  phone: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  dob: string | null;
  product: string | null;
  paidTo: string | null;
  lapseDate: string | null;
  premium: string | null;
  paymentStatus: string | null;
  lastPayment: string | null;
  /** Every original column, by its header. */
  raw: Record<string, string>;
}

/** Carriers often write in capitals. */
const tidy = (s: string) => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (m) => m.toUpperCase()) : s);

function splitName(full: string): [string | null, string | null] {
  const comma = full.match(/^([^,]+),\s*(.+)$/);
  const [first, last] = comma ? [comma[2]!, comma[1]!] : [full.split(' ')[0]!, full.split(' ').slice(1).join(' ')];
  return [tidy(first) || null, tidy(last) || null];
}

export function cleanRows({ heads, body }: Table, mapping: Mapping, o: { today: string; skipPaidUp: boolean }) {
  const rows: ImportRow[] = [];
  let noPhone = 0;
  let paidUp = 0;
  for (const r of body) {
    const get = (key: ImportField) => (mapping[key] === undefined ? '' : text(r[mapping[key]]).slice(0, 300));
    const phone = normalizePhone(get('phone')) ?? normalizePhone(get('alt'));
    if (!phone) {
      noPhone++;
      continue;
    }
    const paidTo = toIsoDate(get('paidTo'));
    if (paidTo && paidTo > o.today) {
      paidUp++;
      if (o.skipPaidUp) continue;
    }
    const [firstName, lastName] = mapping.name !== undefined ? splitName(get('name')) : [tidy(get('first')) || null, tidy(get('last')) || null];
    const dob = toIsoDate(get('dob'));
    rows.push({
      phone, firstName, lastName, paidTo,
      email: get('email') || null,
      address: tidy(get('address')) || null,
      city: tidy(get('city')) || null,
      state: stateCode(get('state')),
      // A spreadsheet drops the leading zero of a New England zip code.
      zip: get('zip') ? get('zip').replace(/^\d{3,4}$/, (z) => z.padStart(5, '0')) : null,
      dob: dob && dob > o.today ? `${+dob.slice(0, 4) - 100}${dob.slice(4)}` : dob,
      product: get('product') || null,
      lapseDate: toIsoDate(get('lapse')),
      premium: get('premium') || null,
      paymentStatus: get('payStatus') || null,
      lastPayment: toIsoDate(get('payDate')),
      raw: Object.fromEntries(heads.map((h, i) => [h.slice(0, 300), text(r[i]).slice(0, 2000)] as const).filter(([h, v]) => v && !isSensitive(h))),
    });
  }
  const due = (r: ImportRow) => r.lapseDate ?? r.paidTo ?? '9999';
  rows.sort((a, b) => due(a).localeCompare(due(b)));
  return { rows, noPhone, paidUp, clients: new Set(rows.map((r) => r.phone)).size };
}

const CARRIERS = /aetna|cigna|humana|mutual of omaha|\bmoo\b|chubb|manhattan|transamerica|americo|liberty bankers|\blbl\b|\bgtl\b|guarantee trust|united american|\buhc\b|unitedhealth|bankers fidelity|aflac|colonial penn|globe life|royal neighbors|foresters|sentinel|lincoln|great western|gerber|ameritas|physicians mutual|accendo|continental/i;
/** The carrier, when the file's name says it. */
export const guessCarrier = (fileName: string) => (fileName.replace(/[_-]/g, ' ').match(CARRIERS)?.[0] ?? '').replace(/\b[a-z]/g, (c) => c.toUpperCase());
