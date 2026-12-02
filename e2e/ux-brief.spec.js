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

test('P0-4: notes typed in the dialog survive Escape, a click outside and Done', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Office move');
  const open = () => admin.locator('#todo .card').getByRole('button', { name: /notes: Office move/i }).click();
  // Escape straight after typing, before the pause that saves as you type
  await open();
  await admin.locator('#tNotes').fill('Decision: move in March');
  await admin.keyboard.press('Escape');
  await expect(admin.locator('#topicOverlay')).toBeHidden();
  await expect(admin.locator('#todo .card .notes')).toHaveText('Decision: move in March');
  await open();
  await expect(admin.locator('#tNotes')).toHaveValue('Decision: move in March');
  // A click outside
  await admin.locator('#tNotes').fill('Decision: move in April');
  await admin.mouse.click(5, 5);
  await expect(admin.locator('#topicOverlay')).toBeHidden();
  await expect(alice.locator('#list .item-notes')).toHaveText('Decision: move in April');
  // Rewording too; an emptied wording is not saved
  await open();
  await admin.locator('#tTitle').fill('Office move (Q2)');
  await expect(admin.locator('#tStatus')).toHaveText('Saved');
  await admin.locator('#tTitle').fill('');
  await expect(admin.locator('#tStatus')).toHaveText('The wording cannot be empty');
  await admin.locator('#topicForm button[type="submit"]').click();
  await expect(admin.locator('#todo .card .title')).toHaveText('Office move (Q2)');
  // It reached the summary
  const summary = await admin.context().newPage();
  await summary.goto(`/summary/${meetingId}`);
  await expect(summary.locator('.summary-list .notes')).toHaveText('Decision: move in April');
});

test('P0-5: five topics submitted as fast as possible all arrive, from a participant and from the host', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  const board = await (await browser.newContext()).newPage();
  await board.goto(`/board/${meetingId}`);
  await step(admin, 'Start collecting topics');
  for (let i = 1; i <= 5; i += 1) {
    await alice.locator('#topicInput').fill(`Fast topic ${i}`);
    await alice.locator('#topicInput').press('Enter');
  }
  for (const page of [alice, board]) await expect(page.locator('.topic', { hasText: 'Fast topic' })).toHaveCount(5);
  await expect(admin.locator('#todo .card', { hasText: 'Fast topic' })).toHaveCount(5);
  await expect(alice.locator('#topicInput')).toHaveValue('');
  for (let i = 1; i <= 5; i += 1) {
    await admin.locator('#addTopicInput').fill(`Host topic ${i}`);
    await admin.locator('#addTopicInput').press('Enter');
  }
  await expect(board.locator('.topic', { hasText: 'Host topic' })).toHaveCount(5);
  await expect(admin.locator('#addTopicInput')).toHaveValue('');
});

test('P0-5: a topic the server refuses stays in the box with the reason under it', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  for (let i = 1; i <= 10; i += 1) await addTopic(alice, `Allowed ${i}`); // ten each
  await alice.locator('#topicInput').fill('One too many');
  await alice.locator('#topicInput').press('Enter');
  await expect(alice.locator('#topicError')).toHaveText('You have added the maximum number of topics.');
  await expect(alice.locator('#topicInput')).toHaveValue('One too many');
  await expect(alice.locator('#topicInput')).toHaveAttribute('aria-invalid', 'true');
});

