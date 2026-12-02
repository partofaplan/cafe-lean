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
  // The bar pushes the page down instead of covering the header. Measured at the top of the
  // page, once the glide that brought the newly added topic into view has finished.
  await expect.poll(async () => {
    await alice.evaluate(() => window.scrollTo(0, 0));
    const bar = await alice.locator('#offlineBar').boundingBox();
    const header = await alice.locator('.topbar').boundingBox();
    return header.y - (bar.y + bar.height);
  }).toBeGreaterThanOrEqual(-1);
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
  await expect(alice.locator('#votesHint')).toHaveText('No votes left. Tap − on a topic to move one.');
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
  await expect(admin.locator('#handoffOverlay')).toContainText('anyone who has it can run the meeting, and that cannot be undone');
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
  await expect(setup.locator('#localNote')).toContainText('Phones cannot open "localhost"');
});

test('a participant reaches the summary and gets back to the meeting', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Only topic');
  await admin.locator('#endNow').click();
  await admin.locator('#confirmOk').click();
  await alice.locator('#summaryLink').tap();
  await expect(alice).toHaveURL(new RegExp(`/summary/${meetingId}$`));
  await expect(alice.locator('#copySummary')).toBeVisible();
  await expect(alice.locator('#print')).toBeHidden(); // printing from a phone is not offered
  await expect(alice.locator('#back')).toHaveAttribute('href', `/join/${meetingId}`);
  const overflow = await alice.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

// ----- Third round -----

test('on a phone the topic on the table comes first, and its notes are one tap from the pinned controls', async ({ browser, request }) => {
  const created = await (await request.post('/api/create')).json();
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  await context.addInitScript(([id, token]) => { localStorage.setItem(`adminToken:${id}`, token); localStorage.setItem('onboarded_admin_v2', '1'); }, [created.meetingId, created.adminToken]);
  const phone = await context.newPage();
  await phone.goto(`/admin/${created.meetingId}`);
  await step(phone, 'Start collecting topics');
  await expect(phone.locator('#currentNotes')).toBeHidden(); // nothing is being discussed yet
  for (let i = 1; i <= 6; i += 1) {
    await phone.locator('#addTopicInput').fill(`Topic number ${i}`);
    await phone.locator('#addTopicForm button').tap();
    await expect(phone.locator('#todo .card')).toHaveCount(i);
  }
  await step(phone, 'Start voting');
  await step(phone, 'Discuss the top topic');
  // Discussing is above To discuss
  await expect(phone.locator('#doing .card')).toHaveCount(1);
  const doing = await phone.locator('#doing').boundingBox();
  const todo = await phone.locator('#todo').boundingBox();
  expect(doing.y).toBeLessThan(todo.y);

  // Scrolled to the bottom of the list, the decision can still be written down straight away
  await phone.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(phone.locator('#currentNotes')).toBeInViewport();
  await phone.locator('#currentNotes').tap();
  await expect(phone.locator('#tTitle')).toHaveValue('Topic number 1');
  await expect(phone.locator('label[for="tNotes"]')).toHaveText('Decisions, notes and action items');
  await phone.locator('#tNotes').fill('Decided: try it for a sprint');
  await phone.locator('#topicForm button[type="submit"]').tap();
  await expect(phone.locator('#doing .card .notes')).toHaveText('Decided: try it for a sprint');

  // The More menu is a sheet inside the screen: its last item is fully visible, and says what going back does
  await phone.locator('#moreMenu summary').tap();
  await expect(phone.locator('#handoff')).toBeInViewport({ ratio: 1 });
  await expect(phone.locator('#startVote')).toHaveText('Vote again');
  await expect(phone.locator('#startCreate')).toHaveText('Collect topics again');
});

test('after the meeting has ended only notes can still be changed, until it is reopened', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Left over');
  await admin.locator('#endNow').click();
  await admin.locator('#confirmOk').click();
  const card = admin.locator('#todo .card');
  await expect(card.getByRole('button', { name: /^Notes: / })).toBeVisible();
  await expect(card.getByRole('button', { name: /^Discuss: / })).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^Delete: / })).toHaveCount(0);
  await expect(admin.locator('#addTopicForm')).toBeHidden();
  await expect(admin.locator('#nextHint')).toContainText('Reopen under More');
  await more(admin, '#reopenMeeting');
  await expect(card.getByRole('button', { name: /^Delete: / })).toBeVisible();
  await expect(admin.locator('#addTopicForm')).toBeVisible();
});

