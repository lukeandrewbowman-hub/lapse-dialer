import { randomUUID } from 'node:crypto';
import { choosePassword, expect, newAdmin, signIn, test } from './fixtures';

test('admin sets up, invites an agent, and the agent signs in', async ({ page, baseURL }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await newAdmin(page, baseURL!, 'admin@example.com', 'Ada Admin');

  await page.getByRole('link', { name: 'Settings' }).click();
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
  await expect(page.getByText('Sam Agent')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Manage campaigns' })).toHaveCount(0);
  await page.goto('/settings');
  await expect(page).toHaveURL(`${baseURL}/`);
});
