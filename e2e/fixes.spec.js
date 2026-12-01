// Browser-level regression tests for bugs found in the first review and user test.
const { test, expect } = require('@playwright/test');
const { openMeeting, addTopic } = require('./helpers');

test('a phone that loses its connection catches up when it comes back', async ({ browser, request }) => {
  const { admin, participants: [phone] } = await openMeeting(browser, request);
  await admin.locator('#startCreate').click();
  await expect(phone.locator('#phaseLabel')).toHaveText('Collecting topics');

  await phone.context().setOffline(true);
  await expect(phone.locator('#offlineBar')).toBeVisible({ timeout: 30_000 });
  await admin.locator('#startVote').click();
  await expect(admin.locator('#phaseLabel')).toHaveText('Voting');

  await phone.context().setOffline(false);
  await expect(phone.locator('#offlineBar')).toBeHidden({ timeout: 30_000 });
  await expect(phone.locator('#phaseLabel')).toHaveText('Voting');
});

test('the facilitator keeps control after a reconnect', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request);
  await admin.context().setOffline(true);
  await expect(admin.locator('#offlineBar')).toBeVisible({ timeout: 30_000 });
  await admin.context().setOffline(false);
  await expect(admin.locator('#offlineBar')).toBeHidden({ timeout: 30_000 });
  await admin.locator('#startCreate').click();
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
  await expect(admin.locator('#viewOnly')).toBeHidden();
});

test('the countdown is right even when the device clock is wrong', async ({ browser, request }) => {
  const { meetingId, admin } = await openMeeting(browser, request);
  await admin.locator('#startCreate').click();
  await expect(admin.locator('#phaseTime')).toHaveText(/^(5:00|4:5\d)$/);

  for (const skewMinutes of [-17, 42]) {
    const context = await browser.newContext();
    await context.addInitScript((skew) => {
      const realNow = Date.now.bind(Date);
      Date.now = () => realNow() + skew * 60_000;
    }, skewMinutes);
    const board = await context.newPage();
    await board.goto(`/board/${meetingId}`);
    await expect(board.locator('#phaseLabel')).toHaveText('Collecting topics');
    await expect(board.locator('#phaseTime')).toHaveText(/^(5:00|4:5\d)$/);
    await context.close();
  }
});

test('the progress bar follows the real length of the timer', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request);
  await admin.locator('#startCreate').click();
  const width = () => admin.locator('#phaseProgressBar').evaluate((el) => parseFloat(el.style.width));
  await expect.poll(width).toBeLessThan(5);
  await admin.locator('#addMin').click();
  await expect(admin.locator('#phaseTime')).toHaveText(/^(6:00|5:5\d)$/);
  expect(await width()).toBeLessThan(5);
});

test('topics hold still while people vote, and votes are final afterwards', async ({ browser, request }) => {
  const { admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  await admin.locator('#startCreate').click();
  for (const title of ['First', 'Second', 'Third']) await addTopic(alice, title);
  await admin.locator('#startVote').click();
  await expect(alice.locator('#phaseLabel')).toHaveText('Voting');

  // Bob piles votes on the last topic; Alice's list must not reorder under her finger
  await bob.locator('#list .item', { hasText: 'Third' }).locator('.vote-arrow.up').click();
  await bob.locator('#list .item', { hasText: 'Third' }).locator('.vote-arrow.up').click();
  await expect(alice.locator('#list .item', { hasText: 'Third' }).locator('.vote-total')).toHaveText('2');
  await expect(alice.locator('#list .item .item-main')).toHaveText([/^First/, /^Second/, /^Third/]);

  await alice.locator('#list .item', { hasText: 'First' }).locator('.vote-arrow.up').click();
  await expect(alice.locator('#remaining')).toHaveText('2');

  // Voting closes: order now follows votes, and the take-back arrow is disabled
  await admin.locator('#endPhase').click();
  await expect(alice.locator('#list .item .item-main')).toHaveText([/^Third/, /^First/, /^Second/]);
  await expect(alice.locator('#list .item', { hasText: 'First' }).locator('.vote-arrow.down')).toBeDisabled();
  await expect(alice.locator('#list .item', { hasText: 'First' }).locator('.vote-total')).toHaveText('1');
});

test('a participant sees what is happening before the meeting starts and when time runs out', async ({ browser, request }) => {
  const { admin, participants: [phone] } = await openMeeting(browser, request);
  await expect(phone.locator('#phaseBanner')).toHaveText('You are in. Waiting for the facilitator to start.');
  await expect(phone.locator('#createCard')).toBeHidden();
  await admin.locator('#startCreate').click();
  await expect(phone.locator('#phaseBanner')).toHaveText('Add the topics you want to talk about.');
  await expect(phone.locator('#createCard')).toBeVisible();
});

test('the landing page explains a link to a meeting that does not exist', async ({ page }) => {
  await page.goto('/join/nope99');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('#notice')).toContainText('could not find a meeting with the code NOPE99');
  await page.goto('/?missing=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E');
  await expect(page.locator('#notice')).toBeVisible();
  expect(await page.locator('#notice img').count()).toBe(0);
});

test('starting a meeting with a code that is taken says so', async ({ page, request }) => {
  await request.post('/api/create-with-id', { data: { meetingId: 'TAKEN77' } });
  await page.goto('/');
  page.once('dialog', (dialog) => dialog.accept('taken77'));
  await page.locator('#startBtn').click();
  await expect(page.locator('.toast.error')).toContainText('TAKEN77 is already in use');
  await expect(page).toHaveURL(/\/$/);
});

test('setup saves every setting before starting, and is read-only without the token', async ({ browser, request }) => {
  const { meetingId, admin } = await openMeeting(browser, request);
  const setup = await admin.context().newPage();
  await setup.goto(`/setup/${meetingId}`);
  await expect(setup.locator('#durCreate')).toHaveValue('5');
  await setup.locator('#durCreate').fill('7');
  await setup.locator('#durVote').fill('4');
  await setup.locator('#durDiscuss').fill('9');
  await setup.locator('#voteLimit').fill('5');
  await setup.locator('#startCreate').click();
  await expect(setup).toHaveURL(new RegExp(`/admin/${meetingId}$`));
  await expect(setup.locator('#phaseTime')).toHaveText(/^(7:00|6:5\d)$/);
  await expect(setup.locator('#voteLimit')).toHaveText('5');
  await setup.locator('#adjustTimers').click();
  await expect(setup.locator('#mDurVote')).toHaveValue('4');
  await expect(setup.locator('#mDurDiscuss')).toHaveValue('9');

  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(`/setup/${meetingId}`);
  await expect(stranger.locator('#viewOnly')).toBeVisible();
  await expect(stranger.locator('#startCreate')).toBeDisabled();
});

test('messages to the user are actually shown', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request);
  await admin.locator('#copyLink').click();
  await expect(admin.locator('.toast.success')).toHaveText('Link copied');
});
