// Regression tests for the findings in UX.md, by item id.
const { expect, devices } = require('@playwright/test');
const { test, openMeeting, addTopic, step, more } = require('./helpers');

test('P0-2: a double-click on "Start voting" leaves the meeting in voting', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'A topic');
  await expect(admin.locator('#primaryAction')).toHaveText('Start voting');
  await expect(admin.locator('#primaryAction')).toBeEnabled();
  // A human double-click: two clicks about 200 ms apart, by which time the first has landed
  const box = await admin.locator('#primaryAction').boundingBox();
  await admin.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await admin.waitForTimeout(200);
  await admin.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(admin.locator('#phaseLabel')).toHaveText('Voting');
  await admin.waitForTimeout(1500);
  await expect(admin.locator('#phaseLabel')).toHaveText('Voting');
  await expect(admin.locator('#doing .card')).toHaveCount(0);
});

test('P0-2: starting the discussion with no votes asks first', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'A topic');
  await step(admin, 'Start voting');
  await expect(admin.locator('#primaryAction')).toBeEnabled();
  await admin.locator('#primaryAction').click();
  await expect(admin.locator('#confirmText')).toHaveText('No one has voted yet. Start discussing anyway?');
  await admin.locator('#confirmCancel').click();
  await expect(admin.locator('#phaseLabel')).toHaveText('Voting');
  // With a vote in, it goes straight on
  await alice.locator('.vote-arrow.up').tap();
  await expect(admin.locator('#voters')).toHaveText('1');
  await admin.locator('#primaryAction').click();
  await expect(admin.locator('#phaseLabel')).toHaveText('Discussing: A topic');
  await expect(admin.locator('#confirmText')).toHaveCount(0);
});

test('P0-3: one stray N changes nothing, and any step can be undone for a few seconds', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Alpha');
  await addTopic(alice, 'Beta');
  await expect(admin.locator('#primaryAction')).toBeEnabled();
  await admin.locator('body').press('n');
  await admin.waitForTimeout(1600); // too slow for a double press
  await admin.locator('body').press('n');
  await admin.waitForTimeout(400);
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');

  // A step taken by mistake (here, starting the vote) can be taken back
  await step(admin, 'Start voting');
  await expect(admin.locator('#undoStep')).toHaveText('Undo: Start voting');
  await admin.locator('#undoStep').click();
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
  await expect(alice.locator('#phaseBanner')).toHaveText('Add the topics you want to talk about.');
  await expect(admin.locator('.toast.success').last()).toHaveText('Undone: Start voting');
  await expect(admin.locator('#undoStep')).toBeHidden();

  // So can a card moved by hand, and the end of the meeting
  await admin.locator('#todo .card', { hasText: 'Alpha' }).dragTo(admin.locator('#doing'));
  await expect(admin.locator('#doing .card')).toContainText('Alpha');
  await expect(admin.locator('#undoStep')).toHaveText('Undo: Discuss "Alpha"');
  await admin.locator('#undoStep').click();
  await expect(admin.locator('#doing .card')).toHaveCount(0);
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
  await admin.locator('#endNow').click();
  await admin.locator('#confirmOk').click();
  await expect(alice.locator('#phaseBanner')).toContainText('The meeting has ended');
  await admin.locator('#undoStep').click();
  await expect(alice.locator('#phaseBanner')).toHaveText('Add the topics you want to talk about.');
  // The Undo goes away by itself
  await step(admin, 'Start voting');
  await expect(admin.locator('#undoStep')).toBeVisible();
  await expect(admin.locator('#undoStep')).toBeHidden({ timeout: 12_000 });
});
