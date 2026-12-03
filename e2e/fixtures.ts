import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test as base, expect, type Page } from '@playwright/test';

export const database = process.env.E2E_DATABASE_URL ?? 'postgres://dialer@127.0.0.1:5433/dialer_e2e';
const mock = readFileSync(new URL('./mock-ctm.js', import.meta.url), 'utf8');

/** Every page gets the fake CTM phone instead of the real one. */
export const test = base.extend({
  page: async ({ page }, use) => {
    await page.route('https://app.calltrackingmetrics.com/**', (route) =>
      route.request().url().endsWith('.js') ? route.fulfill({ contentType: 'text/javascript', body: mock }) : route.abort(),
    );
    await use(page);
  },
});
export { expect };

export async function choosePassword(page: Page, link: string, password: string) {
  await page.goto(link);
  await page.getByLabel('New password').fill(password);
  await page.getByLabel('Type it again').fill(password);
  await page.getByRole('button', { name: 'Save password' }).click();
  await page.getByRole('link', { name: 'Sign in' }).click();
}

export async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** A new admin, signed in. */
export async function newAdmin(page: Page, baseURL: string, email: string, name: string) {
  const out = execFileSync('node', ['apps/server/dist/create-admin.js', email, name], {
    env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: database, APP_URL: baseURL },
  }).toString();
  const password = randomUUID();
  await choosePassword(page, out.match(/http\S+/)![0], password);
  await signIn(page, email, password);
  await expect(page.getByText('Your dials today')).toBeVisible();
}

export const ctmCalls = (page: Page) => page.evaluate(() => (window as unknown as { __ctm: { calls: unknown[][] } }).__ctm.calls);
export const emit = (page: Page, name: string, detail: object = {}) =>
  page.evaluate(([n, d]) => (window as unknown as { __ctm: { emit: (n: string, d: object) => void } }).__ctm.emit(n, d), [name, detail] as const);
