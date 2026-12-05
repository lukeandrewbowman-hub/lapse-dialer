/**
 * The only file that touches CTM's <ctm-phone-embed>. It turns CTM's events into typed ones and checks
 * that each method exists before calling it, because only some of them are in CTM's public docs.
 */
import { normalizePhone } from '@npd/shared';

const CTM_API = 'https://app.calltrackingmetrics.com/api/v1';
export const CTM_SCRIPT = 'https://app.calltrackingmetrics.com/ctm-phone-embed-1.0.js';

export type PhoneEvent =
  | { type: 'CTM.READY' }
  | { type: 'CTM.STATUS'; status: string }
  | { type: 'CTM.TOKEN_NEEDED' }
  | { type: 'CTM.DENIED' }
  /** CTM's microphone and speaker test: needed once per browser every 8 hours, before the phone will start. */
  | { type: 'CTM.CHECK'; needed: boolean }
  | { type: 'CTM.INCOMING'; number: string; ringId: string | null }
  /** CTM's panel changed. While ringing, that means the call was answered, missed or taken by a teammate: CTM sends nothing else. */
  | { type: 'CTM.CHANGED' }
  | { type: 'CTM.CONNECTING'; number: string }
  | { type: 'CTM.START'; number: string }
  | { type: 'CTM.LIVE'; number: string }
  | { type: 'CTM.END' }
  | { type: 'CTM.FAILED' };

export interface ParkedCall {
  id: string;
  name: string;
  number: string;
}

type Embed = HTMLElement & Record<string, unknown>;

/** Finds the other party's number in a CTM event, whatever CTM calls the field. */
export function partyNumber(detail: unknown, outbound: boolean): string {
  const found: { key: string; digits: string }[] = [];
  const walk = (value: unknown, key: string, depth: number) => {
    // CTM's own ids can have 10 digits too.
    if (value == null || depth > 5 || (/id$/i.test(key) && !/^(caller_?id|did)$/i.test(key))) return;
    if (typeof value === 'string' || typeof value === 'number') {
      const digits = normalizePhone(value);
      if (digits && /^[2-9]/.test(digits)) found.push({ key, digits });
    } else if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, k, depth + 1);
    }
  };
  walk(detail, '', 0);
  const pick = outbound
    ? found.find((f) => /^(to|called|callee|dialed|destination|remote|customer|contact|phone_number|number)/i.test(f.key) && !/tracking|business|agent|caller_id|from/i.test(f.key)) ??
      found.find((f) => !/tracking|from|caller|ani|business|agent|did/i.test(f.key)) ?? found[0]
    : found.find((f) => /caller|from|remote|customer|contact|ani/i.test(f.key)) ??
      found.find((f) => !/tracking|to$|dnis|did|called|business|agent/i.test(f.key)) ?? found[0];
  return pick?.digits ?? '';
}

/** CTM's number for a ringing call, the only id its `answer` takes (a CallSid is refused). It comes inside `Params`, a query string. */
export function ringIdOf(detail: unknown): string | null {
  const p = (detail as { parameters?: { call_id?: unknown; Params?: unknown } } | null)?.parameters;
  const id = String(p?.call_id ?? new URLSearchParams(String(p?.Params ?? '')).get('call_id') ?? '');
  return /^\d+$/.test(id) ? id : null;
}

export function statusOf(detail: unknown): string {
  const d = (detail ?? {}) as Record<string, unknown>;
  return String(d.status ?? d.name ?? d.state ?? '');
}

export const isAway = (status: string) => /offline|not.?ready|away|break|lunch|unavail|dnd|busy|meeting|training/i.test(status);
export const isOnline = (status: string) => /^(online|ready)$/i.test(status.trim());

/** CTM's docs say `what`, but its script routes by `object`. Without it a transfer goes nowhere. */
const to = (object: 'agent' | 'receiving_number') => ({ object, what: object });
/** CTM's ids are numbers, except tracking numbers (`TPN…`). */
const ctmId = (id: string) => (/^\d{1,15}$/.test(id) ? Number(id) : id);

export class CtmPhone {
  constructor(private el: Embed) {}
  /** CTM's id for the call in progress. */
  private activityId = '';

