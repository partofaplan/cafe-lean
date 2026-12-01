// Regression tests for what the second round of user testing found.
const { expect, devices } = require('@playwright/test');
const { test, openMeeting, addTopic, step, more, scanQr } = require('./helpers');

test('losing the connection is shown at once, and nothing can be tapped until it is back', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Coffee beans');
  await step(admin, 'Start voting');
  const up = alice.locator('#list .item .vote-arrow.up');
  await expect(up).toBeEnabled();
  // The icon sheet is copied into the page, so icons drawn later need no network
  await expect(alice.locator('.icon-sprite #icon-plus')).toHaveCount(1);

  await alice.context().setOffline(true);
  await expect(alice.locator('#offlineBar')).toBeVisible();
  await expect(alice.locator('#offlineBar')).toContainText('No connection');
  await expect(up).toBeDisabled();
  // The bar pushes the page down instead of covering the header
  const bar = await alice.locator('#offlineBar').boundingBox();
  const header = await alice.locator('.topbar').boundingBox();
  expect(header.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
  // The list was redrawn while offline and its icons still point at something
  expect(await up.locator('use').getAttribute('href')).toBe('#icon-plus');
  // An action attempted anyway is refused straight away, not queued and silently dropped
  const refused = await alice.evaluate(() => CafeLean.request(socket, 'vote', { topicId: state.topics[0].id }));
  expect(refused).toEqual({ ok: false, error: 'offline' });

  await alice.context().setOffline(false);
  await expect(alice.locator('#offlineBar')).toBeHidden({ timeout: 15_000 });
  await expect(up).toBeEnabled();
  await up.tap();
  await expect(alice.locator('#remaining')).toHaveText('2');

  // The facilitator's next-step button is held back in the same way
  await admin.context().setOffline(true);
  await expect(admin.locator('#offlineBar')).toBeVisible();
  await expect(admin.locator('#primaryAction')).toBeDisabled();
  await admin.context().setOffline(false);
  await expect(admin.locator('#primaryAction')).toBeEnabled({ timeout: 15_000 });
});

test('the number between − and + is my own votes; out of votes says how to move one', async ({ browser, request }) => {
  const { admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'First');
  await addTopic(alice, 'Second');
  await step(admin, 'Start voting');
  const first = alice.locator('#list .item', { hasText: 'First' });
  await bob.locator('#list .item', { hasText: 'First' }).locator('.vote-arrow.up').tap();
  await expect(first.locator('.pill.total')).toHaveText('1 vote in total');
  await expect(first.locator('.vote-box .your-votes')).toHaveText('0'); // Bob's vote is not Alice's
  await expect(first.locator('.vote-caption')).toHaveText('Your votes');

  await expect(alice.locator('#votesLeftText')).toHaveText('3 votes left');
  for (let i = 0; i < 3; i += 1) await first.locator('.vote-arrow.up').tap();
  await expect(first.locator('.vote-box .your-votes')).toHaveText('3');
  await expect(first.locator('.pill.total')).toHaveText('4 votes in total');
  await expect(alice.locator('#votesLeftText')).toBeHidden(); // not "0 votes left" beside greyed-out buttons
  await expect(alice.locator('#votesHint')).toHaveText('All your votes are used. Tap − on a topic to take one back and move it.');
  await first.locator('.vote-arrow.down').tap();
  await expect(alice.locator('#votesHint')).toBeHidden();
  await expect(alice.locator('#votesLeftText')).toHaveText('1 vote left');
});

test('the facilitator role moves to a phone with a private code shown on the facilitator screen', async ({ browser, request }) => {
  const { meetingId, adminToken, admin } = await openMeeting(browser, request);
  const urls = [];
  admin.on('request', (r) => urls.push(r.url()));
  await more(admin, '#handoff');
  await expect(admin.locator('#handoffOverlay')).toBeVisible();
  await expect(admin.locator('#handoffOverlay')).toContainText('Anyone who scans this code or opens this link can run the meeting');
  await expect(admin.locator('#handoffQr')).toBeHidden(); // never shown until asked for
  await admin.locator('#handoffShow').click();
  const link = await scanQr(admin.locator('#handoffQr'));
  expect(link).toBe(`${new URL(admin.url()).origin}/admin/${meetingId}#k=${adminToken}`);
  expect(urls.filter((u) => u.includes(adminToken))).toEqual([]); // drawn in the browser, sent nowhere

  const phoneContext = await browser.newContext({ ...devices['iPhone 13'] });
  await phoneContext.addInitScript(() => localStorage.setItem('onboarded_admin_v2', '1'));
  const phone = await phoneContext.newPage();
  await phone.goto(link);
  await expect(phone.locator('body')).toHaveAttribute('data-role', 'facilitator');

  // It is a secret: gone when attention moves elsewhere or the dialog closes
  await admin.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(admin.locator('#handoffQr')).toBeHidden();
  await expect(admin.locator('#handoffQr svg')).toHaveCount(0);
  await admin.locator('#handoffShow').click();
  await expect(admin.locator('#handoffQr svg')).toHaveCount(1);
  await admin.keyboard.press('Escape');
  await expect(admin.locator('#handoffOverlay')).toBeHidden();
  await expect(admin.locator('#handoffQr svg')).toHaveCount(0);
});

