import { fromNodeHeaders } from 'better-auth/node';
import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { hasRole, type Role, type User } from '@npd/shared';
import type { AuthKit } from './auth';
import type { Db } from './db';
import { users } from './db/schema';

export class HttpError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message);
  }
}

export function createGuard(db: Db, { auth }: AuthKit) {
  /** The signed-in, active user with at least this role, read fresh from the database. */
  return async function requireUser(req: FastifyRequest, needed: Role = 'agent'): Promise<User> {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) throw new HttpError(401, 'Please sign in.');
    const [row] = await db.select().from(users).where(eq(users.id, session.user.id));
    if (!row?.active) throw new HttpError(401, 'Please sign in.');
    if (!hasRole(row.role, needed)) throw new HttpError(403, 'You do not have access to that.');
    return toUser(row);
  };
}
export type Guard = ReturnType<typeof createGuard>;

export const toUser = (u: typeof users.$inferSelect): User => ({
  id: u.id, email: u.email, name: u.name, role: u.role, active: u.active, ctmUserId: u.ctmUserId, maxTries: u.maxTries, outcomeAutoSaveSeconds: u.outcomeAutoSaveSeconds, voicemail: u.voicemail,
});