test('P0-6: ending in the middle of a topic marks it partly discussed, everywhere, and holds the confetti', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  const board = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await board.goto(`/board/${meetingId}`);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Finished one');
  await addTopic(alice, 'Cut short');
  await addTopic(alice, 'Never reached');
  await step(admin, 'Start voting');
  for (const title of ['Finished one', 'Finished one', 'Cut short']) await alice.locator('#list .item', { hasText: title }).locator('.vote-arrow.up').tap();
  await expect(admin.locator('#voters')).toHaveText('1');
  await step(admin, 'Discuss the top topic');
  await step(admin, 'Next topic');
  await expect(admin.locator('#doing .card')).toContainText('Cut short');
  await expect(board.locator('.confetti')).toHaveCount(0, { timeout: 8000 }); // the first topic's reveal has finished
  await admin.locator('#endNow').click();
  await expect(admin.locator('#confirmText')).toHaveText('End the meeting? 1 topic will be left undiscussed. "Cut short" will be marked partly discussed.');
  await admin.locator('#confirmOk').click();
  await expect(board.locator('#currentTopic')).toHaveText('Thanks, everyone. 1 topic discussed, 1 partly.');
  await expect(board.locator('#done .card.partly')).toContainText('Cut short');
  await expect(alice.locator('#list .item', { hasText: 'Cut short' }).locator('.pill.partly')).toHaveText('Partly discussed');
  // Not everything was covered, so no confetti
  await board.waitForTimeout(500);
  expect(await board.locator('.confetti').count()).toBe(0);
  expect(await alice.locator('.confetti').count()).toBe(0);
  // The summary has its own section for it
  const summary = await admin.context().newPage();
  await summary.goto(`/summary/${meetingId}`);
  await expect(summary.locator('h2.section-title')).toHaveText(['Discussed', 'Partly discussed', 'Still to discuss']);
  await expect(summary.locator('#totals')).toContainText('3 topics, 1 discussed, 1 partly');
  await expect(summary.locator('#highlights .highlight', { hasText: 'Covered' })).toContainText('1 partly, 1 left for next time');
  const markdown = await summary.evaluate(() => toMarkdown());
  expect(markdown).toContain('## Partly discussed');
  // Reopening and finishing it properly clears the mark
  await more(admin, '#reopenMeeting');
  await admin.locator('#done .card', { hasText: 'Cut short' }).getByRole('button', { name: /^Reopen: / }).click();
  await expect(admin.locator('#todo .card', { hasText: 'Cut short' })).not.toHaveClass(/partly/);
});

test('P1-1: on the setup page a message never covers the main buttons', async ({ browser, request }) => {
  const { meetingId, admin } = await openMeeting(browser, request);
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const setup = await (await browser.newContext({ viewport })).newPage();
    await setup.context().addInitScript(([id, token]) => localStorage.setItem(`adminToken:${id}`, token), [meetingId, await admin.evaluate((id) => localStorage.getItem(`adminToken:${id}`), meetingId)]);
    await setup.goto(`/setup/${meetingId}`);
    await setup.locator('#startCreate').scrollIntoViewIfNeeded();
    await setup.locator('#copyJoin').click(); // shows a message
    const toastBox = await setup.locator('.toast').first().boundingBox();
    for (const id of ['#startCreate', '#openAdmin']) {
      const button = await setup.locator(id).boundingBox();
      const overlaps = !(toastBox.y + toastBox.height <= button.y || button.y + button.height <= toastBox.y || toastBox.x + toastBox.width <= button.x || button.x + button.width <= toastBox.x);
      expect(overlaps, `message over ${id} at ${viewport.width}px`).toBe(false);
    }
  }
});

test('P1-2: a participant is warned about a near-duplicate, and the host can merge two topics', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Flaky CI builds');
  // Bob types the same thing differently: they are asked first
  await bob.locator('#topicInput').fill('  flaky ci   BUILDS! ');
  await bob.locator('#topicInput').press('Enter');
  await expect(bob.locator('#dupText')).toHaveText('A similar topic already exists: "Flaky CI builds". Add anyway?');
  await expect(bob.locator('#list .item')).toHaveCount(1);
  await bob.locator('#dupCancel').tap();
  await expect(bob.locator('#dupPrompt')).toBeHidden();
  await expect(bob.locator('#topicInput')).toHaveValue('  flaky ci   BUILDS! ');
  // ...and can add it anyway
  await bob.locator('#topicInput').press('Enter');
  await bob.locator('#dupAdd').tap();
  await expect(bob.locator('#list .item')).toHaveCount(2);
  await expect(bob.locator('#topicInput')).toHaveValue('');
  // A different topic goes straight in
  await addTopic(bob, 'Pairing rota');

  // Votes on both, then the host merges them
  await step(admin, 'Start voting');
  const item = (page, exact) => page.locator('#list .item').filter({ has: page.locator('.topic-title', { hasText: exact }) });
  await item(alice, /^Flaky CI builds$/).locator('.vote-arrow.up').tap();
  await item(bob, /^flaky ci/).locator('.vote-arrow.up').tap();
  await item(bob, /^flaky ci/).locator('.vote-arrow.up').tap();
  await expect(admin.locator('#nextHint')).toContainText('3 votes from 2 people');
  await admin.locator('#todo .card').filter({ has: admin.locator('.topic-title', { hasText: /^flaky ci/ }) }).getByRole('button', { name: /^Merge: / }).click();
  await expect(admin.locator('#mergeSource')).toContainText('flaky ci');
  // The likely match is chosen for you, with its title
  await expect(admin.locator('#mergeTargets input:checked')).toHaveCount(1);
  await expect(admin.locator('#mergeName')).toHaveValue('Flaky CI builds');
  await admin.locator('#mergeName').fill('Flaky CI builds (2 ideas)');
  await admin.locator('#mergeForm button[type="submit"]').click();
  await expect(admin.locator('#todo .card')).toHaveCount(2);
  const merged = admin.locator('#todo .card', { hasText: 'Flaky CI builds (2 ideas)' });
  await expect(merged.locator('.votes')).toHaveText('3');
  // Everyone's own votes moved with it, so nobody gained or lost any
  await expect(bob.locator('#list .item', { hasText: 'Flaky CI builds (2 ideas)' }).locator('.vote-box .your-votes')).toHaveText('2');
  await expect(bob.locator('#remaining')).toHaveText('1');
  await expect(alice.locator('#remaining')).toHaveText('2');
  const board = await (await browser.newContext()).newPage();
  await board.goto(`/board/${meetingId}`);
  await expect(board.locator('#todo .card')).toHaveCount(2);
  // The phone's copy of the rule agrees with the server's on numbers
  expect(await alice.evaluate(() => [CafeLean.similarTitles('Topic 1.2', 'Topic 2.1'), CafeLean.similarTitles('Move standup from 9 to 10', 'Move standup from 10 to 9'), CafeLean.similarTitles('Standup at 9:30', 'standup at 9.30')])).toEqual([false, false, true]);
});

