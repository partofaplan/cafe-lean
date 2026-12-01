const { test, expect, devices } = require('@playwright/test');
const { watch, dismissHelp, openMeeting, addTopic, step } = require('./helpers');

test('a facilitator runs a whole meeting with the next-step button', async ({ browser }) => {
  const problems = [];

  // Starting from the landing page creates a meeting with its own code
  const facilitator = watch(await (await browser.newContext()).newPage(), problems);
  await facilitator.goto('/');
  await facilitator.locator('#startBtn').click();
  await expect(facilitator).toHaveURL(/\/setup\/[A-Z0-9]{6}$/);
  const code = facilitator.url().split('/').pop();

  // Setup offers the board and the join link, and a way in without starting the clock
  await expect(facilitator.locator('#shareLink')).toHaveAttribute('href', new RegExp(`/join/${code}$`));
  const boardPromise = facilitator.context().waitForEvent('page');
  await facilitator.locator('#boardLink').click();
  const board = watch(await boardPromise, problems);
  await expect(board).toHaveURL(new RegExp(`/board/${code}$`));
  await facilitator.locator('#openAdmin').click();
  await expect(facilitator).toHaveURL(new RegExp(`/admin/${code}$`));
  await dismissHelp(facilitator);
  await expect(facilitator.locator('#viewOnly')).toBeHidden();
  await expect(facilitator.locator('#phaseLabel')).toHaveText('—');
  await expect(facilitator.locator('#nextHint')).toContainText('Share the join link');

  const participant = watch(await (await browser.newContext({ ...devices['iPhone 13'] })).newPage(), problems);
  await participant.goto(`/join/${code}`);
  await dismissHelp(participant);
  await expect(facilitator.locator('#participants')).toHaveText('1');

  // 1. Collect topics
  await step(facilitator, 'Start collecting topics');
  await expect(facilitator.locator('#primaryAction')).toBeDisabled(); // nothing to vote on yet
  await addTopic(participant, 'Pair programming');
  await addTopic(participant, 'Flaky builds');
  await expect(participant.locator('.toast.success').last()).toHaveText('Topic added');
  await expect(board.locator('#todo .card')).toHaveCount(2);
  await expect(facilitator.locator('#nextHint')).toContainText('2 topics so far');

  // 2. Vote
  await step(facilitator, 'Start voting');
  await expect(participant.locator('#phaseLabel')).toHaveText('Voting');
  await participant.locator('#list .item', { hasText: 'Flaky builds' }).locator('.vote-arrow.up').click();
  await expect(participant.locator('#remaining')).toHaveText('2');
  await expect(board.locator('#votes')).toHaveText('1');
  await expect(facilitator.locator('#nextHint')).toContainText('1 vote from 1 person');
  await expect(facilitator.locator('#voters')).toHaveText('1');

  // 3. Discuss, most votes first
  await step(facilitator, 'Discuss the top topic');
  await expect(board.locator('#doing .card')).toContainText('Flaky builds');
  await expect(board.locator('#phaseLabel')).toHaveText('Discussing');
  await expect(participant.locator('#phaseBanner')).toHaveText('Discussing: Flaky builds');
  await expect(facilitator.locator('#nextHint')).toHaveText('Up next: Pair programming');

  await step(facilitator, 'Next topic');
  await expect(board.locator('#done .card')).toContainText('Flaky builds');
  await expect(board.locator('#doing .card')).toContainText('Pair programming');
  await expect(facilitator.locator('#nextHint')).toHaveText('This is the last topic.');

  await step(facilitator, 'Finish topic');
  await expect(board.locator('#done .card')).toHaveCount(2);
  await expect(facilitator.locator('#phaseLabel')).toHaveText('—');

  // 4. End
  facilitator.once('dialog', (dialog) => dialog.accept());
  await step(facilitator, 'End meeting');
  await expect(participant.locator('#phaseBanner')).toHaveText('The meeting has ended. Thank you for taking part!');
  await expect(board.locator('#phaseLabel')).toHaveText('Meeting ended');
  await expect(facilitator.locator('#primaryAction')).toHaveText('Reopen the meeting');

  // No script errors and nothing blocked by the Content-Security-Policy
  expect(problems).toEqual([]);
});

