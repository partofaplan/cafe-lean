const { test, expect, devices } = require('@playwright/test');

test('a facilitator and a participant can run a meeting end to end', async ({ browser }) => {
  const code = `E2E${Date.now().toString(36).slice(-6)}`.toUpperCase();
  const problems = [];
  const watch = (page) => {
    page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });
    return page;
  };

  // Facilitator creates the meeting from the landing page
  const facilitator = watch(await (await browser.newContext()).newPage());
  await facilitator.goto('/');
  facilitator.once('dialog', (dialog) => dialog.accept(code));
  await facilitator.locator('#startBtn').click();
  await expect(facilitator).toHaveURL(new RegExp(`/setup/${code}$`));
  await facilitator.locator('#startCreate').click();
  await expect(facilitator).toHaveURL(new RegExp(`/admin/${code}$`));
  await expect(facilitator.locator('#phaseLabel')).toHaveText('Creating topics');

  // Shared board
  const board = watch(await (await browser.newContext()).newPage());
  await board.goto(`/board/${code}`);

  // Participant joins on a phone and proposes a topic
  const participant = watch(await (await browser.newContext({ ...devices['iPhone 13'] })).newPage());
  await participant.goto(`/join/${code}`);
  const gotIt = participant.locator('#hClose');
  if (await gotIt.isVisible()) await gotIt.click();
  await participant.locator('#topicInput').fill('Should we try pair programming?');
  await participant.locator('#submitBtn').click();
  await expect(participant.locator('#list .item')).toHaveCount(1);
  await expect(board.locator('#todo .card')).toContainText('Should we try pair programming?');

  // Voting
  const adminHelp = facilitator.locator('#hClose');
  if (await adminHelp.isVisible()) await adminHelp.click();
  await facilitator.locator('#startVote').click();
  await expect(participant.locator('#phaseLabel')).toHaveText('Voting');
  await participant.locator('.vote-arrow.up').click();
  await expect(participant.locator('#remaining')).toHaveText('2');
  await expect(board.locator('#todo .card .votes')).toHaveText('▲ 1');
  await expect(board.locator('#votes')).toHaveText('1');

  // Discussion
  await facilitator.locator('#todo .card').dragTo(facilitator.locator('#doing'));
  await expect(board.locator('#doing .card')).toContainText('Should we try pair programming?');
  await facilitator.locator('#doing .card button', { hasText: 'Start Timer' }).click();
  await expect(board.locator('#phaseLabel')).toHaveText('Discussing');
  await expect(participant.locator('#phaseBanner')).toContainText('Discuss');

  // No script errors and nothing blocked by the Content-Security-Policy
  expect(problems).toEqual([]);
});

test('a second device without the admin token is told it is view only', async ({ browser, request }) => {
  const created = await (await request.post('/api/create')).json();
  const page = await (await browser.newContext()).newPage();
  await page.goto(created.adminUrl);
  await expect(page.locator('.toast', { hasText: 'View only' })).toBeVisible();
  const help = page.locator('#hClose');
  if (await help.isVisible()) await help.click();
  await page.locator('#startCreate').click();
  await expect(page.locator('.toast.error')).toContainText('not signed in as the facilitator');
  await expect(page.locator('#phaseLabel')).toHaveText('—');

  // Entering the token signs the device in
  await page.locator('#token').fill(created.adminToken);
  await page.locator('#saveToken').click();
  await expect(page.locator('.toast.success')).toContainText('Signed in as facilitator');
  await page.locator('#startCreate').click();
  await expect(page.locator('#phaseLabel')).toHaveText('Creating topics');
});
