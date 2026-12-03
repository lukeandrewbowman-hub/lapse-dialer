import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { eq } from 'drizzle-orm';
import { MIN_PASSWORD } from '@npd/shared';
import type { Db } from './db';
import * as schema from './db/schema';
import type { Env } from './env';

export const LINK_HOURS = 72;
export const CLIENT_IP_HEADER = 'x-npd-client-ip';

export function createAuth(db: Db, env: Env) {
  // No email service: when an admin asks for a set-password link, it is caught here and handed back to them.
  const linkRequest = new AsyncLocalStorage<{ token?: string }>();

  const auth = betterAuth({
    baseURL: env.APP_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.APP_URL],
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: schema.users, session: schema.sessions, account: schema.accounts,
        verification: schema.verifications, rateLimit: schema.rateLimits,
      },
    }),
    user: {
      additionalFields: {
        role: { type: 'string', input: false, defaultValue: 'agent' },
        active: { type: 'boolean', input: false, defaultValue: true },
        ctmUserId: { type: 'string', input: false, required: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD,
      resetPasswordTokenExpiresIn: LINK_HOURS * 3600,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ token }) => {
        const request = linkRequest.getStore();
        if (request) request.token = token;
      },
    },
    // Only the endpoints the app uses are reachable.
    disabledPaths: ['/sign-up/email', '/request-password-reset', '/update-user', '/change-email', '/delete-user'],
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const [user] = await db.select({ active: schema.users.active }).from(schema.users).where(eq(schema.users.id, session.userId));
            if (!user?.active) throw new APIError('FORBIDDEN', { message: 'This account is turned off.' });
          },
        },
      },
    },
    session: { expiresIn: 60 * 60 * 24 * 14, updateAge: 60 * 60 * 24 },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 100,
      customRules: { '/sign-in/email': { window: 60, max: 10 }, '/reset-password': { window: 60, max: 10 }, '/change-password': { window: 60, max: 10 } },
    },
    advanced: {
      database: { generateId: () => randomUUID() },
      useSecureCookies: env.production,
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    telemetry: { enabled: false },
  });

  /** A one-time link where this person chooses their password (invite or reset). */
  async function passwordLink(email: string): Promise<string> {
    const request: { token?: string } = {};
    await linkRequest.run(request, () => auth.api.requestPasswordReset({ body: { email } }));
    if (!request.token) throw new Error('Could not create a password link.');
    // The token rides after # so it never reaches server or proxy logs.
    return `${env.APP_URL}/reset#${request.token}`;
  }

  return { auth, passwordLink };
}
export type AuthKit = ReturnType<typeof createAuth>;
