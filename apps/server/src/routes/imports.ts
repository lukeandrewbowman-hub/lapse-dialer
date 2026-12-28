import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  findPhonesSchema, importSchema, kindOf, matchSchema, timeZoneFor, toCents,
  type FindPhonesResult, type ImportField, type ImportResult, type MatchResult,
} from '@npd/shared';
import type { Db } from '../db';
import { auditLog, campaignEntries as entries, campaignFolders as folders, campaigns, clients, entryPolicies, importJobs } from '../db/schema';
import { HttpError, type Guard } from '../http';
import type { Matcher } from '../services/matcher';
import { findPhone } from '../services/people';
import { loadSettings } from '../services/settings';
import type { Tld } from '../services/tld';

const chunks = <T>(list: T[], size = 500) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * 864e5).toISOString().slice(0, 10);

export function importRoutes(app: FastifyInstance, db: Db, requireUser: Guard, matcher: Matcher | null, tld: Tld | null) {
  app.post('/api/import/match', async (req): Promise<MatchResult> => {
    await requireUser(req, 'manager');
    const body = matchSchema.parse(req.body);
    if (!matcher) return { off: true };
    const { matches, carrier } = await matcher.columns(body);
    const mapping: Partial<Record<ImportField, number>> = {};
    for (const { field, column } of matches) {
      const known = body.missing.includes(field) && body.columns.some((c) => c.index === column);
      if (known && !Object.values(mapping).includes(column)) mapping[field] = column;
    }
    return { off: false, mapping, carrier: carrier.slice(0, 40) || null };
  });

  app.post('/api/import/phones', async (req): Promise<FindPhonesResult> => {
    await requireUser(req, 'manager');
    const { people } = findPhonesSchema.parse(req.body);
    if (!tld) return { off: true };
    const find = (p: (typeof people)[number]) => findPhone(tld, matcher, p);
    const phones = await Promise.all(people.map((p) => find(p).catch(() => find(p)))).catch((error) => {
      req.log.error(error);
      throw new HttpError(502, /refused/.test(error.message) ? error.message : 'TLD did not answer, so nothing was imported. Try again in a moment.');
    });
    return { off: false, phones };
  });

  /** Creates or extends a campaign from a carrier file's clean rows. All of it is saved, or none of it. */
  app.post('/api/import', { bodyLimit: 40 * 1024 * 1024 }, async (req, reply): Promise<ImportResult> => {
    const user = await requireUser(req, 'manager');
    const body = importSchema.parse(req.body);
    const rules = await loadSettings(db);
    const result = await db.transaction(async (tx) => {
      const existing = new Set<string>();
      let last = 0;
      let campaign: typeof campaigns.$inferSelect;
      if (body.campaignId) {
        // Serialize additions so two imports cannot reserve the same queue positions.
        const [target] = await tx.select().from(campaigns).where(eq(campaigns.id, body.campaignId)).for('update');
        if (!target) throw new HttpError(404, 'Campaign no longer exists.');
        if (target.archivedAt) throw new HttpError(409, 'Choose an active campaign.');
        campaign = target;
        const current = await tx.select({ phone: clients.phone, position: entries.position })
          .from(entries).innerJoin(clients, eq(entries.clientId, clients.id))
          .where(eq(entries.campaignId, target.id));
        for (const row of current) {
          existing.add(row.phone);
          last = Math.max(last, row.position);
        }
      } else {
        let folderId: string | null = null;
        if (body.folder) {
          await tx.insert(folders).values({ name: body.folder }).onConflictDoNothing();
          folderId = (await tx.select().from(folders).where(eq(folders.name, body.folder)))[0]!.id;
        }
        const [created] = await tx.insert(campaigns).values({
          name: body.name, carrier: body.carrier, folderId, sourceFile: body.fileName, maxTries: rules.maxTries, createdBy: user.id,
        }).returning();
        campaign = created!;
      }
      // Skip the entire existing entry, including its policies, regardless of call status.
      const rows = body.rows.filter((r) => !existing.has(r.phone));
      const skipped = new Set(body.rows.filter((r) => existing.has(r.phone)).map((r) => r.phone)).size;

      // One client per phone number; their first (most urgent) row sets their place in the queue.
      const seen = new Set<string>();
      const people = rows.filter((r) => !seen.has(r.phone) && seen.add(r.phone));
      const clientIds = new Map<string, string>();
      for (const part of chunks(people)) {
        const keep = (column: string) => sql.raw(`coalesce(clients.${column}, excluded.${column})`);
        const saved = await tx.insert(clients).values(part.map((r) => ({
          phone: r.phone, firstName: r.firstName, lastName: r.lastName, email: r.email, address: r.address,
          city: r.city, state: r.state, zip: r.zip, dob: r.dob, timezone: timeZoneFor(r.state, r.zip),
        }))).onConflictDoUpdate({
          target: clients.phone,
          // What we already know about a client is never overwritten, only filled in.
          set: {
            firstName: keep('first_name'), lastName: keep('last_name'), email: keep('email'), address: keep('address'),
            city: keep('city'), state: keep('state'), zip: keep('zip'), dob: keep('dob'), timezone: keep('timezone'),
          },
        }).returning({ id: clients.id, phone: clients.phone });
        for (const c of saved) clientIds.set(c.phone, c.id);
      }
      const entryIds = new Map<string, string>();
      for (const [n, part] of chunks(people).entries()) {
        const saved = await tx.insert(entries)
          .values(part.map((r, i) => ({ campaignId: campaign.id, clientId: clientIds.get(r.phone)!, position: last + n * 500 + i + 1 })))
          .returning({ id: entries.id, clientId: entries.clientId });
        for (const e of saved) entryIds.set(e.clientId, e.id);
      }
      for (const part of chunks(rows)) {
        await tx.insert(entryPolicies).values(part.map((r) => ({
          entryId: entryIds.get(clientIds.get(r.phone)!)!,
          productCode: r.product, productKind: kindOf(r.product), premiumCents: toCents(r.premium),
          // A policy paid to a date lapses when its grace period runs out.
          lapseDate: r.lapseDate ?? (r.paidTo && addDays(r.paidTo, rules.graceDays)),
          paidTo: r.lapseDate ? null : r.paidTo,
          lastPayment: r.lastPayment, paymentStatus: r.paymentStatus, raw: r.raw,
        })));
      }
      await tx.insert(importJobs).values({
        campaignId: campaign.id, userId: user.id, fileName: body.fileName, mapping: body.mapping,
        rowsIn: body.rowsIn, rowsKept: rows.length, rowsSkipped: Math.max(0, body.rowsIn - rows.length),
      });
      await tx.insert(auditLog).values({ userId: user.id, action: body.campaignId ? 'campaign.append' : 'campaign.import', targetType: 'campaign', targetId: campaign.id, detail: { name: campaign.name, skipped, file: body.fileName, policies: rows.length } });
      return { campaignId: campaign.id, clients: people.length, ...(body.campaignId ? { alreadyInCampaign: skipped } : {}), policies: rows.length };
    });
    reply.status(body.campaignId ? 200 : 201);
    return result;
  });
}
