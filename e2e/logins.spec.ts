import { randomUUID } from 'node:crypto';
import { choosePassword, expect, newAdmin, signIn, test } from './fixtures';

test('admin sets up, invites an agent, and the agent signs in', async ({ page, baseURL }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await newAdmin(page, baseURL!, 'admin@example.com', 'Ada Admin');

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('tab', { name: 'Users' }).click();
  await page.getByLabel('Full name').fill('Sam Agent');
  await page.getByLabel('Email').fill('sam@example.com');
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  const link = await page.getByLabel('Password link').inputValue();
  await expect(page.getByTestId('user-row').filter({ hasText: 'Sam Agent' })).toContainText('Invited');
  await page.screenshot({ path: 'test-results/users.png' });

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  const agentPassword = randomUUID();
  await choosePassword(page, link, agentPassword);
  await signIn(page, 'sam@example.com', agentPassword);
  await expect(page.getByText('Your dials today')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Welcome, Sam Agent' })).toBeVisible();
  await page.getByRole('link', { name: 'Campaigns', exact: true }).click();
  await expect(page.getByLabel('Search campaigns')).toBeVisible();
  await expect(page.getByLabel('Carrier file')).toHaveCount(0);
  // Agents have their own settings, not the team's.
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('My tries per client').selectOption('2');
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(page.getByRole('tab')).toHaveCount(0);
});