test('P1-3: no per-topic Discuss button while topics are collected or voted on', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  const discuss = admin.locator('#todo .card').getByRole('button', { name: /^Discuss: / });
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'One');
  await addTopic(alice, 'Two');
  await expect(admin.locator('#todo .card')).toHaveCount(2);
  await expect(discuss).toHaveCount(0);
  await step(admin, 'Start voting');
  await expect(discuss).toHaveCount(0);
  await alice.locator('#list .item', { hasText: 'Two' }).locator('.vote-arrow.up').tap();
  await expect(admin.locator('#voters')).toHaveText('1');
  await step(admin, 'Discuss the top topic');
  // Once the room has voted the host can pick any topic
  await expect(discuss).toHaveCount(1);
  await discuss.click();
  await expect(admin.locator('#phaseLabel')).toHaveText('Discussing: One');
});

test('P1-4: the board puts the most-voted topics first as votes come in, and the host list holds still', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  const board = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await board.goto(`/board/${meetingId}`);
  await step(admin, 'Start collecting topics');
  for (const title of ['First', 'Second', 'Third']) await addTopic(alice, title);
  await step(admin, 'Start voting');
  await alice.locator('#list .item', { hasText: 'Third' }).locator('.vote-arrow.up').tap();
  await alice.locator('#list .item', { hasText: 'Third' }).locator('.vote-arrow.up').tap();
  await alice.locator('#list .item', { hasText: 'Second' }).locator('.vote-arrow.up').tap();
  await expect(board.locator('#todo .card .title')).toHaveText(['Third', 'Second', 'First']);
  await expect(admin.locator('#todo .card .title')).toHaveText(['First', 'Second', 'Third']);
});

test('P1-5: a pause is shown on every screen and announced to participants', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  const board = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await board.goto(`/board/${meetingId}`);
  await step(admin, 'Start collecting topics');
  for (const page of [alice, board, admin]) await expect(page.locator('.paused-badge')).toBeHidden();
  await admin.locator('#pauseResume').click();
  for (const page of [alice, board, admin]) await expect(page.locator('.paused-badge')).toBeVisible();
  await expect(alice.locator('#phaseBanner')).toHaveText('Paused by the host. Add the topics you want to talk about.');
  await expect(alice.locator('#phaseBanner')).toHaveAttribute('aria-live', 'polite');
  await admin.locator('#pauseResume').click();
  for (const page of [alice, board, admin]) await expect(page.locator('.paused-badge')).toBeHidden();
  await expect(alice.locator('#phaseBanner')).toHaveText('Add the topics you want to talk about.');
});

