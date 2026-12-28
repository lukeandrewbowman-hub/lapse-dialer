import { asc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addEntrySchema, campaignEditSchema, campaignSchema, folderSchema, type Campaign } from '@npd/shared';
import type { Db } from '../db';
import { auditLog, campaignEntries as entries, campaignFolders as folders, campaigns, clients, entryPolicies } from '../db/schema';
import { HttpError, type Guard } from '../http';
import { loadSettings } from '../services/settings';

const params = z.object({ id: z.uuid() });

export function campaignRoutes(app: FastifyInstance, db: Db, requireUser: Guard) {
  const audit = (userId: string, action: string, targetType: string, targetId: string, detail?: unknown) =>
    db.insert(auditLog).values({ userId, action, targetType, targetId, detail });

  app.get('/api/campaigns', async (req): Promise<Campaign[]> => {
    const me = await requireUser(req);
    const rows = await db
      .select({
        c: campaigns,
        total: sql<number>`count(${entries.id})::int`,
        toCall: sql<number>`(count(${entries.id}) filter (where
          (${entries.status} in ('new', 'in_progress') and ${entries.tries} < coalesce(${me.maxTries}::int, ${campaigns.maxTries}))
          or (${entries.status} = 'callback' and ${entries.callbackAt} <= now())))::int`,
      })
      .from(campaigns)
      .leftJoin(entries, eq(entries.campaignId, campaigns.id))
      .groupBy(campaigns.id)
      .orderBy(asc(campaigns.name));
    return rows.map(({ c, total, toCall }) => ({
      id: c.id, name: c.name, folderId: c.folderId, carrier: c.carrier, maxTries: c.maxTries, archived: c.archivedAt !== null, total, toCall,
    }));
  });

  app.post('/api/campaigns', async (req, reply) => {
    const user = await requireUser(req, 'manager');
    const body = campaignSchema.parse(req.body);
    const rules = await loadSettings(db);
    const [row] = await db.insert(campaigns).values({ maxTries: rules.maxTries, ...body, createdBy: user.id }).returning();
    await audit(user.id, 'campaign.create', 'campaign', row!.id, { name: row!.name });
    reply.status(201);
    return { id: row!.id };
  });

  app.patch('/api/campaigns/:id', async (req) => {
    const user = await requireUser(req, 'manager');
    const { id } = params.parse(req.params);
    const { archived, ...change } = campaignEditSchema.parse(req.body);
    const set = { ...change, ...(archived !== undefined && { archivedAt: archived ? new Date() : null }) };
    if (!Object.keys(set).length) return { ok: true };
    const rows = await db.update(campaigns).set(set).where(eq(campaigns.id, id)).returning();
    if (!rows.length) throw new HttpError(404, 'No such campaign.');
    await audit(user.id, 'campaign.update', 'campaign', id, { ...change, archived });
    return { ok: true };
  });

  app.delete('/api/campaigns/:id', async (req) => {
    const user = await requireUser(req, 'manager');
    const { id } = params.parse(req.params);
    const [row] = await db.delete(campaigns).where(eq(campaigns.id, id)).returning();
    if (!row) throw new HttpError(404, 'No such campaign.');
    await audit(user.id, 'campaign.delete', 'campaign', id, { name: row.name });
    return { ok: true };
  });

  app.get('/api/folders', async (req) => {
    await requireUser(req);
    return db.select({ id: folders.id, name: folders.name }).from(folders).orderBy(asc(folders.sortOrder), asc(folders.name));
  });

  app.post('/api/folders', async (req, reply) => {
    const user = await requireUser(req, 'manager');
    const [row] = await db.insert(folders).values(folderSchema.parse(req.body)).onConflictDoNothing().returning();
    if (!row) throw new HttpError(409, 'There is already a folder with that name.');
    await audit(user.id, 'folder.create', 'folder', row.id, { name: row.name });
    reply.status(201);
    return { id: row.id };
  });

  app.delete('/api/folders/:id', async (req) => {
    const user = await requireUser(req, 'manager');
    const { id } = params.parse(req.params);
    await db.delete(folders).where(eq(folders.id, id)); // its campaigns stay, with no folder
    await audit(user.id, 'folder.delete', 'folder', id);
    return { ok: true };
  });

  /** Add one client to a campaign by hand. */
  app.post('/api/entries', async (req, reply) => {
    await requireUser(req);
    const body = addEntrySchema.parse(req.body);
    const [firstName, ...rest] = body.name.split(/\s+/);
    const entryId = await db.transaction(async (tx) => {
      const [campaign] = await tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, body.campaignId)).for('update');
      if (!campaign) throw new HttpError(404, 'No such campaign.');
      await tx.insert(clients).values({ phone: body.phone, firstName, lastName: rest.join(' ') || null }).onConflictDoNothing();
      const [client] = await tx.select({ id: clients.id }).from(clients).where(eq(clients.phone, body.phone));
      const [{ last }] = (await tx.select({ last: sql<number>`coalesce(max(${entries.position}), 0)::int` }).from(entries)
        .where(eq(entries.campaignId, campaign.id))) as [{ last: number }];
      const [entry] = await tx.insert(entries).values({ campaignId: campaign.id, clientId: client!.id, position: last + 1 }).onConflictDoNothing().returning();
      if (!entry) throw new HttpError(409, 'That number is already in this campaign.');
      if (body.product || body.lapseDate) await tx.insert(entryPolicies).values({ entryId: entry.id, productKind: body.product || null, lapseDate: body.lapseDate });
      return entry.id;
    });
    reply.status(201);
    return { id: entryId };
  });

  /** Take one client out of a campaign. Their calls and results are kept. */
  app.delete('/api/entries/:id', async (req) => {
    const user = await requireUser(req);
    const { id } = params.parse(req.params);
    const [row] = await db
      .select({ entry: entries, campaign: campaigns.name, phone: clients.phone, first: clients.firstName, last: clients.lastName })
      .from(entries)
      .innerJoin(campaigns, eq(campaigns.id, entries.campaignId))
      .innerJoin(clients, eq(clients.id, entries.clientId))
      .where(eq(entries.id, id));
    if (!row) throw new HttpError(404, 'That client is no longer in this campaign.');
    const { claimedBy, claimedUntil } = row.entry;
    if (claimedBy && claimedBy !== user.id && claimedUntil && claimedUntil > new Date()) {
      throw new HttpError(409, 'A teammate is calling this client. Try again when they are done.');
    }
    await db.transaction(async (tx) => {
      await tx.delete(entries).where(eq(entries.id, id));
      await tx.insert(auditLog).values({
        userId: user.id, action: 'entry.remove', targetType: 'phone', targetId: row.phone,
        detail: { campaign: row.campaign, client: [row.first, row.last].filter(Boolean).join(' ') },
      });
    });
    return { ok: true };
  });
}
