// The playful layer: nicknames and faces, the mascot, reactions, the cup timer, confetti and the chime.
const { expect, devices } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { test, openMeeting, addTopic, step, more } = require('./helpers');

test('everyone gets a nickname and a face; the room is shown on every screen', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  const board = await (await browser.newContext()).newPage();
  await board.goto(`/board/${meetingId}`);
  await expect(alice.locator('#youChip')).toHaveText(/^[A-Z]{2}You are [A-Z][a-z]+ [A-Z][A-Za-z ]+\. Change your name$/);
  const aliceName = (await alice.locator('#youChip strong').textContent()).trim();
  const bobName = (await bob.locator('#youChip strong').textContent()).trim();
  await expect(alice.locator('#people')).toContainText('2 here');
  // Faces carry the names as tooltips, on the board and for the facilitator
  for (const page of [board, admin]) {
    await expect(page.locator('#people .chip-name')).toHaveCount(2);
    const names = await page.locator('#people .chip-name').allTextContents();
    expect(names.sort()).toEqual([aliceName, bobName].sort());
  }
  // Alice sees Bob's face next to her own name, not a second copy of herself
  await expect(alice.locator('#people .face')).toHaveCount(1);
  expect(await alice.locator('#people .face').getAttribute('title')).toBe(bobName);
  // The same browser keeps its name after a reload
  await alice.reload();
  await expect(alice.locator('#youChip strong')).toHaveText(aliceName);
  // Topics stay anonymous: nothing on anyone's screen links a name to a topic
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'A secret wish');
  await expect(bob.locator('#list .item')).toHaveCount(1);
  expect(await bob.locator('#list .item').textContent()).not.toContain(aliceName);
  expect(await board.locator('#todo .card').textContent()).not.toContain(aliceName);
});

test('the mascot follows the meeting and the cup empties with the timer', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  const mood = alice.locator('.coach svg.mascot');
  await expect(mood).toHaveAttribute('data-mood', 'wait');
  await step(admin, 'Start collecting topics');
  await expect(mood).toHaveAttribute('data-mood', 'happy');
  await addTopic(alice, 'Only topic');
  await step(admin, 'Start voting');
  await expect(mood).toHaveAttribute('data-mood', 'think');
  await step(admin, 'Discuss the top topic');
  await expect(mood).toHaveAttribute('data-mood', 'talk');
  // The cup starts full and its level follows the time left
  const left = () => alice.evaluate(() => parseFloat(getComputedStyle(document.body).getPropertyValue('--timer-left')));
  expect(await left()).toBeGreaterThan(95);
  await alice.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 150_000; }); // half of five minutes later
  await expect.poll(left).toBeLessThan(55);
  expect(await left()).toBeGreaterThan(40);
  const cup = await alice.locator('.statusbar .cup').boundingBox();
  const fill = await alice.locator('.statusbar .cup-fill').boundingBox();
  expect(fill.height).toBeLessThan(cup.height * 0.62);
  await more(admin, '#endMeeting');
  await admin.locator('#confirmOk').click();
  await expect(mood).toHaveAttribute('data-mood', 'party');
});

