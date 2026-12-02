// The playful layer: nicknames and faces, the mascot, reactions, the cup timer, confetti and the chime.
const { expect, devices } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { test, openMeeting, addTopic, step, more } = require('./helpers');

test('everyone gets a nickname; names show once three people have joined', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  const board = await (await browser.newContext()).newPage();
  await board.goto(`/board/${meetingId}`);
  await expect(alice.locator('#youChip')).toHaveText(/^[A-Z]{2}You are [A-Z][a-z]+ [A-Z][A-Za-z ]+\. Change your name$/);
  const aliceName = (await alice.locator('#youChip strong').textContent()).trim();
  const bobName = (await bob.locator('#youChip strong').textContent()).trim();
  // Two people: everyone sees a count, nobody sees names (in a room this small a name would give authorship away)
  await expect(alice.locator('#people')).toContainText('2 here');
  await expect(board.locator('#participants')).toHaveText('2');
  for (const page of [board, admin, alice]) await expect(page.locator('#people .face')).toHaveCount(0);

  const carol = await (await browser.newContext({ ...devices['iPhone 13'] })).newPage();
  await carol.goto(`/join/${meetingId}`);
  const carolName = (await carol.locator('#youChip strong').textContent()).trim();
  for (const page of [board, admin]) {
    await expect(page.locator('#people .chip-name')).toHaveCount(3);
    const names = await page.locator('#people .chip-name').allTextContents();
    expect(names.sort()).toEqual([aliceName, bobName, carolName].sort());
  }
  // Alice sees the other two next to her own name, not a second copy of herself
  await expect(alice.locator('#people .face')).toHaveCount(2);
  const others = await alice.locator('#people .face').evaluateAll((faces) => faces.map((f) => f.title));
  expect(others.sort()).toEqual([bobName, carolName].sort());
  // Someone leaving does not change the list (it is who has joined, not who is connected right now)
  await carol.context().close();
  await expect(board.locator('#participants')).toHaveText('2');
  await expect(board.locator('#people .chip-name')).toHaveCount(3);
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
  // (the level glides, so wait for it to settle rather than measuring mid-way)
  const cup = await alice.locator('.statusbar .cup').boundingBox();
  await expect.poll(async () => (await alice.locator('.statusbar .cup-fill').boundingBox()).height).toBeLessThan(cup.height * 0.62);
  // Ending with the topic cut short: a contented face, not a party (that is for a meeting that got through everything)
  await admin.locator('#endNow').click();
  await admin.locator('#confirmOk').click();
  await expect(mood).toHaveAttribute('data-mood', 'happy');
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
  await step(admin, 'Start voting');
  await step(admin, 'Discuss the top topic');
  await step(admin, 'Finish topic'); // every topic covered: this one earns the confetti
  await expect(alice.locator('.confetti')).toHaveCount(0);
  await admin.locator('#endNow').click();
  await admin.locator('#confirmOk').click();
  await expect(alice.locator('#phaseBanner')).toContainText('The meeting has ended');
  expect(await alice.locator('.confetti-layer .confetti').count()).toBeGreaterThan(20);
  await expect(alice.locator('.statusbar ~ main svg.mascot, .coach svg.mascot').first()).toHaveAttribute('data-mood', 'party');
  expect(await calm.locator('.confetti').count()).toBe(0);
  await expect(calm.locator('#phaseBanner')).toContainText('The meeting has ended');
  // Opening a meeting that already ended is not news
  const late = await (await browser.newContext({ ...devices['iPhone 13'] })).newPage();
  await late.goto(`/join/${meetingId}`);
  await expect(late.locator('#phaseBanner')).toContainText('The meeting has ended');
  expect(await late.locator('.confetti').count()).toBe(0);
  // The summary shows what stood out
  await alice.locator('#summaryLink').tap();
  await expect(alice.locator('#highlights .highlight', { hasText: 'Covered' })).toContainText('1 of 1 topicEvery single one');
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
  await expect(board.locator('.toast.info')).toContainText('it dings when time is up');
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
  const { meetingId, admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 3 });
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
  await expect(bob.locator('#people .face[title="Dana <3"]')).toHaveCount(1);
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
  await expect(board.locator('#currentTopic')).toHaveText('Thanks, everyone. 0 topics discussed, 1 partly.'); // ended mid-topic
  await expect(board.locator('#heroSummary')).toHaveAttribute('href', `/summary/${meetingId}`);
  await expect(admin.locator('#endNow')).toBeHidden();
  // The cup is drained once it is over
  await expect.poll(async () => (await board.locator('.board-timer .cup-fill').boundingBox()).height).toBeLessThan(2);
});

