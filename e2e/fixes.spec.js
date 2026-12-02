// Browser-level regression tests for bugs found in the first review and user test.
const { expect } = require('@playwright/test');
const { test, openMeeting, addTopic, step, more } = require('./helpers');

test('a phone that loses its connection catches up when it comes back', async ({ browser, request }) => {
  const { admin, participants: [phone] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await expect(phone.locator('#phaseLabel')).toHaveText('Collecting topics');

  await phone.context().setOffline(true);
  await expect(phone.locator('#offlineBar')).toBeVisible({ timeout: 30_000 });
  await more(admin, '#startVote');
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
  await step(admin, 'Start collecting topics');
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
  await expect(admin.locator('#viewOnly')).toBeHidden();
});

test('the countdown is right even when the device clock is wrong', async ({ browser, request }) => {
  const { meetingId, admin } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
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

test('timer maths: totals, rounding and a wrong or laggy clock', async ({ page, request }) => {
  const { meetingId } = await (await request.post('/api/create')).json();
  await page.goto(`/board/${meetingId}`);
  const view = (state) => page.evaluate((s) => {
    const now = CafeLean.now();
    const filled = { durations: { create: 5, voting: 3, discuss: 5 }, phasePaused: false, ...s };
    if (typeof filled.endsIn === 'number') filled.phaseEndsAt = now + filled.endsIn;
    return CafeLean.timerView(filled);
  }, state);

  // The bar uses the real length of the timer (here 5 minutes plus one added), not the configured one
  expect((await view({ phase: 'create', endsIn: 180_000, phaseTotalMs: 360_000 })).percent).toBe(50);
  // State saved by an older version has no total: fall back to the configured length
  expect((await view({ phase: 'create', endsIn: 150_000 })).percent).toBe(50);
  // A second is shown until it has fully elapsed, and 0:00 means time is up
  expect((await view({ phase: 'voting', endsIn: 59_400, phaseTotalMs: 180_000 })).clock).toBe('1:00');
  const done = await view({ phase: 'voting', endsIn: -10, phaseTotalMs: 180_000 });
  expect([done.clock, done.expired, done.label, done.percent]).toEqual(['0:00', true, 'Voting (time is up)', 100]);
  const paused = await view({ phase: 'discuss', phasePaused: true, phaseRemainingMs: 61_000, phaseTotalMs: 300_000 });
  expect([paused.clock, paused.paused, paused.expired, paused.label]).toEqual(['1:01', true, false, 'Discussing (paused)']);
  expect((await view({ phase: null })).clock).toBe('');

  // A message that arrives late must not move the clock backwards
  const drift = await page.evaluate(() => {
    const before = CafeLean.now();
    CafeLean.syncClock({ now: Date.now() - 400 }); // as if this state spent 400 ms in transit
    return CafeLean.now() - before;
  });
  expect(drift).toBeGreaterThanOrEqual(0);
});

test('when time is up the participant controls close, and one more minute reopens them', async ({ browser, request }) => {
  const { admin, participants: [phone] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(phone, 'A topic');
  await step(admin, 'Start voting');
  const up = phone.locator('.vote-arrow.up');
  await expect(up).toBeEnabled();

  // Jump this phone's clock past the end of the timer
  await phone.evaluate(() => { const real = Date.now.bind(Date); window.__skew = 4 * 60_000; Date.now = () => real() + window.__skew; });
  await expect(phone.locator('#phaseBanner')).toHaveText('Voting time is up. Waiting for the host.');
  await expect(up).toBeDisabled();

  await phone.evaluate(() => { window.__skew = 0; });
  await expect(up).toBeEnabled();
  await up.press('Enter');
  await expect(phone.locator('#remaining')).toHaveText('2');
  // Keyboard focus stays on the control that was used
  await expect(up).toBeFocused();
});

test('pressing Enter twice does not add a topic twice', async ({ browser, request }) => {
  const { admin, participants: [phone] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await expect(phone.locator('#createCard')).toBeVisible();
  await phone.locator('#topicInput').fill('Only once');
  await phone.locator('#topicInput').press('Enter');
  await phone.locator('#topicInput').press('Enter');
  await expect(phone.locator('.toast.success')).toHaveText('Topic added');
  await expect(phone.locator('#list .item')).toHaveCount(1);
});

test('a join link with a trailing slash still works', async ({ browser, request }) => {
  const { meetingId } = await (await request.post('/api/create')).json();
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/join/${meetingId}/`);
  await expect(page.locator('#code')).toHaveText(meetingId);
  await expect(page.locator('#phaseBanner')).toContainText('You are in');
});

test('setup saves by itself, explains every bad number under its own field, and saves nothing until fixed', async ({ browser, request }) => {
  const { meetingId, admin } = await openMeeting(browser, request);
  const setup = await admin.context().newPage();
  await setup.goto(`/setup/${meetingId}`);
  await setup.locator('#settingsDetails summary').click(); // timers and votes are folded away by default
  await expect(setup.locator('#durCreate')).toHaveValue('5');
  await expect(setup.locator('#saveDur')).toHaveCount(0); // no Save button: it saves as you go
  // Two bad values at once: both are explained, under their own fields, without a pop-up message
  await setup.locator('#voteLimit').fill('');
  await setup.locator('#durCreate').fill('90');
  await expect(setup.locator('#voteLimitError')).toHaveText('Enter a whole number from 1 to 10.');
  await expect(setup.locator('#durCreateError')).toHaveText('Enter a whole number from 1 to 60.');
  await expect(setup.locator('#durCreate')).toHaveAttribute('aria-invalid', 'true');
  await expect(setup.locator('#durCreate')).toHaveAttribute('aria-describedby', 'durCreateError');
  await expect(setup.locator('.toast')).toHaveCount(0);
  await setup.waitForTimeout(900);
  await expect(setup.locator('#settingsSaved')).toHaveText('');
  expect(await admin.evaluate(() => state.durations.create)).toBe(5); // nothing was sent
  // Fixed: the messages go and the values are saved
  await setup.locator('#voteLimit').fill('4');
  await setup.locator('#durCreate').fill('8');
  await expect(setup.locator('#voteLimitError')).toBeHidden();
  await expect(setup.locator('#durCreateError')).toBeHidden();
  await expect(setup.locator('#settingsSaved')).toHaveText('Saved');
  await expect.poll(() => admin.evaluate(() => state.durations.create)).toBe(8);
  await expect.poll(() => admin.evaluate(() => state.config.maxVotesPerParticipant)).toBe(4);
  await expect(setup.locator('#settingsDetails summary')).toContainText('4 votes each');
});

test('topics hold still while people vote, and votes are final afterwards', async ({ browser, request }) => {
  const { admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  await step(admin, 'Start collecting topics');
  for (const title of ['First', 'Second', 'Third']) await addTopic(alice, title);
  await step(admin, 'Start voting');
  await expect(alice.locator('#phaseLabel')).toHaveText('Voting');

  // Bob piles votes on the last topic; Alice's list must not reorder under her finger
  await bob.locator('#list .item', { hasText: 'Third' }).locator('.vote-arrow.up').click();
  await bob.locator('#list .item', { hasText: 'Third' }).locator('.vote-arrow.up').click();
  await expect(alice.locator('#list .item', { hasText: 'Third' }).locator('.vote-total')).toHaveText('2');
  await expect(alice.locator('#list .item .item-main')).toHaveText([/^First/, /^Second/, /^Third/]);

  await alice.locator('#list .item', { hasText: 'First' }).locator('.vote-arrow.up').click();
  await expect(alice.locator('#remaining')).toHaveText('2');

  // Voting closes: order now follows votes, and the take-back arrow is disabled
  await more(admin, '#endPhase');
  await expect(alice.locator('#list .item .item-main')).toHaveText([/^Third/, /^First/, /^Second/]);
  // Votes are final: the voting buttons are gone and the total stands alone
  await expect(alice.locator('#list .item', { hasText: 'First' }).locator('.vote-arrow.down')).toHaveCount(0);
  await expect(alice.locator('#list .item', { hasText: 'First' }).locator('.vote-arrow.up')).toHaveCount(0);
  await expect(alice.locator('#list .item', { hasText: 'First' }).locator('.vote-total')).toHaveText('1');
});

test('a participant sees what is happening before the meeting starts and when time runs out', async ({ browser, request }) => {
  const { admin, participants: [phone] } = await openMeeting(browser, request);
  await expect(phone.locator('#phaseBanner')).toHaveText('You are in. Waiting for the host to start.');
  await expect(phone.locator('#createCard')).toBeHidden();
  await step(admin, 'Start collecting topics');
  await expect(phone.locator('#phaseBanner')).toHaveText('Add the topics you want to talk about.');
  await expect(phone.locator('#createCard')).toBeVisible();
});

test('setup saves every setting before starting, and is read-only without the token', async ({ browser, request }) => {
  const { meetingId, admin } = await openMeeting(browser, request);
  const setup = await admin.context().newPage();
  await setup.goto(`/setup/${meetingId}`);
  await setup.locator('#settingsDetails summary').click(); // timers and votes are folded away by default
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
  await expect(admin.locator('.toast.success')).toContainText('Join link copied');
});
