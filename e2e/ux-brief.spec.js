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
