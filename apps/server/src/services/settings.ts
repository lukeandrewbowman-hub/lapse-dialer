import { DEFAULT_SETTINGS } from '@npd/shared';
import type { Db } from '../db';
import { settings } from '../db/schema';

export async function loadSettings(db: Db) {
  const rows = await db.select().from(settings);
  const saved = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { ...DEFAULT_SETTINGS, ...saved } as {
    callingHours: { start: number; end: number };
    answeredTalkSeconds: number;
    streakMinutes: number;
    claimMinutes: number;
    maxTries: number;
    graceDays: number;
    outcomeAutoSaveSeconds: number;
  };
}
