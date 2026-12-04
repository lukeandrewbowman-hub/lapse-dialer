import { execFileSync } from 'node:child_process';
import { database, expect, newAdmin, test } from './fixtures';

/** Two weeks of calls by a small team, put straight into the test database. */
const seed = `
  insert into users (email, name, role) values ('tia@example.com', 'Tia Brooks', 'agent'), ('omar@example.com', 'Omar Haddad', 'agent'), ('june@example.com', 'June Park', 'manager');
  insert into campaigns (name, max_tries) values ('Team Page December', 3);
  insert into clients (phone, first_name, last_name, timezone) select '55577700' || lpad(i::text, 2, '0'), (array['Grace','Hector','Ivy','Jonas','Kira','Leon'])[1 + i % 6], 'Teamtest' || i, 'America/New_York' from generate_series(1, 12) i;
  insert into campaign_entries (campaign_id, client_id, position, status, callback_at)
    select c.id, k.id, row_number() over (order by k.phone), 'callback', now() + (row_number() over (order by k.phone) - 4) * interval '5 hours'
    from campaigns c, clients k where c.name = 'Team Page December' and k.phone like '55577700%' order by k.phone limit 9;
  insert into calls (entry_id, client_id, user_id, direction, to_number, source, started_at, ended_at, talk_seconds, outcome_id, notes)
    select e.id, e.client_id, u.id, 'out', '5557770001', 'dialer', now() - d * interval '1 day' - n * interval '1 second', now() - d * interval '1 day', (n * 37 + d * 11) % 240,
      (select id from outcomes o where o.name = case when n % 9 = 0 then 'Payment fixed' when n % 3 = 0 then 'Will pay' else 'No answer' end),
      'Asked us to ring back once their daughter is home with the bank card'
    from users u, generate_series(0, 13) d, generate_series(1, 40) n, campaign_entries e
    where u.email in ('tia@example.com', 'omar@example.com') and e.position = 1 + n % 9 and e.campaign_id = (select id from campaigns where name = 'Team Page December')
      and n <= 12 + (d * 7 + length(u.name) * 3) % 28;`;