test('P1-6: the host header never overlaps itself, whatever the width and however long the title', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  const spaced = 'Should we finally replace the deployment pipeline that everyone complains about with something that does not need a manual approval at three in the morning?!'.slice(0, 150);
  const unbroken = 'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(4).slice(0, 150);
  await step(admin, 'Start collecting topics');
  // A short label is left alone: no tooltip, no extra tab stop
  await expect(admin.locator('#phaseLabel')).toHaveText('Collecting topics');
  await expect(admin.locator('#phaseLabel')).not.toHaveAttribute('title', /./);
  await expect(admin.locator('#phaseLabel')).not.toHaveAttribute('tabindex', /./);
  await addTopic(alice, unbroken);
  await addTopic(alice, spaced);
  await step(admin, 'Start voting');
  await alice.locator('.vote-arrow.up').first().tap();
  await expect(admin.locator('#voters')).toHaveText('1');

  const parts = ['#stepper', '.deck-clock', '#phaseLabel', '.hint-row', '#primaryAction', '.deck-tools'];
  async function checkLayout(title) {
    for (const [width, height] of [[1440, 900], [1280, 900], [900, 800], [390, 844]]) {
      await admin.setViewportSize({ width, height });
      const boxes = await admin.evaluate((sels) => sels.map((s) => {
        const r = document.querySelector(s).getBoundingClientRect();
        return { s, x: r.x, y: r.y, w: r.width, h: r.height };
      }), parts);
      const shown = boxes.filter((b) => b.w > 0 && b.h > 0);
      for (let i = 0; i < shown.length; i++) {
        for (let j = i + 1; j < shown.length; j++) {
          const a = shown[i], b = shown[j];
          const overlap = a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
          expect(overlap, `${a.s} overlaps ${b.s} at ${width}px with "${title.slice(0, 20)}…"`).toBe(false);
        }
      }
      // At most two lines of title, the rest on hover and focus; nothing wider than the screen
      const label = admin.locator('#phaseLabel');
      const lines = await label.evaluate((el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight));
      expect(lines, `label lines at ${width}px`).toBeLessThanOrEqual(2.05);
      // Cut short, it offers the whole title on hover and as a tab stop; whole already, neither
      const cut = await label.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
      if (width === 390) expect(cut).toBe(true);
      if (cut) {
        await expect(label).toHaveAttribute('title', `Discussing: ${title}`);
        await expect(label).toHaveAttribute('tabindex', '0');
      } else {
        await expect(label).not.toHaveAttribute('title', /./);
        await expect(label).not.toHaveAttribute('tabindex', /./);
      }
      expect(await admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      // One column on narrow screens: the less-used controls get the full width too
      if (width <= 900) expect(await admin.locator('.deck-tools').evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(width - 40);
    }
  }

  await step(admin, 'Discuss the top topic');
  const first = (await admin.locator('#phaseLabel').textContent()).replace('Discussing: ', '');
  expect([spaced, unbroken]).toContain(first);
  await checkLayout(first);
  await step(admin, 'Next topic');
  const second = first === spaced ? unbroken : spaced;
  await expect(admin.locator('#phaseLabel')).toHaveText(`Discussing: ${second}`);
  await checkLayout(second);

  // Keyboard focus shows the whole title
  await admin.setViewportSize({ width: 1280, height: 900 });
  const label = admin.locator('#phaseLabel');
  const clamped = await label.evaluate((el) => el.clientHeight);
  await label.focus();
  await admin.keyboard.press('Shift+Tab');
  await admin.keyboard.press('Tab');
  await expect(label).toBeFocused();
  expect(await label.evaluate((el) => el.clientHeight)).toBeGreaterThan(clamped);

});

test('P1-7: the host and the board give the width to the lists that have something in them', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  const long = 'Should we finally replace the deployment pipeline that everyone complains about with something that does not need a manual approval at three in the morning?!'.slice(0, 150);
  await admin.setViewportSize({ width: 1440, height: 900 });
  const board = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await board.goto(`/board/${meetingId}`);
  const width = (page, sel) => page.locator(sel).evaluate((el) => el.getBoundingClientRect().width);
  const lines = (locator) => locator.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));

  await step(admin, 'Start collecting topics');
  await addTopic(alice, long);
  await addTopic(alice, 'Pairing rota');
  await addTopic(alice, 'Retro format');
  await step(admin, 'Start voting');
  await alice.locator('#list .item', { hasText: long }).locator('.vote-arrow.up').tap();
  await expect(admin.locator('#voters')).toHaveText('1');

  // Host while voting: To discuss takes most of the row and lays its cards side by side
  const todoW = await width(admin, '.column:has(#todo)');
  expect(todoW).toBeGreaterThan(2 * await width(admin, '.column:has(#doing)'));
  expect(todoW).toBeGreaterThan(2 * await width(admin, '.column:has(#done)'));
  const [a, b] = await admin.locator('#todo .card').evaluateAll((cards) => cards.slice(0, 2).map((c) => c.getBoundingClientRect().top));
  expect(Math.abs(a - b)).toBeLessThan(2);
  // Board while voting: only the list with topics in it
  await expect(board.locator('#colTodo')).toBeVisible();
  await expect(board.locator('#colDoing')).toBeHidden();
  await expect(board.locator('#colDone')).toBeHidden();

  // Board while discussing: the banner shows the topic, so no Discussing column repeats it
  await step(admin, 'Discuss the top topic');
  await expect(board.locator('#currentTopic')).toHaveText(long);
  await expect(board.locator('#colDoing')).toBeHidden();
  await step(admin, 'Next topic');
  await expect(board.locator('#colDone')).toBeVisible();
  await expect(board.locator('#colDoing')).toBeHidden();
  // A long finished topic reads in a few lines, not a word per line
  const doneTitle = board.locator('#done .card .title', { hasText: long });
  expect(await lines(doneTitle)).toBeLessThanOrEqual(4);
  // The host keeps every column as a place to drop a card, an empty one only smaller
  await expect(admin.locator('#done .card')).toHaveCount(1);
  await expect(admin.locator('#doing .card')).toHaveCount(1);
  await expect(admin.locator('.column:has(#done)')).toBeVisible();
});

