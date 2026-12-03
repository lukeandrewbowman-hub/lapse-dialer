import { DEFAULT_SETTINGS, type Settings } from '@npd/shared';
import type { Db } from '../db';
import { settings } from '../db/schema';

export async function loadSettings(db: Db): Promise<Settings> {
  const rows = await db.select().from(settings);
  const saved = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { ...DEFAULT_SETTINGS, ...saved } as Settings;
}