test('on a phone the facilitator keeps the timer and the next step in view while scrolling', async ({ browser, request }) => {
  const created = await (await request.post('/api/create')).json();
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  await context.addInitScript(([id, token]) => {
    localStorage.setItem(`adminToken:${id}`, token);
    localStorage.setItem('onboarded_admin_v2', '1');
  }, [created.meetingId, created.adminToken]);
  const phone = await context.newPage();
  await phone.goto(`/admin/${created.meetingId}`);
  await expect(phone.locator('body')).toHaveAttribute('data-role', 'facilitator');

  // The header is one row of icon buttons, each still named for screen readers
  expect((await phone.locator('.topbar').boundingBox()).height).toBeLessThan(70);
  await expect(phone.getByRole('link', { name: 'Open board' })).toBeVisible();
  await expect(phone.getByRole('button', { name: 'Show join code' })).toBeVisible();
  // Before anything starts all three steps are named
  await expect(phone.locator('#stepper .step-name:visible')).toHaveCount(3);

  await step(phone, 'Start collecting topics');
  await expect(phone.locator('#stepper .step-name:visible')).toHaveText(['Topics']);
  for (let i = 1; i <= 8; i += 1) {
    await phone.locator('#addTopicInput').fill(`Topic number ${i}`);
    await phone.locator('#addTopicForm button').tap();
    await expect(phone.locator('#todo .card')).toHaveCount(i);
  }
  await phone.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(phone.locator('#primaryAction')).toBeInViewport();
  await expect(phone.locator('#phaseTime')).toBeInViewport();
  await expect(phone.locator('#phaseLabel')).toBeInViewport();
  // ...without taking over the screen
  const deck = await phone.locator('.deck-main').boundingBox();
  expect(deck.height).toBeLessThan(phone.viewportSize().height * 0.4);
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('going back to voting returns the topic under discussion to the list', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Started too early');
  await addTopic(alice, 'Other');
  await step(admin, 'Start voting');
  await step(admin, 'Discuss the top topic');
  await expect(admin.locator('#doing .card')).toContainText('Started too early');

  await more(admin, '#startVote');
  await expect(admin.locator('#doing .card')).toHaveCount(0);
  await expect(admin.locator('#todo .card')).toHaveCount(2);
  const topic = alice.locator('#list .item', { hasText: 'Started too early' });
  await expect(topic.locator('.pill.doing')).toHaveCount(0);
  await topic.locator('.vote-arrow.up').tap();
  await expect(topic.locator('.vote-box .your-votes')).toHaveText('1');
});

test('setup warns when its links would only open on this computer', async ({ browser, request }) => {
  const { meetingId, admin } = await openMeeting(browser, request);
  const setup = await admin.context().newPage();
  await setup.goto(`/setup/${meetingId}`); // the test server is reached as 127.0.0.1
  await expect(setup.locator('#localNote')).toContainText('only opens on this computer');
});

test('a participant reaches the summary and gets back to the meeting', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Only topic');
  admin.once('dialog', (dialog) => dialog.accept());
  await more(admin, '#endMeeting');
  await alice.locator('#summaryLink').tap();
  await expect(alice).toHaveURL(new RegExp(`/summary/${meetingId}$`));
  await expect(alice.locator('#copySummary')).toBeVisible();
  await expect(alice.locator('#print')).toBeHidden(); // printing from a phone is not offered
  await expect(alice.locator('#back')).toHaveAttribute('href', `/join/${meetingId}`);
  const overflow = await alice.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