  /** Calls `listener` with each CTM event, already typed. Returns a function that stops listening. */
  listen(listener: (event: PhoneEvent) => void): () => void {
    let outbound = true;
    const map: Record<string, (detail: unknown) => PhoneEvent | null> = {
      'ctm:ready': () => ({ type: 'CTM.READY' }),
      'ctm:status': (d) => (statusOf(d) ? { type: 'CTM.STATUS', status: statusOf(d) } : null),
      'ctm:requiresToken': () => ({ type: 'CTM.TOKEN_NEEDED' }),
      'ctm:access_denied': () => ({ type: 'CTM.DENIED' }),
      'ctm:stationCheck': (d) => ({ type: 'CTM.CHECK', needed: (d as { mode?: string } | null)?.mode !== 'off' }),
      'ctm:incomingCall': (d) => {
        outbound = false;
        return { type: 'CTM.INCOMING', number: partyNumber(d, false), ringId: ringIdOf(d) };
      },
      'ctm:resize': () => ({ type: 'CTM.CHANGED' }),
      'ctm:connecting': (d) => ({ type: 'CTM.CONNECTING', number: partyNumber(d, outbound) }),
      'ctm:start': (d) => ({ type: 'CTM.START', number: partyNumber(d, outbound) }),
      'ctm:live-activity': (d) => ({ type: 'CTM.LIVE', number: partyNumber(d, outbound) }),
      'ctm:end-activity': () => ((outbound = true), { type: 'CTM.END' }),
      'ctm:failed': () => ((outbound = true), { type: 'CTM.FAILED' }),
    };
    const handlers = Object.entries(map).map(([name, toEvent]) => {
      const handler = (e: Event) => {
        const detail = (e as CustomEvent).detail;
        if (name === 'ctm:end-activity' || name === 'ctm:failed') this.activityId = '';
        else if (name === 'ctm:incomingCall') this.activityId ||= ringIdOf(detail) ?? '';
        else if (name === 'ctm:start' || name === 'ctm:live-activity') this.activityId = String(detail?.activity?.id ?? detail?.call?.id ?? this.activityId);
        if (import.meta.env.DEV) console.debug('[ctm]', name, detail); // field names vary; logged while testing
        const event = toEvent(detail);
        if (event) listener(event);
      };
      this.el.addEventListener(name, handler);
      return [name, handler] as const;
    });
    // Sent every second of a call. `ctm:live-activity` can come late, or not at all.
    const progress = (e: Event) => void (this.activityId = String((e as CustomEvent).detail?.activity?.id ?? this.activityId));
    this.el.addEventListener('ctm:live-activity-progress', progress);
    return () => {
      handlers.forEach(([name, handler]) => this.el.removeEventListener(name, handler));
      this.el.removeEventListener('ctm:live-activity-progress', progress);
    };
  }

  has(method: string) {
    return typeof this.el[method] === 'function';
  }

  /** False when CTM's element doesn't offer the method; the caller then opens CTM's own panel. */
  private run(method: string, ...args: unknown[]): boolean {
    if (!this.has(method)) return false;
    (this.el[method] as (...a: unknown[]) => unknown)(...args);
    return true;
  }

