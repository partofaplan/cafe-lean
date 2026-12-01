const { expect } = require('@playwright/test');
const { test, openMeeting, addTopic, step } = require('./helpers');

// Moves a page's clock forward so the running timer has expired for it.
const jumpClock = (page, minutes) => page.evaluate((m) => { const real = Date.now.bind(Date); Date.now = () => real() + m * 60_000; }, minutes);

test('when discussion time is up, the room says whether to keep going', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  const board = await (await browser.newContext()).newPage();
  await board.goto(`/board/${meetingId}`);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Release cadence');
  await addTopic(alice, 'Office snacks');
  await step(admin, 'Start voting');
  await step(admin, 'Discuss the top topic');
  await expect(alice.locator('#continueCard')).toBeHidden();

  // Shorten the discussion to one minute, then wait it out on the server
  await admin.locator('#adjustTimers').click();
  await admin.locator('#mDurDiscuss').fill('1');
  await admin.locator('#mSave').click();
  await step(admin, 'Next topic');
  await expect(admin.locator('#phaseLabel')).toHaveText('Discussing: Office snacks');
  test.setTimeout(120_000);
  await expect(alice.locator('#continueCard')).toBeVisible({ timeout: 75_000 });
  await expect(alice.locator('#continueTitle')).toHaveText('Time is up. Keep discussing "Office snacks"?');

  await alice.getByRole('button', { name: /Keep going/ }).tap();
  await expect(alice.getByRole('button', { name: /Keep going/ })).toHaveAttribute('aria-pressed', 'true');
  await bob.getByRole('button', { name: /Move on/ }).tap();
  await bob.getByRole('button', { name: /Not sure/ }).tap(); // changes the answer, does not add one
  await expect(admin.locator('#nextHint')).toContainText('The room says: Keep going 1 · Not sure 1 · Move on 0');
  await expect(board.locator('#continueTally')).toHaveText('Time is up. Keep going? Keep going 1 · Not sure 1 · Move on 0');
  await expect(alice.locator('#continueNote')).toContainText('Keep going 1 · Not sure 1 · Move on 0');

  // The facilitator keeps going: the question closes and the clock runs again
  await admin.locator('#addMin').click();
  await expect(alice.locator('#continueCard')).toBeHidden();
  await expect(board.locator('#continueTally')).toBeHidden();
  await expect(admin.locator('#phaseLabel')).toHaveText('Discussing: Office snacks');
  await expect(admin.locator('#phaseTime')).toHaveText(/^(1:00|0:5\d)$/);
});

test('hidden vote totals stay hidden on every screen until voting ends', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  const board = await (await browser.newContext()).newPage();
  await board.goto(`/board/${meetingId}`);
  await admin.locator('#adjustTimers').click();
  await admin.locator('#mHideVotes').check();
  await admin.locator('#mSave').click();
  await expect(admin.locator('.toast.success')).toHaveText('Settings saved');

  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Quiet favourite');
  await addTopic(alice, 'Loud favourite');
  await step(admin, 'Start voting');
  await expect(alice.locator('#phaseBanner')).toContainText('Totals are hidden until voting ends');
  const bobsPick = bob.locator('#list .item', { hasText: 'Quiet favourite' });
  await bobsPick.locator('.vote-arrow.up').tap();
  await bobsPick.locator('.vote-arrow.up').tap();
  await expect(bob.locator('#remaining')).toHaveText('1');
  await expect(bobsPick.locator('.your-votes')).toHaveText('Your votes: 2');

  // Nobody sees per-topic totals, and nothing in the page holds them
  await expect(admin.locator('#nextHint')).toContainText('2 votes from 1 person');
  for (const page of [alice, bob]) await expect(page.locator('#list .vote-total')).toHaveText(['?', '?']);
  await expect(board.locator('#todo .card .votes')).toHaveText(['votes hidden', 'votes hidden']);
  await expect(admin.locator('#todo .card .votes')).toHaveText(['votes hidden', 'votes hidden']);

  // Closing voting reveals them and the real winner goes first
  await step(admin, 'Reveal votes and discuss the top topic');
  await expect(board.locator('#doing .card')).toContainText('Quiet favourite');
  await expect(board.locator('#doing .card .votes')).toHaveText('▲ 2');
  await expect(alice.locator('#list .item', { hasText: 'Quiet favourite' }).locator('.vote-total')).toHaveText('2');
});

test('the hidden-totals choice can be made on the setup page', async ({ browser, request }) => {
  const { meetingId, admin } = await openMeeting(browser, request);
  const setup = await admin.context().newPage();
  await setup.goto(`/setup/${meetingId}`);
  await expect(setup.locator('#hideVotes')).not.toBeChecked();
  await setup.locator('#hideVotes').check();
  await setup.locator('#saveDur').click();
  await expect(setup.locator('.toast.success')).toHaveText('Saved settings');
  // Wait for the facilitator screen to have received the change before opening its dialog
  await expect.poll(() => admin.evaluate(() => state.config.hideVotes)).toBe(true);
  await admin.locator('#adjustTimers').click();
  await expect(admin.locator('#mHideVotes')).toBeChecked();
});
