import { PgBoss } from 'pg-boss';
import type { Db } from './db';
import { syncTalkTime } from './services/calls';
import type { Ctm } from './services/ctm';

export interface Jobs {
  syncTalkTime(callId: string): Promise<void>;
}
export const noJobs: Jobs = { syncTalkTime: async () => {} };

const SYNC = 'sync-talk-time';

/** CTM logs a call a few seconds after it ends, so keep asking for about two minutes. */
export async function startJobs(url: string, db: Db, ctm: Ctm | null, log: (error: unknown) => void) {
  if (!ctm) return { ...noJobs, stop: async () => {} };
  const boss = new PgBoss(url);
  boss.on('error', log);
  await boss.start();
  await boss.createQueue(SYNC);
  await boss.work<{ callId: string }>(SYNC, { pollingIntervalSeconds: 2 }, async ([job]) => {
    if (job && !(await syncTalkTime(db, ctm, job.data.callId))) throw new Error('CTM has not logged this call yet.');
  });
  return {
    syncTalkTime: async (callId: string) => {
      await boss.send(SYNC, { callId }, { startAfter: 3, retryLimit: 12, retryDelay: 10 });
    },
    stop: () => boss.stop(),
  };
}