  /** Why the last `resume` failed, to show the agent. */
  problem = '';
  private callerId = '';
  /** `callerId` is a CTM tracking number's id; empty means the agent's CTM default. Unconfirmed on the live account; harmless if ignored. */
  call(number: string, callerId = '') {
    if (callerId || this.callerId) {
      try {
        this.el.dialFrom = callerId ? ctmId(callerId) : null;
      } catch {
        /* keep CTM's default number */
      }
      this.callerId = callerId;
    }
    return this.run('call', `+1${number}`);
  }
  hangup = () => this.run('hangup');
  mute = () => this.run('mute');
  hold = () => this.run('hold');
  /**
   * Takes everyone off hold. CTM's `hold()` only ever puts people on hold, so this makes the same requests as the
   * "Take off Hold" buttons in CTM's own panel, as the signed-in agent. False when someone may still be on hold.
   */
  async resume(): Promise<boolean> {
    this.problem = '';
    try {
      if (!this.activityId) throw new Error('CTM has not said which call this is');
      const { participants = [] } = await this.request<{ participants?: { sid: string; held?: boolean; moderator?: boolean }[] }>(`/${this.activityId}/participants.json?v2=1`);
      const others = participants.filter((p) => !p.moderator);
      if (!others.length) throw new Error('CTM listed nobody on the call');
      const held = others.filter((p) => p.held);
      // CTM can be slow to mark someone as held; "off" is harmless for anyone who isn't.
      await Promise.all((held.length ? held : others).map(async (p) => {
        const result = await this.request<{ success?: boolean }>(`/${this.activityId}/holdwait/${p.sid}`, { hold: 'off' });
        if (result.success === false) throw new Error('CTM refused');
      }));
    } catch (error) {
      console.error('[ctm] resume', error);
      this.problem = (error as Error).message;
    }
    return !this.problem;
  }
  /**
   * Parks the call: the caller waits on hold, any teammate can pick up, and this agent is free. CTM's phone passes `type` on as the
   * action to take, so this is its own Park button. CTM then ends the call here, and says nothing when it can't.
   */
  park = () => this.run('transfer', { type: 'park' });  /** CTM's phone only takes keypad presses typed on the keyboard while it has the focus. */
  typeKeys(): boolean {
    const frame = this.el.querySelector('iframe');
    frame?.focus({ preventScroll: true });
    frame?.contentWindow?.focus();
    return !!frame && document.activeElement === frame;
  }  /** Calls waiting to be picked up with `answer(id)`. CTM's status for a parked call is "hold". */
  async parked(): Promise<ParkedCall[]> {
    const { calls = [] } = await this.request<{ calls?: { id: number; name?: string; caller_number?: string }[] }>('?call_status=hold&per_page=50&exclude_facets=1');
    return calls.map((c) => ({ id: String(c.id), name: c.name ?? '', number: normalizePhone(c.caller_number ?? '') ?? '' }));
  }
  /**
   * Listens in on a teammate's call with this number, through CTM's phone (its "barge", which joins as a listener first).
   * Untested on a real call. False, with `problem` set, when CTM has no such call or no way to join it.
   */
  async listenIn(number: string): Promise<boolean> {
    this.problem = '';
    try {
      if (!this.has('barge')) throw new Error("CTM's phone can't listen in here. Use Live calls on CTM's website.");
      const { calls = [] } = await this.request<{ calls?: Record<string, unknown>[] }>('?per_page=25&exclude_facets=1');
      const ended = /complete|ended|no.?answer|busy|fail|cancel|missed|voicemail/i;
      const live = calls.find((c) => !ended.test(String(c.status ?? c.call_status ?? ''))
        && Object.entries(c).some(([key, value]) => /number|phone/i.test(key) && (typeof value === 'string' || typeof value === 'number') && normalizePhone(value) === number));
      if (!live?.id) throw new Error('CTM does not show this call yet. Try again in a few seconds.');
      this.run('barge', Number(live.id));
    } catch (error) {
      console.error('[ctm] listen', error);
      this.problem = (error as Error).message;
    }
    return !this.problem;
  }
  /** Which of our numbers the caller dialed. */
  async dialedNumber(callId: string): Promise<string> {
    return normalizePhone((await this.request<{ tracking_number?: string }>(`/${callId}.json`)).tracking_number) ?? '';
  }
  /** CTM's calls API as the signed-in agent. */
  private async request<T>(path: string, body?: object): Promise<T> {
    const { user, accessToken } = this.el as { user?: { account?: string | number }; accessToken?: { token?: string; sessionId?: string } };
    if (!user?.account || !accessToken?.token) throw new Error("CTM's phone is not signed in");
    // CTM's own phone signs with the token and the session id together, or with the token alone.
    let response: Response | undefined;
    for (const key of new Set([[accessToken.token, accessToken.sessionId].filter(Boolean).join(' '), accessToken.token])) {
      response = await fetch(`${CTM_API}/accounts/${user.account}/calls${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { Authentication: `ID ${key}`, Accept: 'application/json', 'X-CTM-Client': 'web', ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
      if (response.status !== 400 && response.status !== 401) break;
    }
    if (!response?.ok) {
      const said = (await response?.json().catch(() => null)) as { error?: unknown; message?: unknown; reason?: unknown } | null;
      const why = said?.error ?? said?.message ?? said?.reason;
      throw new Error(`CTM answered ${response?.status}${why ? ` (${JSON.stringify(why).slice(0, 120)})` : ''}`);
    }
    return response.json() as Promise<T>;
  }  answer = (ringId: string | null) => !!ringId && this.run('answer', ringId);
  transfer = (number: string) => this.run('transfer', { ...to('receiving_number'), dial: `+1${number}` });
  /** Unconfirmed on the live account. */
  transferToAgent = (id: string) => this.run('transfer', { ...to('agent'), dial: ctmId(id) });
  addAgent = (id: string) => this.run('add', { ...to('agent'), dial: ctmId(id) });
  add = (number: string) => this.run('add', { ...to('receiving_number'), dial: `+1${number}` });
  /** CTM knows "Lunch Break" as `Lunch_Break`, and takes a name it doesn't know as offline. */
  setStatus = (status: string) => this.run('setStatus', status.replace(/[^a-zA-Z0-9 _-]/g, ' ').trim().replace(/\s+/g, '_'));
  signIn = () => this.run('getUserAccess');

  statusList(): string[] {
    try {
      const list = (this.el.statusList ?? []) as unknown[];
      const names = list.map((x) => (typeof x === 'string' ? x : String((x as { name?: string; status?: string })?.name ?? (x as { status?: string })?.status ?? '')));
      return [...new Map(names.filter(Boolean).map((n) => [n.toLowerCase(), n])).values()];
    } catch {
      return [];
    }
  }

  /** CTM shows a "launch" button before the phone connects; press it for the agent. */
  autoLaunch() {
    const press = () => {
      const root = this.el.shadowRoot;
      if (!root) return void setTimeout(press, 200);
      const tryClick = () => {
        const button = root.querySelector<HTMLElement>('.launch-open-btn, button[class*="launch"], [data-action*="launch"]');
        if (button) {
          button.click();
          observer.disconnect();
        }
      };
      const observer = new MutationObserver(tryClick);
      observer.observe(root, { childList: true, subtree: true });
      tryClick();
      setTimeout(() => observer.disconnect(), 60_000);
    };
    press();
  }
}

export function loadCtmScript(): Promise<void> {
  if (customElements.get('ctm-phone-embed')) return Promise.resolve();
  if (!document.querySelector(`script[src="${CTM_SCRIPT}"]`)) {
    const script = document.createElement('script');
    script.src = CTM_SCRIPT;
    document.head.appendChild(script);
  }
  return customElements.whenDefined('ctm-phone-embed').then(() => undefined);
}
