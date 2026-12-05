import { isDeepStrictEqual } from 'node:util';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  kindColor, newOutcomeSchema, OUTCOME_KINDS, outcomeEditSchema, outcomeKind, outcomeOrderSchema, settingsSchema,
  type AuditRow, type Outcome, type OutcomeKind, type Settings,
} from '@npd/shared';
import type { Db } from '../db';
import { auditLog, campaigns, outcomes, settings, users } from '../db/schema';
import { HttpError, type Guard } from '../http';
import { loadSettings } from '../services/settings';

const params = z.object({ id: z.uuid() });
const PAGE = 100;

const rulesOf = (kind: OutcomeKind) => {
  const { isFinal, countsAsAnswered, movesTo, needsCallbackTime, needsPaymentDate, logsDeal } = OUTCOME_KINDS[kind];
  return { isFinal, countsAsAnswered, movesTo, needsCallbackTime, needsPaymentDate, logsDeal };
};

export function settingsRoutes(app: FastifyInstance, db: Db, requireUser: Guard) {
  const audit = (userId: string, action: string, targetType: string, targetId: string | null, detail?: unknown) =>
    db.insert(auditLog).values({ userId, action, targetType, targetId, detail });

  app.patch('/api/rules', async (req): Promise<Settings> => {
    const user = await requireUser(req, 'admin');
    const change = settingsSchema.parse(req.body);
    const before = await loadSettings(db);
    for (const [key, value] of Object.entries(change)) {
      const old = before[key as keyof Settings];
      if (isDeepStrictEqual(old, value)) continue;
      await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
      await audit(user.id, 'setting.update', 'setting', key, { from: old, to: value });
    }
    return loadSettings(db);
  });

  /** Includes the ones turned off, which agents never see. */
  app.get('/api/outcomes/all', async (req): Promise<Outcome[]> => {
    await requireUser(req, 'admin');
    return db.select().from(outcomes).orderBy(desc(outcomes.active), asc(outcomes.sortOrder));
  });

  const nameTaken = async (name: string, except?: string) => {
    const same = await db.select({ id: outcomes.id }).from(outcomes)
      .where(and(sql`lower(${outcomes.name}) = lower(${name})`, except ? ne(outcomes.id, except) : undefined));
    if (same.length) throw new HttpError(409, 'There is already an outcome with that name.');
  };

  app.post('/api/outcomes', async (req, reply) => {
    const user = await requireUser(req, 'admin');
    const { name, kind } = newOutcomeSchema.parse(req.body);
    await nameTaken(name);
    const [row] = await db.insert(outcomes)
      .values({ name, ...rulesOf(kind), color: kindColor(kind), sortOrder: sql`(select coalesce(max(sort_order), 0) + 1 from outcomes)` }).returning();
    await audit(user.id, 'outcome.create', 'outcome', row!.id, { name });
    reply.status(201);
    return { id: row!.id };
  });

  app.patch('/api/outcomes/:id', async (req) => {
    const user = await requireUser(req, 'admin');
    const { id } = params.parse(req.params);
    const { kind, name, active, color, tracked } = outcomeEditSchema.parse(req.body);
    const [row] = await db.select().from(outcomes).where(eq(outcomes.id, id));
    if (!row) throw new HttpError(404, 'No such outcome.');
    const was = outcomeKind(row);
    const changes = (kind && kind !== was) || active === false;
    if (changes && row.autoSave) throw new HttpError(400, `${row.name} is saved by itself when nobody answers, so it can only be renamed.`);
    if (changes && was === 'dnc') {
      const others = await db.$count(outcomes, and(eq(outcomes.active, true), eq(outcomes.movesTo, 'dnc'), ne(outcomes.id, id)));
      if (!others) throw new HttpError(400, 'Agents need one outcome that adds to the Do Not Call list.');
    }
    if (name) await nameTaken(name, id);
    const set = { ...(name && { name }), ...(active !== undefined && { active }), ...(color !== undefined && { color }), ...(tracked !== undefined && { tracked }), ...(kind && kind !== was && rulesOf(kind)) };
    if (!Object.keys(set).length) return { ok: true };
    await db.update(outcomes).set(set).where(eq(outcomes.id, id));
    await audit(user.id, 'outcome.update', 'outcome', id, {
      ...(name && name !== row.name && { name: { from: row.name, to: name } }),
      ...(kind && kind !== was && { kind: { from: was, to: kind } }),
      ...(active !== undefined && { active }),
      ...(color !== undefined && { color }),
      ...(tracked !== undefined && { tracked }),
    });
    return { ok: true };
  });

  /** The order agents see, which also sets the 1–9 keys. */
  app.post('/api/outcomes/order', async (req) => {
    const user = await requireUser(req, 'admin');
    const { ids } = outcomeOrderSchema.parse(req.body);
    await db.transaction(async (tx) => {
      for (const [i, id] of ids.entries()) await tx.update(outcomes).set({ sortOrder: i }).where(eq(outcomes.id, id));
    });
    await audit(user.id, 'outcome.order', 'outcome', null);
    return { ok: true };
  });

  /** Who changed what, newest first. `skip` pages back. */
  app.get('/api/audit', async (req): Promise<{ rows: AuditRow[]; more: boolean }> => {
    await requireUser(req, 'admin');
    const { skip, userId } = z.object({ skip: z.coerce.number().int().min(0).default(0), userId: z.uuid().optional() }).parse(req.query);
    const target = sql<string | null>`case ${auditLog.targetType}
      when 'user' then (select u.name from ${users} u where u.id::text = ${auditLog.targetId})
      when 'campaign' then (select c.name from ${campaigns} c where c.id::text = ${auditLog.targetId})
      when 'outcome' then (select o.name from ${outcomes} o where o.id::text = ${auditLog.targetId})
      when 'note' then null
      when 'folder' then null
      else ${auditLog.targetId} end`;
    const rows = await db.select({ id: auditLog.id, at: auditLog.at, by: users.name, action: auditLog.action, target, detail: auditLog.detail })
      .from(auditLog).leftJoin(users, eq(users.id, auditLog.userId))
      .where(userId ? eq(auditLog.userId, userId) : undefined)
      .orderBy(desc(auditLog.at), desc(auditLog.id)).limit(PAGE + 1).offset(skip);
    return {
      more: rows.length > PAGE,
      rows: rows.slice(0, PAGE).map((r) => ({ ...r, at: r.at.toISOString(), detail: r.detail as AuditRow['detail'] })),
    };
  });
}
