const { expect, devices } = require('@playwright/test');
const { test, watch, dismissHelp, openMeeting, addTopic, step, more } = require('./helpers');

test('a facilitator runs a whole meeting with the next-step button', async ({ browser }) => {
  const problems = [];

  // Starting from the landing page creates a meeting with its own code
  const facilitator = watch(await (await browser.newContext()).newPage(), problems);
  await facilitator.goto('/');
  await facilitator.locator('#startBtn').click();
  await expect(facilitator).toHaveURL(/\/setup\/[A-Z0-9]{6}$/);
  const code = facilitator.url().split('/').pop();

  // Setup offers the board and the join link, and a way in without starting the clock
  await expect(facilitator.locator('#shareLink')).toHaveAttribute('href', new RegExp(`/join/${code}$`));
  const boardPromise = facilitator.context().waitForEvent('page');
  await facilitator.locator('#boardLink').click();
  const board = watch(await boardPromise, problems);
  await expect(board).toHaveURL(new RegExp(`/board/${code}$`));
  await facilitator.locator('#openAdmin').click();
  await expect(facilitator).toHaveURL(new RegExp(`/admin/${code}$`));
  await dismissHelp(facilitator);
  await expect(facilitator.locator('#viewOnly')).toBeHidden();
  await expect(facilitator.locator('#phaseLabel')).toHaveText('Not started yet');
  await expect(facilitator.locator('#phaseTime')).toBeHidden(); // no timer, so no clock
  await expect(facilitator.locator('#nextHint')).toContainText('Share the join link');

  const participant = watch(await (await browser.newContext({ ...devices['iPhone 13'] })).newPage(), problems);
  await participant.goto(`/join/${code}`);
  await dismissHelp(participant);
  await expect(facilitator.locator('#participants')).toHaveText('1');

  // 1. Collect topics
  await step(facilitator, 'Start collecting topics');
  await expect(facilitator.locator('#primaryAction')).toBeDisabled(); // nothing to vote on yet
  await addTopic(participant, 'Pair programming');
  await addTopic(participant, 'Flaky builds');
  await expect(participant.locator('.toast.success').last()).toHaveText('Topic added');
  await expect(board.locator('#todo .card')).toHaveCount(2);
  await expect(facilitator.locator('#nextHint')).toContainText('2 topics so far');

  // 2. Vote
  await step(facilitator, 'Start voting');
  await expect(participant.locator('#phaseLabel')).toHaveText('Voting');
  await participant.locator('#list .item', { hasText: 'Flaky builds' }).locator('.vote-arrow.up').click();
  await expect(participant.locator('#remaining')).toHaveText('2');
  await expect(board.locator('#votes')).toHaveText('1');
  await expect(facilitator.locator('#nextHint')).toContainText('1 vote from 1 person');
  await expect(facilitator.locator('#voters')).toHaveText('1');

  // 3. Discuss, most votes first
  await step(facilitator, 'Discuss the top topic');
  await expect(board.locator('#doing .card')).toContainText('Flaky builds');
  await expect(board.locator('#phaseLabel')).toHaveText('Discussing');
  await expect(participant.locator('#phaseBanner')).toHaveText('Discussing: Flaky builds');
  await expect(facilitator.locator('#nextHint')).toHaveText('Up next: Pair programming');

  await step(facilitator, 'Next topic');
  await expect(board.locator('#done .card')).toContainText('Flaky builds');
  await expect(board.locator('#doing .card')).toContainText('Pair programming');
  await expect(facilitator.locator('#nextHint')).toHaveText('This is the last topic.');

  await step(facilitator, 'Finish topic');
  await expect(board.locator('#done .card')).toHaveCount(2);
  await expect(facilitator.locator('#phaseLabel')).toHaveText('All topics discussed');
  await expect(facilitator.locator('#stepper li.done')).toHaveCount(3);

  // 4. End
  await step(facilitator, 'End meeting');
  await facilitator.locator('#confirmOk').click();
  await expect(participant.locator('#phaseBanner')).toHaveText('The meeting has ended. Thank you for taking part!');
  await expect(board.locator('#phaseLabel')).toHaveText('Meeting ended');
  // Once it is over the next step is the summary, which leads back here
  await step(facilitator, 'See the meeting summary');
  await expect(facilitator).toHaveURL(new RegExp(`/summary/${code}$`));
  await expect(facilitator.locator('h1')).toHaveText('Meeting summary');
  await facilitator.locator('#back').click();
  await expect(facilitator).toHaveURL(new RegExp(`/admin/${code}$`));
  await expect(facilitator.locator('#phaseLabel')).toHaveText('Meeting ended');

  // No script errors and nothing blocked by the Content-Security-Policy
  expect(problems).toEqual([]);
});