test('the meeting still works when the playful script fails to load', async ({ browser, request }) => {
  const created = await (await request.post('/api/create')).json();
  const problems = [];
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  await context.route('**/js/fun.js', (route) => route.abort());
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`/join/${created.meetingId}`);
  await expect(page.locator('#phaseBanner')).toHaveText('You are in. Waiting for the host to start.');
  const adminContext = await browser.newContext();
  await adminContext.route('**/js/fun.js', (route) => route.abort());
  await adminContext.addInitScript(([id, token]) => { localStorage.setItem(`adminToken:${id}`, token); localStorage.setItem('onboarded_admin_v2', '1'); }, [created.meetingId, created.adminToken]);
  const admin = await adminContext.newPage();
  admin.on('pageerror', (e) => problems.push(e.message));
  await admin.goto(`/admin/${created.meetingId}`);
  await expect(admin.locator('body')).toHaveAttribute('data-role', 'facilitator');
  const board = await adminContext.newPage();
  board.on('pageerror', (e) => problems.push(e.message));
  await board.goto(`/board/${created.meetingId}`);
  await step(admin, 'Start collecting topics');
  await addTopic(page, 'Plain but working');
  await step(admin, 'Start voting');
  await page.locator('.vote-arrow.up').tap();
  await expect(page.locator('#remaining')).toHaveText('2');
  await step(admin, 'Discuss the top topic');
  await expect(board.locator('#currentTopic')).toHaveText('Plain but working');
  await admin.locator('#endNow').click();
  await admin.locator('#confirmOk').click();
  await expect(page.locator('#phaseBanner')).toContainText('The meeting has ended');
  expect(problems).toEqual([]);
});

test('the host can switch reactions off; with less motion a reaction still shows, without flying', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  const calm = await (await browser.newContext({ ...devices['iPhone 13'], reducedMotion: 'reduce' })).newPage();
  await calm.goto(`/join/${meetingId}`);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Talk of the town');
  await step(admin, 'Start voting');
  await step(admin, 'Discuss the top topic');
  await expect(alice.locator('.toast.info')).toContainText('nobody sees who sent it'); // explained the first time
  await calm.getByRole('button', { name: 'Thumbs up' }).tap();
  await expect(calm.locator('.fly.still')).toHaveText('👍');
  expect(await calm.locator('.fly.still').evaluate((node) => getComputedStyle(node).animationName)).toBe('none');
  await expect(alice.locator('.fly-layer .fly').first()).toHaveText('👍');
  // A tap is acknowledged by the bar pausing for a moment, not silently dropped
  await alice.getByRole('button', { name: 'Applause' }).tap();
  await expect(alice.getByRole('button', { name: 'Applause' })).toBeDisabled();
  await expect(alice.getByRole('button', { name: 'Applause' })).toBeEnabled();

  await more(admin, '#reactionsToggle');
  await expect(admin.locator('.toast.info').last()).toHaveText('Reactions are off for everyone.');
  await expect(alice.locator('#reactBar')).toBeHidden();
  await expect(calm.locator('#reactBar')).toBeHidden();
  await admin.locator('#moreMenu summary').click();
  await expect(admin.getByRole('switch', { name: 'Reactions' })).toHaveAttribute('aria-checked', 'false');
  await expect(admin.locator('#reactionsToggle')).toContainText('Off');
  await admin.locator('#reactionsToggle').click();
  await expect(alice.locator('#reactBar')).toBeVisible();
});

