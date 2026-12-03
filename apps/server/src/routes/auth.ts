import type { FastifyInstance } from 'fastify';
import { CLIENT_IP_HEADER, type AuthKit } from '../auth';
import type { Env } from '../env';
import type { Guard } from '../http';

export function authRoutes(app: FastifyInstance, { auth }: AuthKit, requireUser: Guard, env: Env) {
  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    async handler(req, reply) {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
      headers.set(CLIENT_IP_HEADER, req.ip); // overwrites anything the browser sent
      headers.delete('content-length');
      const response = await auth.handler(new Request(new URL(req.url, env.APP_URL), {
        method: req.method,
        headers,
        body: req.body === undefined ? undefined : JSON.stringify(req.body),
      }));
      reply.status(response.status);
      for (const [key, value] of response.headers) if (key !== 'set-cookie') reply.header(key, value);
      const cookies = response.headers.getSetCookie();
      if (cookies.length) reply.header('set-cookie', cookies);
      return reply.send(response.body ? await response.text() : null);
    },
  });

  app.get('/api/me', (req) => requireUser(req));
}
