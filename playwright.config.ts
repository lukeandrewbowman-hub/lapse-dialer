import { defineConfig } from '@playwright/test';

const url = 'http://127.0.0.1:3100';
const database = process.env.E2E_DATABASE_URL ?? 'postgres://dialer@127.0.0.1:5433/dialer_e2e';

export default defineConfig({
  testDir: 'e2e',
  use: { baseURL: url, viewport: { width: 1440, height: 900 }, screenshot: 'only-on-failure' },
  webServer: {
    command: 'node e2e/reset-db.mjs && node apps/server/dist/index.js',
    url: `${url}/healthz`,
    env: { NODE_ENV: 'test', PORT: '3100', APP_URL: url, DATABASE_URL: database },
    reuseExistingServer: false,
  },
});
