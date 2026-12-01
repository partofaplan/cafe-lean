const fs = require('fs');
const { expect } = require('@playwright/test');
const { test, openMeeting, addTopic, step } = require('./helpers');

test('participants can reword and withdraw their own topics while collecting', async ({ browser, request }) => {
  const { admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Standup tiem');
  await addTopic(bob, 'Bobs topic');

  const mine = alice.locator('#list .item', { hasText: 'Standup tiem' });
  await expect(mine.locator('.status-pill.yours')).toHaveText('Yours');
  // Other people's topics offer nothing to change
  const theirs = alice.locator('#list .item', { hasText: 'Bobs topic' });
  await expect(theirs.locator('.link-btn')).toHaveCount(0);
  await expect(theirs.locator('.status-pill.yours')).toHaveCount(0);

  await mine.getByRole('button', { name: /^Edit your topic/ }).tap();
  await expect(alice.locator('#editInput')).toBeFocused();
  await alice.locator('#editInput').fill('Standup time');
  // Someone else adding a topic meanwhile must not wipe what is being typed
  await addTopic(bob, 'Another from Bob');
  await expect(alice.locator('#editInput')).toHaveValue('Standup time');
  await alice.locator('#editInput').press('Enter');
  await expect(bob.locator('#list .item .item-title')).toHaveText(['Standup time', 'Bobs topic', 'Another from Bob']);

  alice.once('dialog', (dialog) => dialog.accept());
  await alice.locator('#list .item', { hasText: 'Standup time' }).getByRole('button', { name: /^Delete your topic/ }).tap();
  await expect(bob.locator('#list .item')).toHaveCount(2);

  // Once voting starts, wording is fixed for participants
  await step(admin, 'Start voting');
  await expect(bob.locator('.link-btn')).toHaveCount(0);
  await expect(bob.locator('#list .item', { hasText: 'Bobs topic' }).locator('.status-pill.yours')).toBeVisible();
});

test('facilitator notes, time spent and the summary with Markdown export', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  await admin.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Release *cadence* [draft]');
  await addTopic(alice, 'Office snacks');
  await step(admin, 'Start voting');
  await alice.locator('#list .item', { hasText: 'Release' }).locator('.vote-arrow.up').tap();
  await expect(alice.locator('#remaining')).toHaveText('2');
  await step(admin, 'Discuss the top topic');

  // Notes on the topic under discussion
  const card = admin.locator('#doing .card');
  await card.getByRole('button', { name: /^Notes: / }).click();
  await expect(admin.locator('#tNotes')).toBeFocused();
  await admin.locator('#tTitle').fill('Release cadence');
  await admin.locator('#tNotes').fill('Ship every two weeks\n- Sam drafts the calendar');
  await admin.locator('#topicForm button[type="submit"]').click();
  await expect(admin.locator('#topicOverlay')).toBeHidden();
  await expect(card.locator('.title')).toHaveText('Release cadence');
  await expect(card.locator('.notes')).toHaveText('Ship every two weeks\n- Sam drafts the calendar');
  await expect(alice.locator('#list .item', { hasText: 'Release cadence' }).locator('.item-notes')).toContainText('Sam drafts the calendar');

  await admin.waitForTimeout(1200);
  await step(admin, 'Next topic');
  await expect(admin.locator('#done .card .votes')).toHaveText(/^▲ 1 · \d+ s$/);

  // The summary is live while the meeting runs
  const summaryPromise = admin.context().waitForEvent('page');
  await admin.locator('#moreMenu summary').click();
  await admin.locator('#summaryLink').click();
  const summary = await summaryPromise;
  await expect(summary).toHaveURL(new RegExp(`/summary/${meetingId}$`));
  await expect(summary.locator('#live')).toBeVisible();
  await expect(summary.locator('h2')).toHaveText(['Discussed', 'Being discussed']);
  await expect(summary.locator('ol .topic')).toHaveText(['Release cadence']);
  await expect(summary.locator('ol .notes')).toHaveText('Ship every two weeks\n- Sam drafts the calendar');
  await expect(summary.locator('ol .meta')).toHaveText(/^1 vote · \d+ s of discussion$/);

  await step(admin, 'Finish topic');
  admin.once('dialog', (dialog) => dialog.accept());
  await step(admin, 'End meeting');
  await expect(summary.locator('#live')).toBeHidden();
  await expect(summary.locator('h2')).toHaveText(['Discussed']);
  await expect(summary.locator('#totals')).toHaveText('2 topics, 2 discussed, 1 vote from 1 person.');

  // Participants are pointed at it when the meeting ends
  await expect(alice.locator('#summaryLink')).toBeVisible();
  await expect(alice.locator('#summaryLink')).toHaveAttribute('href', `/summary/${meetingId}`);

  // Markdown: copy and download carry the same text
  await summary.locator('#copyMd').click();
  await expect(summary.locator('.toast.success')).toContainText('Summary copied');
  const copied = await summary.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(`# Lean Coffee summary: ${meetingId}`);
  expect(copied).toContain('## Discussed');
  expect(copied).toMatch(/1\. \*\*Release cadence\*\* \(1 vote · \d+ s of discussion\)/);
  expect(copied).toContain('    Ship every two weeks\n    - Sam drafts the calendar');
  expect(copied).toMatch(/2\. \*\*Office snacks\*\* \(0 votes/);
  const downloadPromise = summary.waitForEvent('download');
  await summary.locator('#downloadMd').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(`lean-coffee-${meetingId}.md`);
  expect(fs.readFileSync(await download.path(), 'utf8')).toBe(copied);
});

test('text from participants cannot inject formatting into the exported summary', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, '# Big [link](http://evil.example) <b>x</b> `code`');
  const summary = await admin.context().newPage();
  await summary.goto(`/summary/${meetingId}`);
  await expect(summary.locator('.topic')).toHaveText('# Big [link](http://evil.example) <b>x</b> `code`');
  expect(await summary.locator('.topic b, .topic a').count()).toBe(0);
  const markdown = await summary.evaluate(() => toMarkdown());
  expect(markdown).toContain('- **\\# Big \\[link\\](http://evil.example) \\<b\\>x\\</b\\> \\`code\\`**');
});