test('small things that tripped people up on the participant screen', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Fix the tyop');
  // Editing keeps the text and puts the cursor at the end
  await alice.locator('#list .item').getByRole('button', { name: /^Edit your topic/ }).tap();
  expect(await alice.evaluate(() => { const input = document.getElementById('editInput'); return [input.selectionStart, input.selectionEnd, input.value.length]; })).toEqual([12, 12, 12]);
  await alice.locator('#editInput').press('Escape');
  await expect(alice.locator('#list .item .pill.yours')).toHaveText('You added this');

  // A + that can no longer be pressed does not keep its filled look
  await step(admin, 'Start voting');
  const up = alice.locator('#list .item .vote-arrow.up');
  for (let i = 0; i < 3; i += 1) await up.tap();
  await expect(up).toBeDisabled();
  await alice.waitForTimeout(300); // colour transition
  const [fill, page] = await up.evaluate((node) => [getComputedStyle(node).backgroundColor, getComputedStyle(document.querySelector('.topic')).backgroundColor]);
  expect(fill).toBe(page);
});

// ----- From the independent review of this branch -----

test('an action whose answer never arrives is reported as unknown, not refused, and adding again is safe', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  // The connection stalls after the topic has reached the server: the answer is lost
  await alice.evaluate(() => {
    const emit = socket.emit.bind(socket);
    let lost = false; // only the first answer is lost, as in a real stall
    socket.emit = (event, payload, ack) => {
      if (event === 'submit_topic' && !lost) { lost = true; return emit(event, payload, () => {}); }
      return emit(event, payload, ack);
    };
  });
  await alice.locator('#topicInput').fill('Roadmap for Q3');
  await alice.locator('#submitBtn').tap();
  await expect(admin.locator('#todo .card')).toHaveCount(1); // the server did add it
  // After four seconds the page shows the connection bar and says the topic is waiting
  await expect(alice.locator('#offlineBar')).toBeVisible({ timeout: 8000 });
  await expect(alice.locator('#topicError')).toHaveText('Not sent yet. It will be added when the connection is back.');
  // Once reconnected it is sent again; the server recognises it, so there is still one
  await expect(alice.locator('#offlineBar')).toBeHidden({ timeout: 15_000 });
  await expect(alice.locator('.toast.success').last()).toHaveText('Topic added');
  await expect(alice.locator('#topicError')).toHaveText('');
  await expect(alice.locator('#list .item')).toHaveCount(1);
  await expect(admin.locator('#todo .card')).toHaveCount(1);
  await expect(alice.locator('#topicInput')).toHaveValue('');
  // Typing it again anyway does not create a second copy
  await alice.evaluate(() => { delete socket.emit; });
  await alice.locator('#topicInput').fill('Roadmap for Q3');
  await alice.locator('#submitBtn').tap();
  await expect(alice.locator('#dupText')).toContainText('A similar topic already exists'); // asked first...
  await alice.locator('#dupAdd').tap(); // ...and told to go ahead
  await expect(alice.locator('#topicInput')).toHaveValue('');
  await expect(admin.locator('#todo .card')).toHaveCount(1);
});

test('a request cut short by a dropped connection resolves at once and never closes the new connection', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request);
  const result = await admin.evaluate(async () => {
    const emit = socket.emit.bind(socket);
    socket.emit = (event, payload, ack) => (event === 'set_durations' ? emit(event, payload, () => {}) : emit(event, payload, ack));
    const started = Date.now();
    const pending = CafeLean.request(socket, 'set_durations', { create: 5, voting: 3, discuss: 5 });
    setTimeout(() => socket.io.engine.close(), 300); // the connection drops while the request is out
    const answer = await pending;
    delete socket.emit;
    return { answer, afterMs: Date.now() - started };
  });
  expect(result.answer).toEqual({ ok: false, error: 'unknown' });
  expect(result.afterMs).toBeLessThan(2000); // not left hanging until the four-second timeout
  await expect(admin.locator('#offlineBar')).toBeHidden({ timeout: 15_000 });
  const idBefore = await admin.evaluate(() => socket.id);
  await admin.waitForTimeout(4500); // the old request's timeout has passed: the healthy connection is untouched
  expect(await admin.evaluate(() => socket.id)).toBe(idBefore);
  await expect(admin.locator('#offlineBar')).toBeHidden();
  await expect(admin.locator('body')).toHaveAttribute('data-role', 'facilitator');
});

test('questions are asked in the page, so a slow answer never costs the connection', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  admin.on('dialog', () => { throw new Error('the facilitator screen must not use browser confirm boxes for actions'); });
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Keep me');
  await admin.locator('#endNow').click();
  await expect(admin.locator('#confirmText')).toHaveText('End the meeting? 1 topic will be left undiscussed.');
  await expect(admin.locator('#confirmOk')).toBeFocused();
  // Escape or Cancel means no
  await admin.keyboard.press('Escape');
  await expect(admin.locator('#confirmText')).toHaveCount(0);
  await expect(alice.locator('#phaseBanner')).not.toContainText('ended');
  // The page stays live while the question is open: a topic added meanwhile shows up behind it
  await admin.locator('#endNow').click();
  await addTopic(alice, 'Added while the host was deciding');
  await expect(admin.locator('#todo .card')).toHaveCount(2);
  await admin.locator('#confirmOk').click();
  await expect(alice.locator('#phaseBanner')).toContainText('The meeting has ended');
});