test('team board, callbacks, Do Not Call and settings', async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await newAdmin(page, baseURL!, 'boss@example.com', 'Bea Boss');
  execFileSync('node', ['--input-type=module', '-e', `import pg from 'pg'; const c = new pg.Client({ connectionString: process.env.DB }); await c.connect(); await c.query(process.env.SEED); await c.end();`],
    { cwd: 'apps/server', env: { ...process.env, DB: database, SEED: seed } });
  await page.reload();

  await page.getByRole('link', { name: 'Team', exact: true }).click();
  const tia = page.getByTestId('agent-row').filter({ hasText: 'Tia Brooks' });
  await expect(tia).toContainText('Last call');
  await page.getByRole('button', { name: /dials$/ }).nth(5).hover();
  await page.screenshot({ path: 'test-results/team.png' });

  // A callback opens its campaign with that client chosen.
  await page.getByRole('link', { name: /^Callbacks/ }).click();
  await expect(page.getByRole('heading', { name: /Due now/ })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Callbacks');
  await page.screenshot({ path: 'test-results/callbacks.png' });
  // One can be scheduled for anybody, without calling first.
  await page.getByRole('button', { name: 'Schedule callback' }).click();
  const form = page.getByRole('dialog', { name: 'Schedule callback' });
  await form.getByLabel('Name').fill('Zoe Later');
  await form.getByLabel('Phone number').fill('555 777 0055');
  await form.getByRole('button', { name: 'Tomorrow 9 AM' }).click();
  await page.screenshot({ path: 'test-results/schedule-callback.png' });
  await form.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(page.getByTestId('callback-row').filter({ hasText: 'Zoe Later' })).toContainText('Bea Boss');
  // It can be changed afterwards.
  await page.getByRole('button', { name: 'Edit callback with Zoe Later' }).click();
  const change = page.getByRole('dialog', { name: 'Edit callback' });
  await expect(change.getByLabel('Callback time')).toHaveValue('540');
  await change.getByLabel('Notes').fill('Ask for the new card');
  await change.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('callback-row').filter({ hasText: 'Zoe Later' })).toContainText('Ask for the new card');
  // That time is now taken for this agent, so the next one is offered instead.
  await page.getByRole('button', { name: 'Schedule callback' }).click();
  await form.getByRole('button', { name: 'Tomorrow 9 AM' }).click();
  await expect(form.getByLabel('Callback time')).toHaveValue('570');
  await form.getByRole('button', { name: 'Cancel' }).click();
  // Home has it in the calendar.
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome, Bea Boss');
  const calendar = page.getByRole('region', { name: 'My callbacks' });
  if (new Date(Date.now() + 864e5).getMonth() !== new Date().getMonth()) await calendar.getByRole('button', { name: 'Next month' }).click();
  await calendar.getByRole('button', { name: /, 1 callback$/ }).first().click();
  await expect(page.getByTestId('agenda-row')).toContainText('Zoe Later');
  await page.screenshot({ path: 'test-results/home.png' });
  await page.getByRole('link', { name: /^Callbacks/ }).first().click();
  // Dealt with: an outcome takes it off the page.
  await page.getByTestId('callback-row').filter({ hasText: 'Zoe Later' }).getByRole('button', { name: 'Set outcome' }).click();
  const sheet = page.getByRole('dialog', { name: 'Set outcome' });
  await sheet.getByRole('button', { name: /Payment fixed/ }).click();
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('callback-row').filter({ hasText: 'Zoe Later' })).toHaveCount(0);
  const callback = page.getByTestId('callback-row').filter({ hasText: 'Teamtest3' });
  await callback.getByRole('link', { name: 'Open' }).click();
  await expect(page.getByTestId('client-name')).toContainText('Teamtest3');
  await expect(page.getByText(/[AP]M there/).first()).toBeVisible();
  await page.screenshot({ path: 'test-results/callback-open.png' });

  await page.getByRole('button', { name: 'Set outcome' }).first().click();
  await sheet.getByRole('button', { name: /Payment fixed/ }).click();
  await sheet.getByRole('button', { name: 'Postdate' }).click();
  await sheet.getByLabel('Payment date').fill('2030-01-15');
  await sheet.getByRole('button', { name: '+ Add another payment' }).click();
  await sheet.getByLabel('Payment 2', { exact: true }).fill('2030-01-29');
  await page.screenshot({ path: 'test-results/payment-date.png' });
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toHaveCount(0);

  // At the end of the week, someone says what went through.
  await page.getByRole('link', { name: 'Tracking' }).click();
  const payment = page.getByTestId('payment-row').filter({ hasText: 'Teamtest3' });
  await expect(payment).toContainText('2 payments');
  await page.screenshot({ path: 'test-results/payments.png' });
  await payment.getByRole('button', { name: 'Yes' }).click();
  await expect(payment).toContainText('Went through');
  await page.getByRole('tab', { name: 'By agent' }).click();
  await page.getByRole('button', { name: 'Bea Boss, Payment fixed: 2' }).click();
  await expect(page.getByTestId('tracked-client')).toHaveCount(2);
  await page.screenshot({ path: 'test-results/tracking.png' });

  // A result saved by mistake can be put right.
  await page.getByRole('button', { name: 'Edit outcome for Zoe Later' }).click();
  const fix = page.getByRole('dialog', { name: 'Edit outcome' });
  await expect(fix.getByRole('button', { name: /Payment fixed/ })).toHaveAttribute('aria-pressed', 'true');
  await fix.getByRole('button', { name: /Renewal/ }).click();
  await fix.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Bea Boss, Renewal: 1' })).toBeVisible();
  // Deals, and the pay that follows from them.
  await page.getByRole('link', { name: 'Deals' }).click();
  await page.getByRole('button', { name: 'Log a deal' }).click();
  const deal = page.getByRole('dialog', { name: 'Log a deal' });
  await deal.getByLabel('Client').fill('Dina Dealer');
  await deal.getByLabel('State').selectOption('TX');
  await deal.getByLabel('Product').selectOption({ label: 'Cancer' });
  await deal.getByLabel('Monthly premium').fill('50');
  await expect(deal.getByTestId('estimate')).toHaveText('Business $504.00 · Agent $50.00');
  await deal.getByRole('button', { name: '+ Add another policy' }).click();
  await deal.getByLabel('Product').nth(1).selectOption({ label: 'Option 3: Dental, Vision & Hearing' });
  await deal.getByLabel('Monthly premium').nth(1).fill('$40');
  await page.screenshot({ path: 'test-results/deal.png' });
  await deal.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('deal-row')).toHaveCount(1);
  await page.screenshot({ path: 'test-results/deals.png' });
  await page.getByRole('tab', { name: 'Weekly pay' }).click();
  await page.getByRole('button', { name: '2 policies' }).click();
  await page.getByTestId('pay-deal').filter({ hasText: /^Cancer/ }).getByRole('button', { name: 'Yes' }).click();
  await page.getByLabel('Weekly base pay for Bea Boss').fill('400');
  await page.getByLabel('Weekly base pay for Bea Boss').press('Enter');
  await expect(page.getByTestId('pay-row').filter({ hasText: 'Bea Boss' })).toContainText('$450.00');
  await page.screenshot({ path: 'test-results/pay.png' });
  await page.getByRole('tab', { name: 'Statements' }).click();
  await expect(page.getByTestId('statement-row')).toHaveCount(8);
  await expect(page.getByTestId('statement-line')).toHaveCount(2);
  await page.screenshot({ path: 'test-results/statements.png' });
  await page.getByRole('tab', { name: 'Commissions' }).click();
  await expect(page.getByTestId('commission-row')).toHaveCount(14);
  await page.screenshot({ path: 'test-results/commissions.png' });
  await page.getByRole('tab', { name: 'Rates' }).click();
  await expect(page.getByTestId('product-row')).toHaveCount(7);
  await page.screenshot({ path: 'test-results/rates.png' });

  await page.getByRole('link', { name: 'Do Not Call' }).click();
  await page.getByLabel('Phone numbers').fill('(555) 777-0011\n555.777.0012');
  await page.getByLabel('Reason').fill('Asked in writing');
  await page.getByRole('button', { name: 'Add to list' }).click();
  const blocked = page.getByTestId('dnc-row').filter({ hasText: 'Asked in writing' });
  await expect(blocked).toHaveCount(2);
  await page.screenshot({ path: 'test-results/dnc.png' });
  page.on('dialog', (d) => void d.accept());
  await blocked.first().getByRole('button', { name: 'Remove' }).click();
  await expect(blocked).toHaveCount(1);

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('tab', { name: 'Outcomes' }).click();
  await page.getByLabel('New outcome').fill('Moved away');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByTestId('outcome-row')).toHaveCount(17);
  await page.screenshot({ path: 'test-results/outcomes.png' });
  await page.getByRole('button', { name: 'Turn off' }).last().click(); // leaves the list as the other tests expect it
  await expect(page.getByRole('button', { name: 'Turn on' })).toHaveCount(1);
  await page.getByRole('tab', { name: 'Team rules' }).click();
  await page.getByLabel('Grace days').fill('30');
  await page.screenshot({ path: 'test-results/rules.png' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await page.getByLabel('Grace days').fill('31');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('tab', { name: 'Change log' }).click();
  await expect(page.getByTestId('log-row').filter({ hasText: 'Grace days in carrier files: 31 to 30' })).toContainText('Bea Boss');
  await page.screenshot({ path: 'test-results/log.png' });
});
