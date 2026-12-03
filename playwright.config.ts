import { defineConfig } from '@playwright/test';

const url = 'http://127.0.0.1:3100';
const database = process.env.E2E_DATABASE_URL ?? 'postgres://dialer@127.0.0.1:5433/dialer_e2e';

/** A fixed-offset zone where it is now midday, so calling hours never block the tests. */
function middayZone() {
  const ahead = (12 - new Date().getUTCHours() + 24) % 24;
  const offset = ahead <= 12 ? ahead : ahead - 24;
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
}

export default defineConfig({
  testDir: 'e2e',
  use: { baseURL: url, viewport: { width: 1440, height: 900 }, screenshot: 'only-on-failure', timezoneId: middayZone() },
  workers: 1,
  reporter: process.env.CI ? [['list'], ['github']] : 'list', // 'github' puts failures on the run's page
  webServer: {
    command: 'node e2e/reset-db.mjs && node apps/server/dist/index.js',
    url: `${url}/healthz`,
    env: { NODE_ENV: 'test', PORT: '3100', APP_URL: url, DATABASE_URL: database },
    reuseExistingServer: false,
  },
});