test('adding a topic shows it, and a later arrival never moves the page under someone typing', async ({ browser, request }) => {
  const { admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  await step(admin, 'Start collecting topics');
  for (let i = 1; i <= 7; i += 1) await addTopic(bob, `Earlier topic ${i}`);
  await addTopic(alice, 'My new topic');
  await expect(alice.locator('#list .item', { hasText: 'My new topic' })).toBeInViewport();
  // Alice goes back up to type another one; Bob adds a topic meanwhile
  await alice.evaluate(() => window.scrollTo(0, 0));
  await alice.locator('#topicInput').fill('Half typed');
  await alice.waitForTimeout(1700);
  // (focusing the field may itself nudge the page; what matters is that it stays where she left it)
  const before = await alice.evaluate(() => window.scrollY);
  await addTopic(bob, 'Arrives while Alice types');
  await expect(alice.locator('#list .item')).toHaveCount(9);
  await alice.waitForTimeout(600);
  expect(Math.abs((await alice.evaluate(() => window.scrollY)) - before)).toBeLessThanOrEqual(2);
  await expect(alice.locator('#topicInput')).toBeInViewport();
  await expect(alice.locator('#topicInput')).toHaveValue('Half typed');
});

test('the host votes from the host screen, with the same beans and the same limit', async ({ browser, request }) => {
  const { meetingId, adminToken, admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'First');
  await addTopic(alice, 'Second');
  // Nothing to vote with until voting starts
  await expect(admin.locator('#todo .vote-box')).toHaveCount(0);
  await expect(admin.locator('#myVotes')).toBeHidden();

  await step(admin, 'Start voting');
  await expect(admin.locator('#myVotesText')).toHaveText('You have 3 votes left');
  await expect(admin.locator('#myTokens .token:not(.used)')).toHaveCount(3);
  const first = admin.locator('#todo .card', { hasText: 'First' });
  const second = admin.locator('#todo .card', { hasText: 'Second' });
  await first.getByRole('button', { name: 'Add a vote to: First' }).click();
  await first.getByRole('button', { name: 'Add a vote to: First' }).click();
  await second.getByRole('button', { name: 'Add a vote to: Second' }).click();
  await expect(first.locator('.your-votes')).toHaveText('2');
  await expect(second.locator('.your-votes')).toHaveText('1');
  await expect(admin.locator('#myVotesText')).toHaveText('You have used your votes');
  await expect(first.getByRole('button', { name: 'Add a vote to: First' })).toBeDisabled();
  // Everyone sees the totals move, and the host counts as someone who has voted, not as a participant
  await expect(alice.locator('#list .item', { hasText: 'First' }).locator('.pill.total')).toHaveText('2 votes in total');
  await expect(admin.locator('#voters')).toHaveText('1');
  await expect(admin.locator('#participants')).toHaveText('1');
  await expect(admin.locator('#nextHint')).toContainText('3 votes from 1 person');
  // A vote can be moved
  await first.getByRole('button', { name: 'Take back a vote from: First' }).click();
  await expect(admin.locator('#myVotesText')).toHaveText('You have 1 vote left');
  await second.getByRole('button', { name: 'Add a vote to: Second' }).click();
  await expect(second.locator('.your-votes')).toHaveText('2');
  // The ballot survives a reload of the host screen
  await admin.reload();
  await expect(admin.locator('#todo .card', { hasText: 'Second' }).locator('.your-votes')).toHaveText('2');
  await expect(admin.locator('#myVotesText')).toHaveText('You have used your votes');
  // ...and follows the host to another device: the phone shows the same votes, not a fresh set
  const phoneContext = await browser.newContext({ ...devices['iPhone 13'] });
  await phoneContext.addInitScript(([id, token]) => localStorage.setItem(`adminToken:${id}`, token), [meetingId, adminToken]);
  const phone = await phoneContext.newPage();
  await phone.goto(`/admin/${meetingId}`);
  await expect(phone.locator('#todo .card', { hasText: 'Second' }).locator('.your-votes')).toHaveText('2');
  await expect(phone.locator('#myVotesText')).toHaveText('You have used your votes');
  await phone.getByRole('button', { name: 'Take back a vote from: Second' }).tap();
  await expect(admin.locator('#todo .card', { hasText: 'Second' }).locator('.your-votes')).toHaveText('1');
  await expect(admin.locator('#myVotesText')).toHaveText('You have 1 vote left');
  await phone.getByRole('button', { name: 'Add a vote to: Second' }).tap();
  await expect(admin.locator('#myVotesText')).toHaveText('You have used your votes');
  // The waiting list kept its order through all of that, so nothing moved under the pointer
  await expect(admin.locator('#todo .card .title')).toHaveText(['First', 'Second']);
  // A change to the limit in Settings reaches the host's own ballot straight away
  await admin.locator('#adjustTimers').click();
  await admin.locator('#mVoteLimit').fill('5');
  await admin.locator('#mSave').click();
  await expect(admin.locator('#myVotesText')).toHaveText('You have 2 votes left');
  await expect(admin.locator('#myTokens .token')).toHaveCount(5);
  // Spending the last vote from the keyboard leaves focus on the control, not nowhere
  const lastPlus = admin.locator('#todo .card', { hasText: 'First' }).getByRole('button', { name: 'Add a vote to: First' });
  await lastPlus.focus();
  await admin.keyboard.press('Enter');
  await admin.keyboard.press('Enter');
  await expect(admin.locator('#myVotesText')).toHaveText('You have used your votes');
  await expect(admin.locator('#todo .card', { hasText: 'First' }).getByRole('button', { name: 'Take back a vote from: First' })).toBeFocused();

  // Once the discussion starts the controls are gone and the votes have counted
  await step(admin, 'Discuss the top topic');
  await expect(admin.locator('.vote-box')).toHaveCount(0);
  await expect(admin.locator('#myVotes')).toBeHidden();
  await expect(admin.locator('#doing .card')).toContainText('First'); // three of the host's five votes
});

test('a view-only device on the host page gets no ballot', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Only');
  await step(admin, 'Start voting');
  await expect(admin.locator('#todo .vote-box')).toHaveCount(1);
  const viewer = await (await browser.newContext()).newPage();
  await viewer.goto(`/admin/${meetingId}`);
  await expect(viewer.locator('#viewOnly')).toBeVisible();
  await expect(viewer.locator('#todo .card')).toHaveCount(1);
  await expect(viewer.locator('.vote-box')).toHaveCount(0);
  await expect(viewer.locator('#myVotes')).toBeHidden();
});