test('reactions float across every screen while a topic is discussed', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  const board = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
  await board.goto(`/board/${meetingId}`);
  await expect(alice.locator('#reactBar')).toBeHidden(); // nothing to react to yet
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Worth a cheer');
  await step(admin, 'Start voting');
  await expect(alice.locator('#reactBar')).toBeHidden();
  await step(admin, 'Discuss the top topic');
  await expect(alice.locator('#reactBar')).toBeVisible();
  await expect(alice.locator('#reactBar .react')).toHaveCount(6);

  await alice.getByRole('button', { name: 'Applause' }).tap();
  for (const page of [board, bob, admin, alice]) await expect(page.locator('.fly-layer .fly').first()).toHaveText('👏');
  // They clean up after themselves
  await expect(board.locator('.fly-layer .fly')).toHaveCount(0, { timeout: 8000 });
  // The bar leaves the bottom of the list reachable and does not widen the page
  const overflow = await alice.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const results = await new AxeBuilder({ page: alice }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes[0].target.join(' ')}`)).toEqual([]);
});

test('the end of a meeting is celebrated once, and people who want less motion are left in peace', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  const calm = await (await browser.newContext({ ...devices['iPhone 13'], reducedMotion: 'reduce' })).newPage();
  await calm.goto(`/join/${meetingId}`);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Almost done');
  await expect(alice.locator('.confetti')).toHaveCount(0);
  await more(admin, '#endMeeting');
  await admin.locator('#confirmOk').click();
  await expect(alice.locator('#phaseBanner')).toContainText('The meeting has ended');
  expect(await alice.locator('.confetti-layer .confetti').count()).toBeGreaterThan(20);
  expect(await calm.locator('.confetti').count()).toBe(0);
  await expect(calm.locator('#phaseBanner')).toContainText('The meeting has ended');
  // Opening a meeting that already ended is not news
  const late = await (await browser.newContext({ ...devices['iPhone 13'] })).newPage();
  await late.goto(`/join/${meetingId}`);
  await expect(late.locator('#phaseBanner')).toContainText('The meeting has ended');
  expect(await late.locator('.confetti').count()).toBe(0);
  // The summary shows what stood out
  await alice.locator('#summaryLink').tap();
  await expect(alice.locator('#highlights .highlight-label')).toHaveText(['Covered']);
  await expect(alice.locator('#highlights .highlight-value')).toHaveText(['0 of 1 topic']);
  expect(await alice.locator('.confetti').count()).toBe(0); // one celebration is enough
});

test('the board reveals the winner, and the chime can be switched on', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  const board = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
  await board.goto(`/board/${meetingId}`);
  const bell = board.locator('#soundToggle');
  await expect(bell).toHaveAttribute('aria-pressed', 'false');
  await bell.click();
  await expect(bell).toHaveAttribute('aria-pressed', 'true');
  await expect(bell).toHaveText('Chime on');
  await expect(board.locator('.toast.info')).toContainText('you will hear a ding when time is up');
  expect(await board.evaluate(() => localStorage.getItem('cafeLeanSound'))).toBe('on');

  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'The people have spoken');
  await step(admin, 'Start voting');
  await expect(board.locator('.confetti')).toHaveCount(0);
  await step(admin, 'Discuss the top topic');
  await expect(board.locator('#currentTopic')).toHaveText('The people have spoken');
  expect(await board.locator('.confetti').count()).toBeGreaterThan(20);
  // The chime rings when the timer runs out (counted here, not listened to)
  await board.evaluate(() => { window.__chimes = 0; const real = Fun.chime; Fun.chime = () => { window.__chimes += 1; return real(); }; });
  await admin.evaluate(() => new Promise((resolve) => socket.emit('start_phase', { phase: 'discuss', topicId: state.currentTopicId, minutes: 0.04 }, resolve)));
  await expect(board.locator('body')).toHaveAttribute('data-timer', 'expired', { timeout: 10_000 });
  expect(await board.evaluate(() => window.__chimes)).toBe(1);
});

test('people can swap the nickname for their own name, and go back', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  const board = await (await browser.newContext()).newPage();
  await board.goto(`/board/${meetingId}`);
  const nickname = (await alice.locator('#youChip strong').textContent()).trim();
  await alice.locator('#youChip').tap();
  await expect(alice.locator('#nameInput')).toBeFocused();
  await alice.locator('#nameInput').fill('Dana <3');
  await alice.locator('#nameForm button[type="submit"]').tap();
  await expect(alice.locator('#nameOverlay')).toBeHidden();
  await expect(alice.locator('.toast.success').last()).toHaveText('Nice to meet you, Dana <3!');
  await expect(alice.locator('#youChip strong')).toHaveText('Dana <3');
  for (const page of [board, admin]) await expect(page.locator('#people .chip-name', { hasText: 'Dana <3' })).toHaveCount(1);
  expect(await bob.locator('#people .face').getAttribute('title')).toBe('Dana <3');
  // Topics are still not signed
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Mine, but nobody knows');
  expect(await board.locator('#todo .card').textContent()).not.toContain('Dana');
  // Back to a nickname
  await alice.locator('#youChip').tap();
  await expect(alice.locator('#nameInput')).toHaveValue('Dana <3');
  await alice.locator('#nameReset').tap();
  await expect(alice.locator('#youChip strong')).toHaveText(nickname);
  await expect(board.locator('#people .chip-name', { hasText: nickname })).toHaveCount(1);
});

test('the host can end from the main controls, and the board says goodbye properly', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  const board = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
  await board.goto(`/board/${meetingId}`);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Covered');
  await step(admin, 'Start voting');
  await step(admin, 'Discuss the top topic');
  await expect(board.locator('#heroLabel')).toHaveText('Now discussing');
  await expect(board.locator('#doing .card .votes')).toHaveText('0'); // a bean and a number, as on the phones
  await admin.locator('#endNow').click();
  await expect(admin.locator('#confirmText')).toContainText('End the meeting');
  await admin.locator('#confirmOk').click();
  await expect(board.locator('#heroLabel')).toHaveText("That's a wrap!");
  await expect(board.locator('#currentTopic')).toHaveText('Thanks, everyone. 1 topic discussed.');
  await expect(board.locator('#heroSummary')).toHaveAttribute('href', `/summary/${meetingId}`);
  await expect(admin.locator('#endNow')).toBeHidden();
  // The cup is drained once it is over
  await expect.poll(async () => (await board.locator('.board-timer .cup-fill').boundingBox()).height).toBeLessThan(2);
});
