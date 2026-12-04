export type CallAction = 'resume' | 'park';
/** Asks CTM's calls API; with a body it's a POST. */
export type CtmRequest = <T>(path: string, body?: object) => Promise<T>;

/**
 * What the "Take off Hold" and "Park" buttons in CTM's own panel do. CTM's phone element can only put people on hold.
 * Parked, the caller waits on hold for any teammate and the agent is free. Throws the reason when CTM doesn't do it.
 */
export async function changeHold(request: CtmRequest, callId: string, action: CallAction): Promise<void> {
  const { participants: people = [] } = await request<{ participants?: { sid: string; held?: boolean; moderator?: boolean }[] }>(`/${callId}/participants.json?v2=1`);
  if (action === 'park') {
    const me = people.find((p) => p.moderator);
    if (!me) throw new Error('CTM did not list your line');
    if ((await request<{ success?: boolean }>(`/${callId}/hold/${me.sid}`, {})).success !== true) throw new Error('CTM refused');
    return;
  }
  const others = people.filter((p) => !p.moderator);
  if (!others.length) throw new Error('CTM listed nobody on the call');
  // CTM can be slow to mark someone as held; "off" is harmless for anyone who isn't.
  const held = others.filter((p) => p.held);
  const results = await Promise.all((held.length ? held : others).map((p) => request<{ success?: boolean }>(`/${callId}/holdwait/${p.sid}`, { hold: 'off' })));
  if (results.some((r) => r.success === false)) throw new Error('CTM refused');
}