test('idle labels follow where the topics are, not only the last step', async ({ page }) => {
  await page.goto('/');
  await page.addScriptTag({ url: '/socket.io/socket.io.js' });
  await page.addScriptTag({ url: '/js/common.js' });
  const label = (state) => page.evaluate((s) => CafeLean.idleLabel(s), state);
  const topic = (column) => ({ id: column, column });
  expect(await label({ topics: [], lastPhase: null })).toBe('Not started yet');
  expect(await label({ topics: [topic('doing')], lastPhase: null })).toBe('Discussing without a timer'); // moved by hand
  expect(await label({ topics: [topic('done')], lastPhase: null })).toBe('All topics discussed'); // all finished by hand
  expect(await label({ topics: [], lastPhase: 'discuss' })).toBe('Not started yet'); // everything deleted
  expect(await label({ topics: [topic('todo')], lastPhase: 'create' })).toBe('Collecting topics has stopped');
  expect(await label({ topics: [topic('todo')], lastPhase: 'voting' })).toBe('Voting has stopped');
  expect(await label({ topics: [topic('todo'), topic('done')], lastPhase: 'discuss' })).toBe('Between topics');
  expect(await label({ topics: [topic('todo')], lastPhase: 'discuss', ended: true })).toBe('Meeting ended');
});

// ----- Less text -----

test('setup shows the join code, keeps settings folded with their values, and unfolds on a mistake', async ({ browser, request }) => {
  const { meetingId, admin } = await openMeeting(browser, request);
  const setup = await admin.context().newPage();
  await setup.goto(`/setup/${meetingId}`);
  expect(await scanQr(setup.locator('#joinQr'))).toBe(new URL(`/join/${meetingId}`, setup.url()).href);
  const fold = setup.locator('#settingsDetails');
  await expect(fold).not.toHaveAttribute('open', '');
  await expect(fold.locator('summary')).toContainText('Topics 5 · Voting 3 · Each topic 5 min · 3 votes each');
  await expect(setup.locator('#durCreate')).toBeHidden();
  // Edits show in the folded line straight away, before they are saved
  await fold.locator('summary').click();
  await setup.locator('#durDiscuss').fill('12');
  await setup.locator('#voteLimit').fill('');
  await fold.locator('summary').click();
  await expect(fold.locator('summary')).toContainText('Each topic 12 min');
  // Starting with a bad value opens the fold and puts the cursor in the field
  await setup.locator('#startCreate').click();
  await expect(setup.locator('#voteLimitError')).toHaveText('Enter a whole number from 1 to 10.');
  await expect(fold).toHaveAttribute('open', '');
  await expect(setup.locator('#voteLimit')).toBeFocused();
  await expect(setup).toHaveURL(new RegExp(`/setup/${meetingId}$`));
});

test('nothing explains itself unasked: no pop-up help for a first-time host, and a newcomer sees the three steps', async ({ browser, request }) => {
  const created = await (await request.post('/api/create')).json();
  const context = await browser.newContext();
  await context.addInitScript(([id, token]) => localStorage.setItem(`adminToken:${id}`, token), [created.meetingId, created.adminToken]);
  const admin = await context.newPage();
  await admin.goto(`/admin/${created.meetingId}`);
  await expect(admin.locator('body')).toHaveAttribute('data-role', 'facilitator');
  await expect(admin.locator('#helpOverlay')).toBeHidden();
  await expect(admin.locator('#primaryAction')).toHaveText('Start collecting topics');
  await admin.locator('#helpBtn').click();
  await expect(admin.locator('#helpOverlay .mini-steps li')).toHaveCount(3);
  await admin.keyboard.press('Escape');

  const phone = await (await browser.newContext({ ...devices['iPhone 13'] })).newPage();
  await phone.goto(`/join/${created.meetingId}`);
  await expect(phone.locator('#list .mini-steps li')).toContainText(['Add topics', 'Vote: you get 3 votes', 'Discuss the winners, on a timer']);
  await step(admin, 'Start collecting topics');
  await expect(phone.locator('#list .mini-steps')).toHaveCount(0);
  await expect(phone.locator('#list .empty')).toHaveText('Be the first to add one!');
});

test('the board tells the room what to do on their phones', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  const board = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
  await board.goto(`/board/${meetingId}`);
  await expect(board.locator('#nowDiscussing')).toBeHidden();
  await step(admin, 'Start collecting topics');
  await expect(board.locator('#currentTopic')).toHaveText('Add your topics on your phone');
  await addTopic(alice, 'Something');
  await step(admin, 'Start voting');
  await expect(board.locator('#currentTopic')).toHaveText('Vote on your phone');
  await step(admin, 'Discuss the top topic');
  await expect(board.locator('#heroLabel')).toHaveText('Now discussing');
  await expect(board.locator('#currentTopic')).toHaveText('Something');
});