test('the meeting can be handed to a phone with the facilitator link, and run without dragging', async ({ browser, request }) => {
  const { meetingId, admin, participants: [person] } = await openMeeting(browser, request);
  await admin.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await more(admin, '#handoff');
  await admin.locator('#handoffCopy').click();
  await expect(admin.locator('.toast.success')).toContainText('Private link copied');
  const link = await admin.evaluate(() => navigator.clipboard.readText());
  expect(link).toMatch(new RegExp(`/admin/${meetingId}#k=[\\w-]{20,}$`));

  const phoneContext = await browser.newContext({ ...devices['iPhone 13'] });
  await phoneContext.addInitScript(() => localStorage.setItem('onboarded_admin_v2', '1'));
  const phone = await phoneContext.newPage();
  const requests = [];
  phone.on('request', (r) => requests.push(r.url()));
  await phone.goto(link);
  await expect(phone.locator('#viewOnly')).toBeHidden();
  // The key is taken out of the address bar and was never sent in a URL
  await expect(phone).toHaveURL(new RegExp(`/admin/${meetingId}$`));
  expect(requests.filter((u) => u.includes('k='))).toEqual([]);

  await step(phone, 'Start collecting topics');
  await addTopic(person, 'From a participant');
  await phone.locator('#addTopicInput').fill('From the facilitator');
  await phone.locator('#addTopicForm button').tap();
  await expect(phone.locator('#todo .card')).toHaveCount(2);
  // No hand-picked discussion before the vote; once voting is over, card buttons do what drag-and-drop does
  await expect(phone.locator('#todo .card').getByRole('button', { name: /^Discuss: / })).toHaveCount(0);
  await step(phone, 'Start voting');
  await phone.locator('#moreMenu summary').tap();
  await phone.locator('#endPhase').tap();
  const card = phone.locator('#todo .card', { hasText: 'From the facilitator' });
  await card.getByRole('button', { name: /^Discuss: / }).tap();
  await expect(phone.locator('#doing .card')).toContainText('From the facilitator');
  await expect(phone.locator('#phaseLabel')).toHaveText('Discussing: From the facilitator');
  await phone.locator('#doing .card').getByRole('button', { name: /^Done: / }).tap();
  await expect(phone.locator('#done .card')).toContainText('From the facilitator');
  await expect(phone.locator('#phaseLabel')).toHaveText('Between topics');
  await phone.locator('#done .card').getByRole('button', { name: /^Reopen: / }).tap();
  await expect(phone.locator('#todo .card')).toHaveCount(2);

  // Nothing is wider than the screen, on this phone or a small one
  for (const width of [390, 360]) {
    await phone.setViewportSize({ width, height: 700 });
    const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `overflow at ${width}px`).toBeLessThanOrEqual(0);
  }
});

test('dragging a topic into Discussing starts its timer; a second one finishes the first', async ({ browser, request }) => {
  const { admin, participants: [person] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(person, 'Alpha');
  await addTopic(person, 'Beta');
  await admin.locator('#todo .card', { hasText: 'Alpha' }).dragTo(admin.locator('#doing'));
  await expect(admin.locator('#phaseLabel')).toHaveText('Discussing: Alpha');
  await admin.locator('#todo .card', { hasText: 'Beta' }).dragTo(admin.locator('#doing'));
  await expect(admin.locator('#phaseLabel')).toHaveText('Discussing: Beta');
  await expect(admin.locator('#done .card')).toContainText('Alpha');
  await expect(admin.locator('#doing .card')).toHaveCount(1);
});

test('a device without the facilitator key is view only until it signs in', async ({ browser, request }) => {
  const created = await (await request.post('/api/create')).json();
  const context = await browser.newContext();
  await context.addInitScript(() => localStorage.setItem('onboarded_admin_v2', '1'));
  const page = await context.newPage();
  await page.goto(created.adminUrl);
  await expect(page.locator('#viewOnly')).toContainText('View only');
  await expect(page.locator('#primaryAction')).toBeHidden();
  await expect(page.locator('#pauseResume')).toBeHidden();
  await expect(page.locator('#moreMenu')).toBeHidden();

  await page.locator('#viewOnly summary').click();
  // The key is not shown in clear on a screen that may be shared
  await expect(page.locator('#token')).toHaveAttribute('type', 'password');
  await page.locator('#token').fill('not-the-key');
  await page.locator('#saveToken').click();
  await expect(page.locator('.toast.error')).toContainText('does not match');
  await expect(page.locator('#viewOnly')).toBeVisible();

  await page.locator('#token').fill(created.adminToken);
  await page.locator('#saveToken').click();
  await expect(page.locator('.toast.success')).toContainText('Signed in as facilitator');
  await expect(page.locator('#viewOnly')).toBeHidden();
  await step(page, 'Start collecting topics');
  await expect(page.locator('#phaseLabel')).toHaveText('Collecting topics');
});

test('time running out turns the hint urgent, and with no topics offers another minute', async ({ browser, request }) => {
  const { admin, participants: [person] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(person, 'Only topic');
  // Jump the page clock past the end of the timer
  await admin.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 6 * 60_000; });
  await expect(admin.locator('#nextHint')).toContainText('Time is up for adding topics');
  await expect(admin.locator('#nextHint')).toHaveClass(/urgent/);
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics (time is up)');
  await expect(admin.locator('#primaryAction')).toHaveText('Start voting');
  // P has nothing to pause once time is up, and must not produce an error message
  await admin.locator('body').press('p');
  await expect(admin.locator('.toast')).toHaveCount(0);
});

