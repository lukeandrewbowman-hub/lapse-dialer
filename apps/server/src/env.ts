import { z } from 'zod';

const LOCAL_DB = 'postgres://dialer@127.0.0.1:5433/dialer';

export function loadEnv(source: NodeJS.ProcessEnv = process.env) {
  const local = source.NODE_ENV === 'development' || source.NODE_ENV === 'test';
  // Outside local development nothing has a fallback: a missing value stops the server.
  const fallback = (value: string) => (local ? z.string().min(1).default(value) : z.string().min(1));
  const schema = z.object({
    DATABASE_URL: fallback(LOCAL_DB),
    BETTER_AUTH_SECRET: local ? fallback('local-development-only-not-a-secret') : z.string().min(32),
    APP_URL: fallback('http://localhost:5173'),
    PORT: z.coerce.number().default(3000),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(local ? 0 : 1),
    // Phones stay signed out until all three CTM values are set.
    CTM_ACCOUNT_ID: z.string().optional(),
    CTM_ACCESS_KEY: z.string().optional(),
    CTM_SECRET_KEY: z.string().optional(),
    // Without these, client files show only our own data and carrier columns are matched by rules alone.
    TLD_API_ID: z.string().optional(),
    TLD_API_KEY: z.string().optional(),
    ANTHROPIC_API_KEY: z.string().optional(),
    // Together with Claude's and CTM's keys: short calls get their outcome from the recording.
    DEEPGRAM_API_KEY: z.string().optional(),
  });
  const set = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ''));
  const env = schema.parse({ APP_URL: set.RENDER_EXTERNAL_URL, ...set });
  return { ...env, APP_URL: new URL(env.APP_URL).origin, production: !local };
}
export type Env = ReturnType<typeof loadEnv>;
