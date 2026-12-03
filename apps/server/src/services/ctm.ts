import { normalizePhone } from '@npd/shared';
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
  return {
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
  };
}
