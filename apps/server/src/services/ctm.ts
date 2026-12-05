import { normalizePhone, type Directory } from '@npd/shared';
import type { Env } from '../env';

const API = 'https://api.calltrackingmetrics.com/api/v1';
const APP = 'https://app.calltrackingmetrics.com/api/v1';

export interface PhoneUser {
  email: string;
  firstName: string;
  lastName: string;
  sessionId: string;
}

export interface Ctm {
  phoneAccess(user: PhoneUser): Promise<Record<string, unknown> & { status?: string }>;
  /** Talk time of this agent's recent call to the number, once CTM has logged it. */
  findTalkTime(phone: string, since: Date): Promise<{ ctmCallId: string; talkSeconds: number } | null>;
  /** A call's recording; null while CTM has none. */
  recording(ctmCallId: string): Promise<Blob | null>;
  /** The numbers agents can call from, and the people they can transfer to. */
  directory(): Promise<Directory>;
  /** Calls going on right now anywhere in CTM (old dialer, CTM website, desk phones), with every number on them. */
  liveCalls(): Promise<LiveCall[]>;
}

export interface LiveCall {
  ctmCallId: string;
  numbers: string[];
}

const ENDED = /complete|ended|no.?answer|busy|fail|cancel|missed|voicemail/i;
const ONGOING = /progress|ringing|active|live|hold|talking/i;

/** CTM keeps a call in its log while it is going on; its status says so. Older entries are never live. */
export function liveOf(calls: CtmCall[], now = Date.now()): LiveCall[] {
  return calls.flatMap((call) => {
    const status = String(call.status ?? call.call_status ?? '');
    const at = call.unix_time ? Number(call.unix_time) * 1000 : Date.parse(String(call.called_at ?? ''));
    if (call.id == null || !ONGOING.test(status) || ENDED.test(status) || (at && now - at > 3 * 3600_000)) return [];
    const numbers = Object.entries(call)
      .filter(([key, value]) => /number|phone/i.test(key) && (typeof value === 'string' || typeof value === 'number'))
      .map(([, value]) => normalizePhone(value as string))
      .filter((n): n is string => !!n);
    return [{ ctmCallId: String(call.id), numbers: [...new Set(numbers)] }];
  });
}

type CtmCall = Record<string, unknown>;

export function matchCall(calls: CtmCall[], phone: string, since: Date) {
  for (const call of calls) {
    const samePhone = Object.entries(call).some(
      ([key, value]) => /number|phone/i.test(key) && (typeof value === 'string' || typeof value === 'number') && normalizePhone(value) === phone,
    );
    if (!samePhone || call.talk_time == null || call.id == null) continue;
    const at = call.unix_time ? Number(call.unix_time) * 1000 : Date.parse(String(call.called_at ?? ''));
    if (at && at < since.getTime() - 60_000) continue;
    return { ctmCallId: String(call.id), talkSeconds: Number(call.talk_time) || 0 };
  }
  return null;
}

export function toDirectory(numbers: Record<string, unknown>[], people: Record<string, unknown>[]): Directory {
  return {
    numbers: numbers
      .filter((n) => n.number && n.active !== false && n.status !== 'inactive')
      .map((n) => ({ id: String(n.id), number: String(n.number), name: String(n.name ?? '') })),
    agents: people
      .filter((u) => u.email && u.active !== false && u.status !== 'disabled')
      .map((u) => ({ id: String(u.id), name: [u.first_name, u.last_name].filter(Boolean).join(' ') || String(u.name ?? u.email), email: String(u.email) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Null when the CTM keys aren't set, so the rest of the app still runs. */
export function createCtm(env: Env): Ctm | null {
  const { CTM_ACCOUNT_ID: account, CTM_ACCESS_KEY: key, CTM_SECRET_KEY: secret } = env;
  if (!account || !key || !secret) return null;
  const authorization = `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}`;
  const request = (url: string, body?: object) =>
    fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { authorization, ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  async function pages(name: 'numbers' | 'users') {
    const all: Record<string, unknown>[] = [];
    for (let page = 1; page <= 10; page++) {
      const response = await request(`${API}/accounts/${encodeURIComponent(account!)}/${name}.json?per_page=100&page=${page}`);
      if (!response.ok) throw new Error(`CTM ${name} answered ${response.status}`);
      const data = (await response.json()) as Record<string, unknown>;
      const rows = (data[name] ?? []) as Record<string, unknown>[];
      all.push(...rows);
      if (!rows.length || !(data.next_page || Number(data.total_pages) > page)) break;
    }
    return all;
  }
  let directory: { at: number; value: Directory } | null = null;
  let live: { at: number; value: Promise<LiveCall[]> } | null = null;
  return {
    async directory() {
      if (directory && Date.now() - directory.at < 10 * 60_000) return directory.value;
      const [numbers, people] = await Promise.all([pages('numbers'), pages('users')]);
      directory = { at: Date.now(), value: toDirectory(numbers, people) };
      return directory.value;
    },
    liveCalls() {
      // Every agent's dialer asks; CTM is asked at most every 10 seconds.
      if (live && Date.now() - live.at < 10_000) return live.value;
      const value = request(`${API}/accounts/${encodeURIComponent(account)}/calls.json?per_page=50`).then(async (response) => {
        if (!response.ok) throw new Error(`CTM call log answered ${response.status}`);
        return liveOf(((await response.json()) as { calls?: CtmCall[] }).calls ?? []);
      });
      live = { at: Date.now(), value };
      value.catch(() => { live = null; });
      return value;
    },
    async phoneAccess(user) {
      const me = { email: user.email, first_name: user.firstName, last_name: user.lastName, session_id: user.sessionId };
      const response = await request(`${APP}/accounts/${encodeURIComponent(account)}/phone_access`, me);
      const data = (await response.json().catch(() => ({ message: 'CTM sent an unreadable answer.' }))) as Record<string, unknown>;
      return { ...data, ...me, sessionId: user.sessionId, ...(!response.ok && { status: 'error' }) };
    },
    async findTalkTime(phone, since) {
      const response = await request(`${API}/accounts/${encodeURIComponent(account)}/calls.json?per_page=25`);
      if (!response.ok) throw new Error(`CTM call log answered ${response.status}`);
      const data = (await response.json()) as { calls?: CtmCall[] };
      return matchCall(data.calls ?? [], phone, since);
    },
    async recording(ctmCallId) {
      const response = await request(`${API}/accounts/${encodeURIComponent(account)}/calls/${encodeURIComponent(ctmCallId)}.json`);
      if (!response.ok) throw new Error(`CTM call answered ${response.status}`);
      const { audio } = (await response.json()) as { audio?: string | null };
      if (!audio) return null;
      const url = new URL(audio, API);
      // Our keys only ever go to CTM itself.
      const atCtm = url.protocol === 'https:' && /(^|\.)calltrackingmetrics\.com$/.test(url.hostname);
      const file = await (atCtm ? request(url.href) : fetch(url, { signal: AbortSignal.timeout(15_000) }));
      if (file.status === 404) return null;
      if (!file.ok) throw new Error(`CTM recording answered ${file.status}`);
      return file.blob();
    },
  };
}