test('P2-3: the host count says who is here besides the host, including nobody', async ({ browser, request }) => {
  const { admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  await expect(admin.locator('#headcount')).toHaveText('2 people + you');
  await bob.close();
  await expect(admin.locator('#headcount')).toHaveText('1 person + you');
  await expect(admin.locator('#headcount')).not.toHaveClass(/alone/);
  await alice.close();
  await expect(admin.locator('#headcount')).toHaveText('0 people + you');
  await expect(admin.locator('#headcount')).toHaveClass(/alone/);
});

test('P2-4: More has no second End, and its on/off settings are switches that show their state', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request);
  await admin.locator('#moreMenu summary').click();
  const menu = admin.locator('#moreMenu .menu');
  await expect(menu.getByRole('button', { name: /end/i })).toHaveCount(0);
  await expect(admin.getByRole('button', { name: 'End', exact: true })).toBeVisible();
  const chime = menu.getByRole('switch', { name: 'Chime when time is up' });
  const reactions = menu.getByRole('switch', { name: 'Reactions' });
  await expect(chime).toHaveAttribute('aria-checked', 'false');
  await expect(chime).toContainText('Off');
  await expect(reactions).toHaveAttribute('aria-checked', 'true');
  await expect(reactions).toContainText('On');
  await chime.click();
  await expect(chime).toHaveAttribute('aria-checked', 'true');
  await expect(chime).toContainText('On');
});

