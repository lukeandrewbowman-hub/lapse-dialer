import type { FastifyInstance } from 'fastify';
import type { Directory } from '@npd/shared';
import { HttpError, type Guard } from '../http';
import type { Ctm } from '../services/ctm';

export function ctmRoutes(app: FastifyInstance, requireUser: Guard, ctm: Ctm | null) {
  app.get('/api/ctm/directory', async (req): Promise<Directory> => {
    const user = await requireUser(req);
    if (!ctm) return { numbers: [], agents: [] };
    const { numbers, agents } = await ctm.directory().catch((error) => {
      req.log.error(error);
      throw new HttpError(502, 'CTM did not send its numbers and team.');
    });
    return { numbers, agents: agents.filter((a) => a.email.toLowerCase() !== user.email) };
  });

  /** For when CTM turns down the same request from the agent's own phone. */
  app.post<{ Params: { id: string; action: string } }>('/api/ctm/calls/:id/:action', async (req) => {
    await requireUser(req);
    const { id, action } = req.params;
    if (!/^\d{1,20}$/.test(id) || (action !== 'resume' && action !== 'park')) throw new HttpError(400, 'Unknown call or action.');
    if (!ctm) throw new HttpError(503, 'The CTM keys are not set');
    await ctm.changeHold(id, action).catch((error: Error) => {
      req.log.error({ action, reason: error.message }, 'CTM hold');
      throw new HttpError(502, error.message);
    });
    return { ok: true };
  });

  app.register(async (scope) => {
    // CTM's phone chooses its own request format. Nothing in the body is used.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'string' }, (_req, _body, done) => done(null, undefined));
    /** Signs CTM's embedded phone in as the signed-in agent, never as an address sent by the browser. */
    scope.route({
      method: ['GET', 'POST'],
      url: '/api/ctm/phone-access',
      async handler(req, reply) {
        const user = await requireUser(req);
        if (!ctm) return reply.status(400).send({ status: 'error', message: 'The CTM keys are not set on the server yet.' });
        const [firstName = '', ...rest] = user.name.split(/\s+/);
        const result = await ctm.phoneAccess({ email: user.email, firstName, lastName: rest.join(' '), sessionId: user.id });
        if (result.status === 'error') reply.status(400);
        return result;
      },
    });
  });
}