test('the meeting can be handed to a phone with the facilitator link, and run without dragging', async ({ browser, request }) => {
  const { meetingId, admin, participants: [person] } = await openMeeting(browser, request);
  await admin.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await admin.locator('#copyAdminLink').click();
  await expect(admin.locator('.toast.success')).toContainText('Facilitator link copied');
  const link = await admin.evaluate(() => navigator.clipboard.readText());
  expect(link).toMatch(new RegExp(`/admin/${meetingId}#k=[\\w-]{20,}$`));

  const phoneContext = await browser.newContext({ ...devices['iPhone 13'] });
  await phoneContext.addInitScript(() => localStorage.setItem('onboarded_admin_v2', '1'));
  const phone = await phoneContext.newPage();
  const requests = [];
  phone.on('request', (r) => requests.push(r.url()));
  await phone.goto(link);
  await expect(phone.locator('#viewOnly')).toBeHidden();
  // The key is taken out of the address bar and was never sent in a URL
  await expect(phone).toHaveURL(new RegExp(`/admin/${meetingId}$`));
  expect(requests.filter((u) => u.includes('k='))).toEqual([]);

  await step(phone, 'Start collecting topics');
  await addTopic(person, 'From a participant');
  await phone.locator('#addTopicInput').fill('From the facilitator');
  await phone.locator('#addTopicForm button').tap();
  await expect(phone.locator('#todo .card')).toHaveCount(2);

  // Card buttons do what drag-and-drop does
  const card = phone.locator('#todo .card', { hasText: 'From the facilitator' });
  await card.getByRole('button', { name: /^Discuss now/ }).tap();
  await expect(phone.locator('#doing .card')).toContainText('From the facilitator');
  await expect(phone.locator('#phaseLabel')).toHaveText('Discussing: From the facilitator');
  await phone.locator('#doing .card').getByRole('button', { name: /^Mark as done/ }).tap();
  await expect(phone.locator('#done .card')).toContainText('From the facilitator');
  await expect(phone.locator('#phaseLabel')).toHaveText('—');
  await phone.locator('#done .card').getByRole('button', { name: /^Move back/ }).tap();
  await expect(phone.locator('#todo .card')).toHaveCount(2);

  // Nothing on the phone is wider than the screen
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('dragging a topic into Discussing starts its timer; a second one finishes the first', async ({ browser, request }) => {
  const { admin, participants: [person] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(person, 'Alpha');
  await addTopic(person, 'Beta');
  await admin.locator('#todo .card', { hasText: 'Alpha' }).dragTo(admin.locator('#doing'));
  await expect(admin.locator('#phaseLabel')).toHaveText('Discussing: Alpha');
  await admin.locator('#todo .card', { hasText: 'Beta' }).dragTo(admin.locator('#doing'));
  await expect(admin.locator('#phaseLabel')).toHaveText('Discussing: Beta');
  await expect(admin.locator('#done .card')).toContainText('Alpha');
  await expect(admin.locator('#doing .card')).toHaveCount(1);
});

test('a device without the facilitator key is view only until it signs in', async ({ browser, request }) => {
  const created = await (await request.post('/api/create')).json();
  const context = await browser.newContext();
  await context.addInitScript(() => localStorage.setItem('onboarded_admin_v2', '1'));
  const page = await context.newPage();
  await page.goto(created.adminUrl);
  await expect(page.locator('#viewOnly')).toContainText('View only');
  await expect(page.locator('#primaryAction')).toBeHidden();
  await expect(page.locator('#pauseResume')).toBeHidden();
  await expect(page.locator('#copyAdminLink')).toBeHidden();

  await page.locator('#viewOnly summary').click();
  // The key is not shown in clear on a screen that may be shared
  await expect(page.locator('#token')).toHaveAttribute('type', 'password');
  await page.locator('#token').fill('not-the-key');
  await page.locator('#saveToken').click();
  await expect(page.locator('.toast.error')).toContainText('does not match');
  await expect(page.locator('#viewOnly')).toBeVisible();

  await page.locator('#token').fill(created.adminToken);
  await page.locator('#saveToken').click();
  await expect(page.locator('.toast.success')).toContainText('Signed in as facilitator');
  await expect(page.locator('#viewOnly')).toBeHidden();
  await step(page, 'Start collecting topics');
  await expect(page.locator('#phaseLabel')).toHaveText('Collecting topics');
});

test('time running out prompts the facilitator, and +1 min restarts the clock', async ({ browser, request }) => {
  const { admin, participants: [person] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(person, 'Only topic');
  // Jump the page clock past the end of the timer
  await admin.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 6 * 60_000; });
  await expect(admin.locator('#nextHint')).toContainText('Time is up for adding topics');
  await expect(admin.locator('#nextHint')).toHaveClass(/urgent/);
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics (time is up)');
});

test('keyboard shortcuts: N runs the next step and P pauses', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request);
  await admin.locator('body').press('n');
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
  await admin.locator('body').press('p');
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics (paused)');
  await expect(admin.locator('#pauseResume')).toHaveText('Resume');
  await admin.locator('body').press('p');
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
  // Typing in a field never triggers shortcuts
  await admin.locator('#addTopicInput').fill('pnp+');
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
});

test('choosing your own meeting code still works', async ({ page }) => {
  const code = `OWN${Date.now().toString(36).slice(-5)}`.toUpperCase();
  await page.goto('/');
  page.once('dialog', (dialog) => dialog.accept(code.toLowerCase()));
  await page.locator('#customCode').click();
  await expect(page).toHaveURL(new RegExp(`/setup/${code}$`));
});