test('P2-5: on a phone the sharing buttons in the host header still say what they are', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request);
  for (const width of [390, 360]) {
    await admin.setViewportSize({ width, height: 844 });
    for (const [name, word] of [['Open board', 'Board'], ['Show join code', 'Code'], ['Copy join link', 'Link']]) {
      const button = admin.locator('.topbar').getByRole(name === 'Open board' ? 'link' : 'button', { name });
      await expect(button).toBeVisible();
      await expect(button.locator('.btn-short')).toBeVisible();
      await expect(button.locator('.btn-short')).toHaveText(word);
    }
    expect(await admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll at ${width}px`).toBe(true);
  }
  // Wide screens show the full words instead
  await admin.setViewportSize({ width: 1280, height: 900 });
  await expect(admin.locator('#openBoard .btn-short')).toBeHidden();
  await expect(admin.locator('#openBoard .btn-label')).toBeVisible();
});

test('P2-7: a bad link lands on a friendly page that can still get you into a meeting', async ({ browser, request }) => {
  const { meetingId } = await openMeeting(browser, request);
  const page = await (await browser.newContext()).newPage();
  const res = await page.goto('/no-such-page');
  expect(res.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('not on the menu');
  await expect(page.getByRole('link', { name: 'Go to the home page' })).toHaveAttribute('href', '/');
  await page.locator('#joinCode').fill('NOPE99');
  await page.locator('#joinBtn').click();
  await expect(page.locator('#joinError')).toContainText('There is no meeting with the code NOPE99');
  await page.locator('#joinCode').fill(meetingId.toLowerCase());
  await page.locator('#joinBtn').click();
  await expect(page).toHaveURL(new RegExp(`/join/${meetingId}$`));
});

test('P2-8: after the end the host header says so once, and the timing controls are off until reopened', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Left over');
  await admin.locator('#endNow').click();
  await admin.locator('#confirmOk').click();
  await expect(admin.locator('#phaseLabel')).toHaveText('Meeting ended');
  await expect(admin.locator('#nextHint')).toHaveText('To carry on, use Reopen under More.');
  for (const id of ['#adjustTimers', '#pauseResume', '#addMin']) await expect(admin.locator(id)).toBeDisabled();
  await more(admin, '#reopenMeeting');
  await expect(admin.locator('#adjustTimers')).toBeEnabled();
});

test('P2-9: an optional meeting name shows on every screen and the summary; one topic is not highlighted twice', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  const board = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await board.goto(`/board/${meetingId}`);
  // Named on the setup page, saved as it is typed
  await admin.goto(`/setup/${meetingId}`);
  await admin.locator('#meetingNameInput').fill('Team retro');
  await expect(admin.locator('#nameSaved')).toHaveText('Saved');
  await admin.goto(`/admin/${meetingId}`);
  await expect(admin.locator('.topbar .meeting-name')).toHaveText('Team retro');
  await expect(admin).toHaveTitle(/^Team retro · /);
  await expect(board.locator('.topbar .meeting-name')).toHaveText('Team retro');
  await expect(alice.locator('.topbar .meeting-name')).toHaveText('Team retro');
  // Renamed by the host from Settings
  await admin.locator('#adjustTimers').click();
  await expect(admin.locator('#mName')).toHaveValue('Team retro');
  await admin.locator('#mName').fill('Sprint 42 retro');
  await admin.locator('#mSave').click();
  await expect(board.locator('.topbar .meeting-name')).toHaveText('Sprint 42 retro');

  // One topic, most wanted and longest discussed: it is named once in the highlights
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Only topic');
  await step(admin, 'Start voting');
  await alice.locator('.vote-arrow.up').tap();
  await expect(admin.locator('#voters')).toHaveText('1');
  await step(admin, 'Discuss the top topic');
  await admin.waitForTimeout(1200);
  await admin.locator('#endNow').click();
  await admin.locator('#confirmOk').click();
  const summary = await (await browser.newContext()).newPage();
  await summary.goto(`/summary/${meetingId}`);
  await expect(summary.getByRole('heading', { level: 1 })).toHaveText('Sprint 42 retro');
  await expect(summary.locator('#highlights')).toContainText('Most wanted');
  await expect(summary.locator('#highlights')).not.toContainText('Longest chat');
});

test('review: notes typed with no connection are kept, shown again, and saved when it is back', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Office move');
  await admin.locator('#todo .card').getByRole('button', { name: /^Notes: / }).click();
  await admin.context().setOffline(true);
  await admin.locator('#tNotes').fill('Decided: move in March');
  await admin.keyboard.press('Escape');
  await expect(admin.locator('.toast.error').last()).toContainText('not saved yet', { timeout: 15_000 });
  // Reopened, it shows what was typed, not the older saved text
  await admin.locator('#todo .card').getByRole('button', { name: /^Notes: / }).click();
  await expect(admin.locator('#tNotes')).toHaveValue('Decided: move in March');
  await admin.keyboard.press('Escape');
  await admin.context().setOffline(false);
  const board = await (await browser.newContext()).newPage();
  await board.goto(`/board/${meetingId}`);
  await expect(board.locator('#todo .card .notes')).toHaveText('Decided: move in March', { timeout: 40_000 });
});

test('review: when the server refuses a queued topic, every unsent title stays on screen', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await expect(alice.locator('#phaseLabel')).toHaveText('Collecting topics');
  // Thirteen sent at once; ten is the limit per person
  await alice.evaluate(() => {
    const input = document.getElementById('topicInput');
    const form = document.getElementById('createForm');
    for (let i = 1; i <= 13; i++) { input.value = `Idea ${i}`; form.requestSubmit(); }
  });
  await expect(admin.locator('#todo .card')).toHaveCount(10);
  await expect(alice.locator('#topicInput')).toHaveValue('Idea 11');
  await expect(alice.locator('#topicError')).toContainText('Not added: "Idea 12", "Idea 13"');
});

test('review: the host screen reader hears that the meeting is paused', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await admin.locator('#pauseResume').click();
  await expect(admin.locator('#liveStatus')).toContainText('(paused)');
});