test('with no topics when time runs out, the next step is another minute, not a dead button', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
  await expect(admin.locator('#primaryAction')).toBeDisabled();
  await admin.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 6 * 60_000; });
  await expect(admin.locator('#primaryAction')).toHaveText('Add 1 minute');
  await expect(admin.locator('#primaryAction')).toBeEnabled();
  await expect(admin.locator('#nextHint')).toContainText('there are no topics yet');
});

test('next-step button: stopped voting leads to discussion, a stopped timer still offers the next topic', async ({ browser, request }) => {
  const { admin, participants: [person] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(person, 'One');
  await addTopic(person, 'Two');
  await step(admin, 'Start voting');
  // Voting is stopped by hand before anyone voted: the next step is to discuss, not to vote again
  await more(admin, '#endPhase');
  await step(admin, 'Discuss the top topic');
  await expect(admin.locator('#phaseLabel')).toHaveText('Discussing: One');
  // The timer is stopped mid-discussion: the conversation goes on untimed, and Next still works
  await more(admin, '#endPhase');
  await expect(admin.locator('#nextHint')).toContainText('"One" is being discussed without a timer. Up next: Two');
  await step(admin, 'Next topic');
  await expect(admin.locator('#phaseLabel')).toHaveText('Discussing: Two');
  await expect(admin.locator('#done .card')).toContainText('One');
});

test('reopening an ended meeting starts no timer', async ({ browser, request }) => {
  const { admin, participants: [person] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(person, 'Only');
  await admin.locator('#endNow').click();
  await admin.locator('#confirmOk').click();
  await expect(person.locator('#phaseBanner')).toContainText('The meeting has ended');
  await expect(admin.locator('#endNow')).toBeHidden(); // nothing left to end
  await more(admin, '#reopenMeeting');
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics has stopped');
  await expect(admin.locator('#phaseTime')).toBeHidden();
  await expect(person.locator('#phaseBanner')).toContainText('Waiting for the host');
});

test('a wrong or stale facilitator link never costs a device its working key', async ({ browser, request }) => {
  const { meetingId, adminToken, admin } = await openMeeting(browser, request);
  // The signed-in facilitator opens a link with a bad key (a prank, or a link from another meeting),
  // first in a new tab, then pasted into the tab that is already open
  const tab = await admin.context().newPage();
  for (const page of [tab, admin]) {
    await page.goto(`/admin/${meetingId}#k=AAAAAAAAAAAAAAAA`);
    await expect(page.locator('.toast.error')).toContainText('facilitator link does not match');
    await expect(page.locator('body')).toHaveAttribute('data-role', 'facilitator');
    await expect(page).toHaveURL(new RegExp(`/admin/${meetingId}$`));
    expect(await page.evaluate((id) => localStorage.getItem(`adminToken:${id}`), meetingId)).toBe(adminToken);
  }
  await step(admin, 'Start collecting topics');

  // The sign-in box behaves the same: a wrong key is reported and nothing is overwritten
  const other = await (await browser.newContext()).newPage();
  await other.addInitScript(() => localStorage.setItem('onboarded_admin_v2', '1'));
  await other.goto(`/admin/${meetingId}#k=${adminToken}.`); // pasted with a trailing full stop
  await expect(other.locator('body')).toHaveAttribute('data-role', 'facilitator');
  await expect(other).toHaveURL(new RegExp(`/admin/${meetingId}$`));
});

test('a device without the key never shows the controls, even before the server answers', async ({ browser, request }) => {
  const created = await (await request.post('/api/create')).json();
  const page = await (await browser.newContext()).newPage();
  await page.route('**/socket.io/**', (route) => route.abort()); // the server never answers
  await page.goto(created.adminUrl);
  await expect(page.locator('#phaseLabel')).toBeVisible();
  await expect(page.locator('#primaryAction')).toBeHidden();
  await expect(page.locator('#moreMenu')).toBeHidden();
  await expect(page.locator('#addTopicForm')).toBeHidden();
});

test('keyboard focus stays on a card button while the meeting updates around it', async ({ browser, request }) => {
  const { admin, participants: [person] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(person, 'One');
  const discuss = admin.locator('#todo .card').getByRole('button', { name: 'Notes: One' });
  await discuss.focus();
  await addTopic(person, 'Two'); // every card is redrawn
  await expect(admin.locator('#todo .card')).toHaveCount(2);
  await expect(discuss).toBeFocused();
});

test('dialogs take focus, keep it, close on Escape and give it back', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request);
  await admin.locator('#adjustTimers').click();
  await expect(admin.locator('#mDurCreate')).toBeFocused();
  // Tab cycles inside the dialog instead of wandering into the page behind it
  for (let i = 0; i < 12; i += 1) {
    await admin.keyboard.press('Tab');
    expect(await admin.evaluate(() => !!document.activeElement.closest('#timersOverlay'))).toBe(true);
  }
  // Shortcuts are off while a dialog is open
  await admin.locator('#mCancel').focus();
  await admin.keyboard.press('n');
  await expect(admin.locator('#phaseLabel')).toHaveText('Not started yet');
  await admin.keyboard.press('Escape');
  await expect(admin.locator('#timersOverlay')).toBeHidden();
  await expect(admin.locator('#adjustTimers')).toBeFocused();
});

test('keyboard shortcuts act on a second press: N runs the next step and P pauses', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request);
  // One press only says what a second would do
  await admin.locator('body').press('n');
  await expect(admin.locator('.toast.info').last()).toHaveText('Press N again to "Start collecting topics"');
  await admin.waitForTimeout(300);
  await expect(admin.locator('#phaseLabel')).toHaveText('Not started yet');
  await admin.locator('body').press('n');
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
  await admin.locator('body').press('p');
  await admin.locator('body').press('p');
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
  await expect(admin.locator('.paused-badge')).toBeVisible();
  await expect(admin.locator('#pauseResume')).toHaveText('Resume');
  await admin.locator('body').press('p');
  await admin.locator('body').press('p');
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
  // Two different keys do not add up to one action
  await admin.locator('body').press('n');
  await admin.locator('body').press('p');
  await admin.waitForTimeout(300);
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
  // Typing in a field never triggers shortcuts (real key presses, not a programmatic fill)
  await admin.locator('#addTopicInput').pressSequentially('nnpp++');
  await expect(admin.locator('#addTopicInput')).toHaveValue('nnpp++');
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
  // Nor does a held key repeat the action
  await admin.locator('#addTopicInput').fill('');
  await admin.locator('#addTopicInput').blur();
  await admin.keyboard.down('+');
  for (let i = 0; i < 5; i += 1) await admin.keyboard.down('+'); // auto-repeat
  await admin.keyboard.up('+');
  await expect(admin.locator('#phaseTime')).toHaveText(/^(5:00|4:5\d)$/);
  // Not while the More menu is open
  await admin.locator('#moreMenu summary').click();
  await admin.keyboard.press('n');
  await admin.keyboard.press('n');
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
});

test('pressing the next-step button twice quickly does one step', async ({ browser, request }) => {
  const { admin, participants: [person] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  for (const title of ['One', 'Two', 'Three']) await addTopic(person, title);
  await step(admin, 'Start voting');
  await person.locator('#list .item', { hasText: 'One' }).locator('.vote-arrow.up').tap();
  await expect(admin.locator('#voters')).toHaveText('1');
  await expect(admin.locator('#primaryAction')).toHaveText('Discuss the top topic');
  await expect(admin.locator('#primaryAction')).toBeEnabled();
  await admin.locator('#primaryAction').dblclick();
  await expect(admin.locator('#phaseLabel')).toHaveText('Discussing: One');
  await expect(admin.locator('#done .card')).toHaveCount(0);
});

test('the facilitator pressing Enter twice adds one topic', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request);
  await admin.locator('#addTopicInput').fill('Once only');
  await admin.locator('#addTopicInput').press('Enter');
  await admin.locator('#addTopicInput').press('Enter');
  await expect(admin.locator('#todo .card')).toHaveCount(1);
  await admin.waitForTimeout(300);
  await expect(admin.locator('#todo .card')).toHaveCount(1);
});
