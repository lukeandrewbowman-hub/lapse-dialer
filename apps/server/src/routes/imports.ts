import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  importSchema, kindOf, matchSchema, savedMappingSchema, timeZoneFor, toCents,
  type ImportField, type ImportResult, type MatchResult, type SavedMapping,
} from '@npd/shared';
import type { Db } from '../db';
import { auditLog, campaignEntries as entries, campaignFolders as folders, campaigns, clients, columnMappings, entryPolicies, importJobs } from '../db/schema';
import type { Guard } from '../http';
import type { Matcher } from '../services/matcher';
import { loadSettings } from '../services/settings';

/** Files from the same portal have the same header row, so the team's column choices are remembered by it. */
const signature = (heads: string[]) => createHash('sha256').update(heads.map((h) => h.toLowerCase().trim()).join('|')).digest('hex');

const chunks = <T>(list: T[], size = 500) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * 864e5).toISOString().slice(0, 10);

export function importRoutes(app: FastifyInstance, db: Db, requireUser: Guard, matcher: Matcher | null) {
  app.post('/api/import/saved-mapping', async (req): Promise<SavedMapping | { mapping: null }> => {
    await requireUser(req, 'manager');
    const { heads } = savedMappingSchema.parse(req.body);
    const [row] = await db.select().from(columnMappings).where(eq(columnMappings.signature, signature(heads)));
    return row ? { mapping: row.mapping as SavedMapping['mapping'], carrier: row.carrier } : { mapping: null };
  });

  app.post('/api/import/match', async (req): Promise<MatchResult> => {
    await requireUser(req, 'manager');
    const body = matchSchema.parse(req.body);
    if (!matcher) return { off: true };
    const { matches, carrier } = await matcher(body);
    const mapping: Partial<Record<ImportField, number>> = {};
    for (const { field, column } of matches) {
      const known = body.missing.includes(field) && body.columns.some((c) => c.index === column);
      if (known && !Object.values(mapping).includes(column)) mapping[field] = column;
    }
    return { off: false, mapping, carrier: carrier.slice(0, 40) || null };
  });

  /** Creates a campaign from a carrier file's clean rows. All of it is saved, or none of it. */
  app.post('/api/import', { bodyLimit: 40 * 1024 * 1024 }, async (req, reply): Promise<ImportResult> => {
    const user = await requireUser(req, 'manager');
    const body = importSchema.parse(req.body);
    const rules = await loadSettings(db);
    const result = await db.transaction(async (tx) => {
      let folderId: string | null = null;
      if (body.folder) {
        await tx.insert(folders).values({ name: body.folder }).onConflictDoNothing();
        folderId = (await tx.select().from(folders).where(eq(folders.name, body.folder)))[0]!.id;
      }
      const [campaign] = await tx.insert(campaigns).values({
        name: body.name, carrier: body.carrier, folderId, sourceFile: body.fileName, maxTries: rules.maxTries, createdBy: user.id,
      }).returning();

      // One client per phone number; their first (most urgent) row sets their place in the queue.
      const seen = new Set<string>();
      const people = body.rows.filter((r) => !seen.has(r.phone) && seen.add(r.phone));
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
          .values(part.map((r, i) => ({ campaignId: campaign!.id, clientId: clientIds.get(r.phone)!, position: n * 500 + i + 1 })))
          .returning({ id: entries.id, clientId: entries.clientId });
        for (const e of saved) entryIds.set(e.clientId, e.id);
      }
      for (const part of chunks(body.rows)) {
        await tx.insert(entryPolicies).values(part.map((r) => ({
          entryId: entryIds.get(clientIds.get(r.phone)!)!,
          productCode: r.product, productKind: kindOf(r.product), premiumCents: toCents(r.premium),
          // A policy paid to a date lapses when its grace period runs out.
          lapseDate: r.lapseDate ?? (r.paidTo && addDays(r.paidTo, rules.graceDays)),
          lastPayment: r.lastPayment, paymentStatus: r.paymentStatus, raw: r.raw,
        })));
      }
      await tx.insert(importJobs).values({
        campaignId: campaign!.id, userId: user.id, fileName: body.fileName, mapping: body.mapping,
        rowsIn: body.rowsIn, rowsKept: body.rows.length, rowsSkipped: Math.max(0, body.rowsIn - body.rows.length),
      });
      const remembered = { mapping: body.mapping, carrier: body.carrier };
      await tx.insert(columnMappings).values({ signature: signature(body.heads), ...remembered }).onConflictDoUpdate({ target: columnMappings.signature, set: remembered });
      await tx.insert(auditLog).values({ userId: user.id, action: 'campaign.import', targetType: 'campaign', targetId: campaign!.id, detail: { name: body.name, file: body.fileName, policies: body.rows.length } });
      return { campaignId: campaign!.id, clients: people.length, policies: body.rows.length };
    });
    reply.status(201);
    return result;
  });
}
