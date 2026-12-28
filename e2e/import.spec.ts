import { ctmCalls, emit, expect, newAdmin, test } from './fixtures';

const file = `Lapse report,,,,,,,
Policy Number,Insured Name,Agent Phone,Cell Phone,Plan Description,Paid To Date,Modal Premium,State
A1,"DIAZ, ROSA",8005550100,555-301-0001,Cancer Plan B,2026-11-15,$42.10,FL
A2,KEN ITO,8005550100,(555) 301-0002,AOBGFSL1,11/04/2026,31.00,
A3,NO PHONE,8005550100,,Dental,11/01/2026,20.00,TX
A4,PAID UP,8005550100,5553010004,Dental,12/31/2099,20.00,TX
`;
const tld = {
  state: 'found',
  client: { name: 'Ken Ito', email: 'ken@example.com', address: '12 Oak Street', city: 'Dallas', state: 'TX', zip: '75201', county: 'Dallas', dob: '1958-03-04' },
  policies: [
    { code: 'AOBGFSL1', carrier: 'AETNA', premiumCents: 3100, faceCents: 1_000_000, sold: '2025-01-05', extra: [['Mode', 'Monthly']] },
    { code: 'CHAS2', carrier: 'AETNA', premiumCents: 2250, faceCents: null, sold: '2025-02-01', extra: [] },
    { code: 'DVH1', carrier: 'AETNA', premiumCents: 4099, faceCents: null, sold: '', quoted: true, extra: [] },
  ],
  notes: [1, 2, 3, 4, 5].map((n) => ({ id: `tld-${n}`, body: n === 1 ? 'New draft account ••••9012' : `Spoke with Ken about payment ${n}`, by: 'Sam', at: `2026-0${9 - n}-01`, masked: n === 1 })),
};

test('import a carrier file, see the TLD file, choose a caller ID and transfer to a teammate', async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  await page.route('**/api/clients/5553010002/tld', (r) => r.fulfill({ json: tld }));
  await page.route('**/api/ctm/directory', (r) => r.fulfill({ json: { numbers: [{ id: '77', number: '+18885550100', name: 'Main' }], agents: [{ id: '12', name: 'Sam Seller', email: 'sam@example.com' }] } }));
  await newAdmin(page, baseURL!, 'imp@example.com', 'Ivy Import');

  await page.getByRole('link', { name: 'Campaigns', exact: true }).click();
  await page.route('**/api/import/phones', (r) => {
    expect(r.request().postDataJSON().people).toMatchObject([{ name: 'No Phone', state: 'TX' }]);
    return r.fulfill({ json: { off: false, phones: [null] } });
  });
  await page.getByLabel('Carrier file').setInputFiles({ name: 'aetna_lapse.csv', mimeType: 'text/csv', buffer: Buffer.from(file) });
  // The campaign is made without any questions; clients TLD couldn't place are named.
  await expect(page.getByTestId('import-summary')).toHaveText('2 imported, 1 left out');
  await expect(page.getByText('No Phone', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/import.png' });
  await page.getByRole('link', { name: 'Open campaign' }).click();
  // Ken is most urgent; his TLD file is beside the carrier's.
  await expect(page.getByTestId('queue-row')).toHaveCount(2);
  await expect(page.getByTestId('client-name')).toHaveText('Ken Ito');
  await expect(page.getByText('$53.50', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show 1 quoted' }).click();
  await expect(page.getByText('$40.99')).toBeVisible();

  // An admin's product name shows everywhere.
  await page.getByTestId('tld-policy').first().getByRole('button', { name: 'AOBGFSL1' }).click();
  await page.getByLabel('Name for AOBGFSL1').fill('Final expense');
  await page.getByLabel('Name for AOBGFSL1').press('Enter');
  await expect(page.getByTestId('queue-row').first()).toContainText('Final expense');
  await page.getByRole('button', { name: /Activity & call history/ }).click();
  await page.getByLabel('Add a note').fill('Prefers mornings');
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(page.getByText('Prefers mornings')).toBeVisible();
  await expect(page.getByTestId('phone-status')).toContainText('online');
  await page.screenshot({ path: 'test-results/client-file.png' });

  // Calls go out from the chosen number, and a click transfers to a teammate.
  await page.getByLabel('Call from').selectOption('77');
  await page.getByRole('button', { name: 'Start dialing' }).click();
  await expect.poll(() => ctmCalls(page)).toContainEqual(['call', '+15553010002']);
  expect(await ctmCalls(page)).toContainEqual(['dialFrom', 77]);
  await emit(page, 'ctm:start');
  // Aetna and other numbers can join a call; teammates can't.
  await page.getByRole('button', { name: 'Add call' }).click();
  await expect(page.getByRole('button', { name: 'Sam Seller' })).toHaveCount(0);
  await page.getByRole('button', { name: /^Add Aetna/ }).click();
  await expect.poll(() => ctmCalls(page)).toContainEqual(['add', { object: 'receiving_number', what: 'receiving_number', dial: '+18662726630' }]);
  await page.getByRole('button', { name: 'Transfer', exact: true }).click();
  await page.screenshot({ path: 'test-results/transfer.png' });
  await page.getByRole('button', { name: 'Sam Seller' }).click();
  await expect.poll(() => ctmCalls(page)).toContainEqual(['transfer', { object: 'agent', what: 'agent', dial: 12 }]);
  await page.getByTitle('Mark answered (A)').click();
  await page.getByRole('button', { name: 'Pause dialing' }).click();
  await emit(page, 'ctm:end-activity');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();

  await page.getByRole('link', { name: 'Home' }).click();
  await page.getByLabel('Look up a client').fill('5553010001');
  await page.getByRole('button', { name: /Rosa Diaz/ }).click();
  await expect(page.getByTestId('client-name')).toHaveText('Rosa Diaz');
  await page.screenshot({ path: 'test-results/client-page.png' });
});

test('append skips existing phones and importing the same file twice is safe', async ({ page, baseURL }) => {
  await newAdmin(page, baseURL!, 'append@example.com', 'Alex Append');
  const campaigns = page.getByRole('link', { name: 'Campaigns', exact: true });
  const upload = (csv: string) => page.getByLabel('Carrier file').setInputFiles({
    name: 'weekly.csv', mimeType: 'text/csv', buffer: Buffer.from('Name,Phone\n' + csv),
  });
  await campaigns.click();
  await upload('Kim Lee,5553010111\n');
  await expect(page.getByTestId('queue-row')).toHaveCount(1);
  const url = page.url();
  const id = new URL(url).pathname.split('/').pop()!;
  await campaigns.click();
  await page.getByLabel('Import destination').selectOption('append');
  for (const summary of ['1 added, 1 already in campaign', '0 added, 2 already in campaign']) {
    await expect(page.getByLabel('Carrier file')).toBeDisabled();
    await page.getByLabel('Existing campaign', { exact: true }).selectOption(id);
    await upload('Other Name,(555) 301-0111\nAli Tran,5553010112\nAli Tran,5553010112\n');
    await expect(page.getByTestId('import-summary')).toHaveText(summary);
    if (summary.startsWith('1')) await page.getByRole('button', { name: 'Import another' }).click();
  }
  await page.getByRole('link', { name: 'Open campaign' }).click();
  await expect(page).toHaveURL(url);
  await expect(page.getByTestId('queue-row')).toHaveCount(2);
  await expect(page.getByTestId('queue-row').filter({ hasText: 'Kim Lee' })).toHaveCount(1);
});
