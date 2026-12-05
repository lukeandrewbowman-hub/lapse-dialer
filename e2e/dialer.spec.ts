import { ctmCalls, emit, expect, newAdmin, test } from './fixtures';

test('the dial loop, an inbound call and a call from the dial pad', async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  await newAdmin(page, baseURL!, 'lead@example.com', 'Lee Lead');

  // A campaign with three clients.
  await page.getByRole('link', { name: 'Campaigns', exact: true }).click();
  await page.getByRole('button', { name: 'New campaign' }).click();
  await page.getByLabel('Campaign name').fill('Aetna December');
  await page.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('link', { name: 'Aetna December', exact: true }).click();
  for (const [name, phone, lapse] of [['Rosa Diaz', '5552010001', '2026-12-20'], ['Ken Ito', '5552010002', '2026-12-08'], ['Ana Lopez', '5552010003', '']]) {
    await page.getByRole('button', { name: '+ Add client' }).click();
    await page.getByLabel('Client name').fill(name!);
    await page.getByLabel('Client phone').fill(phone!);
    if (lapse) await page.getByLabel('Lapse date').fill(lapse);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText(name!).first()).toBeVisible();
  }
  await expect(page.getByTestId('queue-row')).toHaveCount(3);
  await expect(page.getByTestId('queue-row').first()).toContainText('Ken Ito'); // most urgent first
  await expect(page.getByTestId('phone-status')).toContainText('online');

  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await page.getByRole('link', { name: 'Campaigns', exact: true }).click();
  await page.getByRole('link', { name: 'Aetna December', exact: true }).click();
  await expect(page.getByTestId('queue-row')).toHaveCount(3);

  // When CTM puts an agent who is away back online, they are set away again.
  await page.getByTestId('phone-status').click();
  await page.getByRole('menuitem', { name: 'offline' }).click();
  await emit(page, 'ctm:status', { status: 'offline' });
  await emit(page, 'ctm:status', { status: 'online' });
  await expect.poll(async () => (await ctmCalls(page)).filter((c) => c[0] === 'setStatus' && c[1] === 'offline').length).toBe(2);
  await expect(page.getByTestId('phone-status')).toContainText('offline');
  await page.getByTestId('phone-status').click();
  await page.getByRole('menuitem', { name: 'online' }).click();
  await emit(page, 'ctm:status', { status: 'online' });
  await expect(page.getByTestId('phone-status')).toContainText('online');

  // CTM's microphone test: its button must be on screen, and the drawer closes by itself afterwards.
  const check = page.getByText('Check Station to Get Started');
  await emit(page, 'ctm:stationCheck', { mode: 'on' });
  await expect(page.getByText('Press the blue button to start the phone')).toBeInViewport();
  await expect(check).toBeInViewport({ ratio: 1 });
  await emit(page, 'ctm:status', { status: 'offline' }); // the check does this itself, so it isn't the agent's choice
  await emit(page, 'ctm:status', { status: 'online' });
  await expect(page.getByTestId('phone-status')).toContainText('online');
  await emit(page, 'ctm:stationCheck', { mode: 'off' });
  await expect(check).not.toBeInViewport();

  // Start: dials the client picked in the queue.
  await page.getByTestId('queue-row').first().click();
  await expect(page.getByTestId('client-name')).toHaveText('Ken Ito');
  await page.getByRole('button', { name: 'Start dialing' }).click();
  await expect(page.getByTestId('dialer-state')).toHaveText('Dialing');
  await expect.poll(() => ctmCalls(page)).toContainEqual(['call', '+15552010002']);
  await emit(page, 'ctm:connecting', { to: '+15552010002' });
  // CTM can report an agent offline by itself: the call and the dialer carry on.
  await emit(page, 'ctm:status', { status: 'offline' });
  await expect(page.getByTestId('phone-status')).toContainText('offline');
  await expect(page.getByTestId('dialer-state')).toHaveText('Dialing');
  expect(await ctmCalls(page)).not.toContainEqual(['hangup']);
  await emit(page, 'ctm:status', { status: 'online' });
  await emit(page, 'ctm:start');
  await expect(page.getByTestId('dialer-state')).toHaveText('Live call');
  await expect(page.getByTestId('call-state')).toContainText('Connected');
  await page.getByRole('button', { name: 'Mute' }).click();
  await expect.poll(() => ctmCalls(page)).toContainEqual(['mute']);
  await expect(page.getByRole('button', { name: 'Unmute' })).not.toHaveCSS('background-color', 'rgb(255, 255, 255)'); // its text is white
  await page.screenshot({ path: 'test-results/dialer-live.png' });

  // CTM's hold() can't take anyone off hold: Resume asks CTM for each person being held.
  const resumed: string[] = [];
  const headers = { 'access-control-allow-origin': '*' };
  let works = false;
  await page.route('**/api/v1/accounts/1/calls/991/**', (r) => {
    const url = new URL(r.request().url()).pathname;
    if (r.request().headers().authentication !== 'ID fake session') return r.fulfill({ status: 401, headers, json: {} }); // CTM wants both parts
    if (url.endsWith('participants.json')) return r.fulfill({ headers, json: { participants: [{ sid: 'me', moderator: true }, { sid: 'client', held: true }, { sid: 'other', held: false }] } });
    if (url.includes('/holdwait/')) expect(r.request().postDataJSON()).toEqual({ hold: 'off' });
    resumed.push(url.split('/').pop()!);
    return r.fulfill({ headers, json: { success: works } });
  });
  await emit(page, 'ctm:live-activity-progress', { activity: { id: 991 } });
  await page.getByRole('button', { name: 'Hold', exact: true }).click();
  await expect(page.getByTestId('call-state')).toContainText('On hold');
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.getByText(/Resume didn't work/)).toBeVisible(); // never claims they're back when they aren't
  await expect(page.getByTestId('call-state')).toContainText('On hold');
  works = true;
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.getByTestId('call-state')).toContainText('Connected');
  expect(resumed).toEqual(['client', 'client']);
  // The keypad opens and closes. Park is CTM's own, which then ends the call for the agent.
  await page.getByRole('button', { name: 'Keypad' }).click();
  await expect(page.getByText(/type the numbers/i)).toBeVisible();
  await page.getByRole('button', { name: 'Keypad' }).click();
  await expect(page.getByText(/type the numbers/i)).toBeHidden();
  await page.getByRole('button', { name: 'Park', exact: true }).click();
  await expect.poll(() => ctmCalls(page)).toContainEqual(['transfer', { type: 'park' }]);
  await emit(page, 'ctm:end-activity');
  await expect(page.getByText('Call parked')).toBeVisible();
  // Nobody stayed on the line: it dials again by itself, and asks only after the last try.
  const sheet = page.getByRole('dialog', { name: 'How did the call go?' });
  for (const dials of [2, 3]) {
    await expect.poll(async () => (await ctmCalls(page)).filter((c) => c[1] === '+15552010002').length, { timeout: 10_000 }).toBe(dials);
    await expect(sheet).toBeHidden();
    await emit(page, 'ctm:failed');
  }

  // "No answer" is suggested and counts down; picking another outcome stops the timer.
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: /No answer/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('countdown')).toContainText('saving that in');
  await page.screenshot({ path: 'test-results/outcome.png' });
  await sheet.getByRole('button', { name: /Not interested/ }).click();
  await expect(page.getByTestId('countdown')).toBeEmpty();
  await sheet.getByLabel('Notes').fill('Already switched carriers');
  await sheet.getByRole('button', { name: 'Save & continue' }).click();

  // Moves on to the next client by itself.
  await expect.poll(() => ctmCalls(page)).toContainEqual(['call', '+15552010001']);
  await page.getByTitle('Mark answered (A)').click();
  await page.getByRole('button', { name: 'Pause dialing' }).click();
  await emit(page, 'ctm:failed');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByTestId('dialer-state')).toHaveText('Paused');
  await expect(page.getByTestId('queue-row').first()).toContainText('Not interested');

  // An outcome can be set without calling.
  await page.getByTestId('queue-row').first().click();
  await page.getByRole('button', { name: 'Set outcome' }).click();
  const listed = page.getByRole('dialog', { name: 'Set outcome' });
  await listed.getByRole('button', { name: /Will pay/ }).click();
  await listed.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('queue-row').first()).toContainText('Will pay');

  // An inbound call (here, a self-call) answered in our softphone and hung up leaves nothing stuck.
  const ring = { parameters: { CallSid: 'CA1', From: '+15559998888', To: 'client:agent', Params: 'account_id=1&call_id=4417' } };
  await page.route('**/api/v1/accounts/1/calls/4417.json', (r) => r.fulfill({ headers, json: { tracking_number: '+18775550100' } }));
  await emit(page, 'ctm:incomingCall', ring);
  await expect(page.getByTestId('line')).toHaveText('Customer service');
  await expect(page.getByRole('region', { name: 'Phone' })).toContainText('(555) 999-8888');
  await emit(page, 'ctm:resize'); // a teammate answered
  await expect(page.getByRole('button', { name: 'Answer', exact: true })).toBeHidden();
  await emit(page, 'ctm:incomingCall', ring);
  await page.getByRole('button', { name: 'Decline' }).click();
  await expect(page.getByLabel('Number to call')).toBeVisible();
  // Lead vendors show by name.
  await emit(page, 'ctm:incomingCall', { parameters: { From: '+16692793623', Params: 'call_id=4418' } });
  await expect(page.getByRole('region', { name: 'Phone' })).toContainText('Potential Risk(669) 279-3623Campbell, California, USLead vendor');
  await page.screenshot({ path: 'test-results/vendor.png' });
  await page.getByRole('button', { name: 'Decline' }).click();
  await expect(page.getByLabel('Number to call')).toBeVisible();
  await emit(page, 'ctm:incomingCall', ring);
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect.poll(() => ctmCalls(page)).toContainEqual(['answer', '4417']);
  await emit(page, 'ctm:start');
  await expect(page.getByTestId('call-state')).toContainText('Connected');
  // Answering opens the caller's file.
  await expect(page).toHaveURL(/\/clients\/5559998888$/);
  await page.getByRole('button', { name: 'Hang up' }).click();
  await expect(page.getByLabel('Number to call')).toBeVisible();
  await page.getByRole('link', { name: 'Back to Aetna December' }).click();
  await expect(page.getByTestId('dialer-state')).toHaveText('Paused');
  await expect(sheet).toBeHidden();

  await expect(page.getByTestId('phone-today')).toContainText('1Inbound');

  // The keypad stays folded until asked for, and a parked call can be picked up.
  await expect(page.getByRole('button', { name: /5\s*JKL/ })).toBeHidden();
  await page.getByRole('button', { name: 'Keypad' }).click();
  await expect(page.getByRole('button', { name: /5\s*JKL/ })).toBeVisible();
  await page.route(/\/accounts\/1\/calls\?call_status=hold/, (r) => r.fulfill({ headers, json: { calls: [{ id: 552, name: 'Pat Parked', caller_number: '+15552018888' }] } }));
  await page.getByRole('button', { name: 'Parked' }).click();
  await expect(page.getByLabel('Parked calls')).toContainText('(555) 201-8888');
  await page.screenshot({ path: 'test-results/parked.png' });
  await page.getByLabel('Parked calls').getByRole('button', { name: 'Answer' }).click();
  await expect.poll(() => ctmCalls(page)).toContainEqual(['answer', '552']);

  // The client on screen is filled in, and can be cleared.
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByLabel('Number to call')).toHaveValue('');

  // A call from the dial pad, outside the dialer, is logged and the phone goes back to ready.
  await page.getByLabel('Number to call').fill('555 201 7777');
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  await expect.poll(() => ctmCalls(page)).toContainEqual(['call', '+15552017777']);
  await expect(page).toHaveURL(/\/clients\/5552017777$/); // and their file opens
  await emit(page, 'ctm:start');
  await emit(page, 'ctm:end-activity');
  await emit(page, 'ctm:live-activity'); // late news of the same call
  await expect(page.getByLabel('Number to call')).toBeVisible();
  await page.getByRole('button', { name: 'Set outcome' }).click();
  await listed.getByRole('button', { name: /Already paid/ }).click();
  await listed.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: /Activity & call history/ }).click();
  await page.getByRole('tab', { name: 'Calls' }).click();
  await expect(page.getByText('Already paid').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/client-outcome.png' });

  await page.getByRole('link', { name: 'Back to Aetna December' }).click();

  // Resume redials the client whose outcome was cancelled; Next hangs up and moves on.
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect.poll(async () => (await ctmCalls(page)).filter((c) => c[1] === '+15552010001').length).toBe(2);
  await emit(page, 'ctm:start');
  await page.getByRole('button', { name: 'Next' }).click();
  await expect.poll(() => ctmCalls(page)).toContainEqual(['hangup']);
  await expect.poll(() => ctmCalls(page)).toContainEqual(['call', '+15552010003']);
  await expect(page.getByTestId('client-name')).toHaveText('Ana Lopez');
  // Any other page has a button back to where they were.
  await page.getByRole('link', { name: 'Callbacks' }).click();
  await page.getByRole('link', { name: 'Back to Aetna December' }).click();
  await expect(page.getByTestId('client-name')).toHaveText('Ana Lopez');
  await page.screenshot({ path: 'test-results/dialer.png' });
});
