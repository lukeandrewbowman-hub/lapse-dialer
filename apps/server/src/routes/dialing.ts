import { and, eq, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { endCallSchema, nextSchema, outcomeSchema, prevSchema, SORTS, startCallSchema } from '@npd/shared';
import type { Db } from '../db';
import { campaignEntries as entries } from '../db/schema';
import type { Guard } from '../http';
import type { Jobs } from '../jobs';
import type { Ctm } from '../services/ctm';
import { callState, endCall, saveOutcome, setOutcome, startCall } from '../services/calls';
import { queueEntries, release, takeFromQueue } from '../services/queue';

const params = z.object({ id: z.uuid() });
const listQuery = z.object({ sort: z.enum(SORTS).default('urgent'), since: z.iso.datetime({ offset: true }).optional() });

export function dialingRoutes(app: FastifyInstance, db: Db, requireUser: Guard, jobs: Jobs, ctm: Ctm | null) {
  app.get('/api/campaigns/:id/entries', async (req) => {
    const user = await requireUser(req);
    const { sort, since } = listQuery.parse(req.query);
    return queueEntries(db, params.parse(req.params).id, sort, user.id, since ? new Date(since) : new Date(Date.now() - 864e5));
  });

  app.post('/api/campaigns/:id/next', async (req) => {
    const user = await requireUser(req);
    const { sort, timeZone, ...how } = nextSchema.parse(req.body);
    // Calls placed outside this app (old dialer, CTM website) only show in CTM. Without an answer from CTM, dialing goes on.
    const live = ctm ? await ctm.liveCalls().catch((error) => (req.log.warn(error), [])) : [];
    return takeFromQueue(db, params.parse(req.params).id, user.id, sort, timeZone, how, new Set(live.flatMap((c) => c.numbers)));
  });

  app.post('/api/campaigns/:id/prev', async (req) => {
    const user = await requireUser(req);
    const { sort, beforeEntryId } = prevSchema.parse(req.body);
    return takeFromQueue(db, params.parse(req.params).id, user.id, sort, undefined, { beforeEntryId });
  });

  app.post('/api/entries/:id/release', async (req) => {
    const user = await requireUser(req);
    await release(db, params.parse(req.params).id, user.id);
    return { ok: true };
  });

  app.post('/api/entries/:id/skip', async (req) => {
    const user = await requireUser(req);
    const { id } = params.parse(req.params);
    // Converted and do-not-call are never overwritten.
    await db.update(entries).set({ status: 'skipped', callbackAt: null }).where(and(eq(entries.id, id), ne(entries.status, 'converted'), ne(entries.status, 'dnc')));
    await release(db, id, user.id);
    return { ok: true };
  });

  app.post('/api/entries/:id/outcome', async (req) => {
    const user = await requireUser(req);
    return setOutcome(db, user.id, params.parse(req.params).id, outcomeSchema.parse(req.body));
  });

  app.post('/api/calls', async (req) => {
    const user = await requireUser(req);
    return startCall(db, user.id, startCallSchema.parse(req.body));
  });

  app.get('/api/calls/:id', async (req) => {
    const user = await requireUser(req);
    return callState(db, user.id, params.parse(req.params).id);
  });

  app.patch('/api/calls/:id', async (req) => {
    const user = await requireUser(req);
    const { id } = params.parse(req.params);
    const result = await endCall(db, user.id, id, endCallSchema.parse(req.body), jobs.listens);
    // The call is saved either way; a queue hiccup only means CTM's talk time arrives late or not at all.
    await jobs.syncTalkTime(id, result.auto).catch((error) => req.log.error(error));
    return result;
  });

  app.post('/api/calls/:id/outcome', async (req) => {
    const user = await requireUser(req);
    return saveOutcome(db, user.id, params.parse(req.params).id, outcomeSchema.parse(req.body));
  });
}
