const { expect } = require('@playwright/test');
const { test, openMeeting, addTopic, step } = require('./helpers');

// Starts a discussion with a timer of a couple of seconds, so the test sees a real expiry
// without waiting out a minute (the test server allows short timers; the interface does not).
const shortDiscussion = (admin, title) => admin.evaluate((wanted) => {
  const topic = state.topics.find((t) => t.title === wanted);
  return new Promise((resolve) => socket.emit('start_phase', { phase: 'discuss', topicId: topic.id, minutes: 0.04 }, resolve));
}, title);

test('when discussion time is up, the room says whether to keep going', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  const board = await (await browser.newContext()).newPage();
  await board.goto(`/board/${meetingId}`);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Release cadence');
  for (let i = 0; i < 8; i += 1) await addTopic(alice, `Filler topic ${i}`);
  await step(admin, 'Start voting');
  await step(admin, 'Discuss the top topic');
  await expect(alice.locator('#continueCard')).toBeHidden();

  // Alice is reading further down the list when time runs out
  await alice.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await shortDiscussion(admin, 'Release cadence');
  await expect(alice.locator('#continueCard')).toBeVisible({ timeout: 10_000 });
  await expect(alice.locator('#continueCard')).toBeInViewport();
  await expect(alice.locator('#continueTitle')).toHaveText('Time is up. Keep discussing "Release cadence"?');
  await expect(alice.locator('#phaseBanner')).toContainText('keep going or move on?');

  await alice.getByRole('button', { name: /Keep going/ }).tap();
  await expect(alice.getByRole('button', { name: /Keep going/ })).toHaveAttribute('aria-pressed', 'true');
  await bob.getByRole('button', { name: /Move on/ }).tap();
  await bob.getByRole('button', { name: /Not sure/ }).tap(); // changes the answer, does not add one
  await expect(admin.locator('#nextHint')).toContainText('The room says: Keep going 1 · Not sure 1 · Move on 0');
  await expect(board.locator('#continueTally')).toHaveText('Time is up. The room says: Keep going 1 · Not sure 1 · Move on 0');
  await expect(alice.locator('#continueNote')).toContainText('Keep going 1 · Not sure 1 · Move on 0');

  // The facilitator keeps going: the question closes and the clock runs again
  await admin.locator('#addMin').click();
  await expect(alice.locator('#continueCard')).toBeHidden();
  await expect(board.locator('#continueTally')).toBeHidden();
  await expect(alice.locator('.toast.info', { hasText: 'more time' })).toHaveText('The host is giving this topic more time.'); // the outcome of the question
  await expect(admin.locator('#phaseLabel')).toHaveText('Discussing: Release cadence');
  await expect(admin.locator('#phaseTime')).toHaveText(/^(1:00|0:5\d)$/);

  // When time runs out again the question is asked afresh: nobody's earlier answer is carried over
  await shortDiscussion(admin, 'Release cadence');
  await expect(alice.locator('#continueCard')).toBeVisible({ timeout: 10_000 });
  await expect(alice.locator('.choice[aria-pressed="true"]')).toHaveCount(0);
  await expect(alice.locator('#continueNote')).toHaveText('Your answer helps the host decide.');
  await expect(admin.locator('#nextHint')).toContainText('Keep going 0 · Not sure 0 · Move on 0');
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
  await expect(bobsPick.locator('.your-votes')).toHaveText('2'); // between − and + is what Bob gave, not the room's total
  await expect(bobsPick.locator('.pill.total')).toHaveText('? votes (hidden for now)');

  // Nobody sees per-topic totals, and nothing in the page holds them
  await expect(admin.locator('#nextHint')).toContainText('2 votes from 1 person');
  for (const page of [alice, bob]) await expect(page.locator('#list .vote-total')).toHaveText(['?', '?']);
  await expect(board.locator('#todo .card .votes')).toHaveText(['votes hidden', 'votes hidden']);
  await expect(admin.locator('#todo .card .votes')).toHaveText(['votes hidden', 'votes hidden']);

  // Stopping the voting timer does not give the totals away
  await admin.locator('#moreMenu summary').click();
  await admin.locator('#endPhase').click();
  await expect(admin.locator('#phaseLabel')).toHaveText('Voting has stopped');
  await expect(board.locator('#todo .card .votes')).toHaveText(['votes hidden', 'votes hidden']);
  await expect(alice.locator('#list .vote-total')).toHaveText(['?', '?']);

  // Moving on to discussion reveals them and the real winner goes first
  await step(admin, 'Reveal votes and discuss the top topic');
  await expect(board.locator('#doing .card')).toContainText('Quiet favourite');
  await expect(board.locator('#doing .card .votes')).toHaveText('2');
  await expect(alice.locator('#list .item', { hasText: 'Quiet favourite' }).locator('.vote-total')).toHaveText('2');
});

test('the hidden-totals choice can be made on the setup page', async ({ browser, request }) => {
  const { meetingId, admin } = await openMeeting(browser, request);
  const setup = await admin.context().newPage();
  await setup.goto(`/setup/${meetingId}`);
  await setup.locator('#settingsDetails summary').click(); // timers and votes are folded away by default
  await expect(setup.locator('#hideVotes')).not.toBeChecked();
  await setup.locator('#hideVotes').check();
  await setup.locator('#saveDur').click();
  await expect(setup.locator('.toast.success')).toHaveText('Saved settings');
  // Wait for the facilitator screen to have received the change before opening its dialog
  await expect.poll(() => admin.evaluate(() => state.config.hideVotes)).toBe(true);
  await admin.locator('#adjustTimers').click();
  await expect(admin.locator('#mHideVotes')).toBeChecked();
});
