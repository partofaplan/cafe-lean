const { test, expect, devices } = require('@playwright/test');
const { watch, dismissHelp } = require('./helpers');

test('a facilitator and a participant can run a meeting end to end', async ({ browser }) => {
  const code = `E2E${Date.now().toString(36).slice(-6)}`.toUpperCase();
  const problems = [];

  // Facilitator creates the meeting from the landing page
  const facilitator = watch(await (await browser.newContext()).newPage(), problems);
  await facilitator.goto('/');
  facilitator.once('dialog', (dialog) => dialog.accept(code));
  await facilitator.locator('#startBtn').click();
  await expect(facilitator).toHaveURL(new RegExp(`/setup/${code}$`));
  await facilitator.locator('#startCreate').click();
  await expect(facilitator).toHaveURL(new RegExp(`/admin/${code}$`));
  await expect(facilitator.locator('#phaseLabel')).toHaveText('Collecting topics');
  await expect(facilitator.locator('#viewOnly')).toBeHidden();

  // Shared board
  const board = watch(await (await browser.newContext()).newPage(), problems);
  await board.goto(`/board/${code}`);

  // Participant joins on a phone and proposes a topic
  const participant = watch(await (await browser.newContext({ ...devices['iPhone 13'] })).newPage(), problems);
  await participant.goto(`/join/${code}`);
  await dismissHelp(participant);
  await participant.locator('#topicInput').fill('Should we try pair programming?');
  await participant.locator('#submitBtn').click();
  await expect(participant.locator('.toast.success')).toHaveText('Topic added');
  await expect(participant.locator('#list .item')).toHaveCount(1);
  await expect(board.locator('#todo .card')).toContainText('Should we try pair programming?');
  await expect(board.locator('#participants')).toHaveText('1');

  // Voting
  await dismissHelp(facilitator);
  await facilitator.locator('#startVote').click();
  await expect(participant.locator('#phaseLabel')).toHaveText('Voting');
  await participant.locator('.vote-arrow.up').click();
  await expect(participant.locator('#remaining')).toHaveText('2');
  await expect(board.locator('#todo .card .votes')).toHaveText('▲ 1');
  await expect(board.locator('#votes')).toHaveText('1');

  // Discussion
  await facilitator.locator('#todo .card').dragTo(facilitator.locator('#doing'));
  await expect(board.locator('#doing .card')).toContainText('Should we try pair programming?');
  await facilitator.locator('#promptAdvance', { hasText: 'Start Timer' }).click();
  await expect(board.locator('#phaseLabel')).toHaveText('Discussing');
  await expect(participant.locator('#phaseBanner')).toHaveText('Discussing: Should we try pair programming?');
  // The card's own timer button disappears while its timer runs
  await expect(facilitator.locator('#doing .card button', { hasText: 'Start Timer' })).toHaveCount(0);

  // Finishing the topic ends the discussion instead of leaving a timer running on nothing
  await facilitator.locator('#doing .card').dragTo(facilitator.locator('#done'));
  await expect(facilitator.locator('#phaseLabel')).toHaveText('—');
  await expect(participant.locator('#phaseBanner')).toContainText('Waiting for the facilitator');

  // No script errors and nothing blocked by the Content-Security-Policy
  expect(problems).toEqual([]);
});

test('a second device without the admin token is told it is view only', async ({ browser, request }) => {
  const created = await (await request.post('/api/create')).json();
  const page = await (await browser.newContext()).newPage();
  await page.goto(created.adminUrl);
  await expect(page.locator('#viewOnly')).toContainText('View only');
  await dismissHelp(page);
  await page.locator('#startCreate').click();
  await expect(page.locator('.toast.error')).toContainText('not signed in as the facilitator');
  await expect(page.locator('#phaseLabel')).toHaveText('—');

  // Entering the token signs the device in
  await page.locator('#token').fill(created.adminToken);
  await page.locator('#saveToken').click();
  await expect(page.locator('.toast.success')).toContainText('Signed in as facilitator');
  await expect(page.locator('#viewOnly')).toBeHidden();
  await page.locator('#startCreate').click();
  await expect(page.locator('#phaseLabel')).toHaveText('Collecting topics');
});
