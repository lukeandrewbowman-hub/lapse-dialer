import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { calls } from '../src/db/schema';
import { startJobs } from '../src/jobs';
import { loadEnv } from '../src/env';
import { createCtm, liveOf, matchCall, toDirectory } from '../src/services/ctm';
import { testServer } from './helpers';

describe('calls going on in CTM', () => {
  it('lists the numbers on calls still in progress, not finished or old ones', () => {
    const now = Date.parse('2026-12-05T18:00:00Z');
    const at = (minutesAgo: number) => (now - minutesAgo * 60_000) / 1000;
    const calls = [
      { id: 1, status: 'in progress', unix_time: at(2), caller_number: '+15552010001', tracking_number: '+18885550100' },
      { id: 2, status: 'completed', unix_time: at(3), caller_number: '+15552010002' },
      { id: 3, call_status: 'ringing', unix_time: at(1), receiving_number: '(555) 201-0003' },
      { id: 4, status: 'in progress', unix_time: at(600), caller_number: '+15552010004' },
    ];
    expect(liveOf(calls, now)).toEqual([
      { ctmCallId: '1', numbers: ['5552010001', '8885550100'] },
      { ctmCallId: '3', numbers: ['5552010003'] },
    ]);
  });
});

describe('finding a call in CTM', () => {
  const since = new Date('2026-12-02T18:00:00Z');
  it('matches on the number and ignores older calls', () => {
    const calls = [
      { id: 1, called_at: '2026-12-02 10:00 AM', unix_time: since.getTime() / 1000 - 3600, tracking_number: '+15552010002', talk_time: 300 },
      { id: 2, unix_time: since.getTime() / 1000 + 5, receiving_number: '+18885550000', caller_number_bare: '5552010009', talk_time: 3 },
      { id: 3, unix_time: since.getTime() / 1000 + 5, caller_number: '+1 (555) 201-0002', talk_time: 42 },
    ];
    expect(matchCall(calls, '5552010002', since)).toEqual({ ctmCallId: '3', talkSeconds: 42 });
    expect(matchCall(calls, '5550000000', since)).toBeNull();
  });
});

describe('phone sign-in', () => {
  const sent: unknown[] = [];
  let annCookie = '';
  const fake = { phoneAccess: async (u: unknown) => (sent.push(u), { status: 'success', token: 't' }), findTalkTime: async () => null, recording: async () => null, liveCalls: async () => [], directory: async () => toDirectory(
    [{ id: 7, number: '+18885550100', name: 'Main' }, { id: 8, number: '+18885550101', active: false }],
    [{ id: 1, email: 'Ann@example.com', first_name: 'Ann' }, { id: 2, email: 'bob@example.com', first_name: 'Bob', last_name: 'Agent' }],
  ) };
  const { t, env, call, user } = testServer({ ctm: fake });

  it('uses the signed-in agent, never an address from the browser', async () => {
    const ann = await user('ann@example.com', 'agent', 'Ann Marie Agent');
    annCookie = ann.cookie;
    const res = await call('POST', '/api/ctm/phone-access', { cookie: ann.cookie, body: { email: 'boss@example.com' } });
    expect(res.json()).toMatchObject({ status: 'success' });
    expect(sent).toEqual([{ email: 'ann@example.com', firstName: 'Ann', lastName: 'Marie Agent', sessionId: ann.id }]);
  });

  it('lists caller ID numbers and teammates, without the agent themself', async () => {
    const { cookie } = await user('ann2@example.com', 'agent');
    expect((await call('GET', '/api/ctm/directory', { cookie })).json()).toEqual({
      numbers: [{ id: '7', number: '+18885550100', name: 'Main' }],
      agents: [{ id: '1', name: 'Ann', email: 'Ann@example.com' }, { id: '2', name: 'Bob Agent', email: 'bob@example.com' }],
    });
    expect((await call('GET', '/api/ctm/directory', { cookie: annCookie })).json().agents).toHaveLength(1);
  });

  it('fetches talk time from CTM in the background after a call ends', async () => {
    const ctm = { ...fake, findTalkTime: async () => ({ ctmCallId: 'ctm-77', talkSeconds: 64 }) };
    const jobs = await startJobs(env.DATABASE_URL, t.database.db, ctm, (e) => { throw e; });
    try {
      const [row] = await t.database.db.insert(calls).values({ direction: 'out', source: 'softphone', toNumber: '5552010002' }).returning();
      await jobs.syncTalkTime(row!.id);
      await expect.poll(async () => (await t.database.db.select().from(calls).where(eq(calls.id, row!.id)))[0]!.talkSeconds, { timeout: 15_000 }).toBe(64);
    } finally {
      await jobs.stop();
    }
  }, 20_000);

  it('is off until all three keys are set', () => {
    expect(createCtm(loadEnv({ NODE_ENV: 'test', CTM_ACCOUNT_ID: '1' }))).toBeNull();
  });
});
