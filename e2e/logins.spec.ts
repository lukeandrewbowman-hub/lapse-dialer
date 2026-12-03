import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const database = process.env.E2E_DATABASE_URL ?? 'postgres://dialer@127.0.0.1:5433/dialer_e2e';

async function choosePassword(page: Page, link: string, password: string) {
  await page.goto(link);
  await page.getByLabel('New password').fill(password);
  await page.getByLabel('Type it again').fill(password);
  await page.getByRole('button', { name: 'Save password' }).click();
  await page.getByRole('link', { name: 'Sign in' }).click();
}
async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('admin sets up, invites an agent, and the agent signs in', async ({ page, baseURL }) => {
  const out = execFileSync('node', ['apps/server/dist/create-admin.js', 'admin@example.com', 'Ada Admin'], {
    env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: database, APP_URL: baseURL },
  }).toString();
  const adminPassword = randomUUID();
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await choosePassword(page, out.match(/http\S+/)![0], adminPassword);
  await signIn(page, 'admin@example.com', adminPassword);
  await expect(page.getByText('Welcome, Ada')).toBeVisible();

  await page.getByRole('link', { name: 'Users' }).click();
  await page.getByLabel('Full name').fill('Sam Agent');
  await page.getByLabel('Email').fill('sam@example.com');
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  const link = await page.getByLabel('Password link').inputValue();
  await expect(page.getByTestId('user-row')).toHaveCount(2);
  await page.screenshot({ path: 'test-results/users.png' });

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  const agentPassword = randomUUID();
  await choosePassword(page, link, agentPassword);
  await signIn(page, 'sam@example.com', agentPassword);
  await expect(page.getByText('Welcome, Sam')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Users' })).toHaveCount(0);
  await page.goto('/settings');
  await expect(page).toHaveURL(`${baseURL}/`);
});
