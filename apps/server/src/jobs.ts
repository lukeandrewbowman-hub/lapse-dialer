import { PgBoss } from 'pg-boss';
import type { Db } from './db';
import { hearOutcome, syncTalkTime } from './services/calls';
import type { Ctm } from './services/ctm';
import type { Listener } from './services/listener';

export interface Jobs {
  /** Short calls get their outcome from the recording. */
  listens: boolean;
  /** `listen`: pick the call's outcome too, once CTM has the recording. */
  syncTalkTime(callId: string, listen?: boolean): Promise<void>;
}
export const noJobs: Jobs = { listens: false, syncTalkTime: async () => {} };

const SYNC = 'sync-talk-time';
const LISTEN = 'hear-outcome';

/** CTM logs a call a few seconds after it ends, so keep asking for about two minutes. Recordings can take longer. */
export async function startJobs(url: string, db: Db, ctm: Ctm | null, log: (error: unknown) => void, listener: Listener | null = null) {
  if (!ctm) return { ...noJobs, stop: async () => {} };
  const boss = new PgBoss(url);
  boss.on('error', log);
  await boss.start();
  await boss.createQueue(SYNC);
  await boss.createQueue(LISTEN);
  await boss.work<{ callId: string; listen?: boolean }>(SYNC, { pollingIntervalSeconds: 2 }, async ([job]) => {
    if (!job) return;
    if (!(await syncTalkTime(db, ctm, job.data.callId))) throw new Error('CTM has not logged this call yet.');
    if (job.data.listen) await boss.send(LISTEN, { callId: job.data.callId }, { startAfter: 5, retryLimit: 20, retryDelay: 15 });
  });
  if (listener) {
    await boss.work<{ callId: string }>(LISTEN, { pollingIntervalSeconds: 2 }, async ([job]) => {
      const heard = !job || (await hearOutcome(db, ctm, listener, job.data.callId).catch((error) => {
        log(error);
        throw error;
      }));
      if (!heard) throw new Error('CTM has no recording of this call yet.');
    });
  }
  return {
    listens: !!listener,
    syncTalkTime: async (callId: string, listen = false) => {
      await boss.send(SYNC, { callId, listen }, { startAfter: 3, retryLimit: 12, retryDelay: 10 });
    },
    stop: () => boss.stop(),
  };
}