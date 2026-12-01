const fs = require('fs');
const { expect } = require('@playwright/test');
const { test, openMeeting, addTopic, step } = require('./helpers');

test('participants can reword and withdraw their own topics while collecting', async ({ browser, request }) => {
  const { admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Standup tiem');
  await addTopic(bob, 'Bobs topic');

  const mine = alice.locator('#list .item', { hasText: 'Standup tiem' });
  await expect(mine.locator('.status-pill.yours')).toHaveText('You added this');
  // Other people's topics offer nothing to change
  const theirs = alice.locator('#list .item', { hasText: 'Bobs topic' });
  await expect(theirs.locator('.link-btn')).toHaveCount(0);
  await expect(theirs.locator('.status-pill.yours')).toHaveCount(0);

  await mine.getByRole('button', { name: /^Edit your topic/ }).tap();
  await expect(alice.locator('#editInput')).toBeFocused();
  await alice.locator('#editInput').fill('Standup time');
  // Someone else adding a topic meanwhile must not wipe what is being typed...
  await addTopic(bob, 'Another from Bob');
  await expect(alice.locator('#editInput')).toHaveValue('Standup time');
  // ...not even if Alice has tapped somewhere else in between
  await alice.locator('#editInput').blur();
  await addTopic(bob, 'A third from Bob');
  await expect(alice.locator('#list .item')).toHaveCount(4);
  await expect(alice.locator('#editInput')).toHaveValue('Standup time');
  await alice.locator('#editInput').focus();
  await alice.locator('#editInput').press('Enter');
  await expect(bob.locator('#list .item .item-title').first()).toHaveText('Standup time');
  const before = await bob.locator('#list .item').count();

  alice.once('dialog', (dialog) => dialog.accept());
  await alice.locator('#list .item', { hasText: 'Standup time' }).getByRole('button', { name: /^Delete your topic/ }).tap();
  await expect(bob.locator('#list .item')).toHaveCount(before - 1);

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
  await expect(admin.locator('#done .card .votes')).toHaveText('▲ 1');
  await expect(admin.locator('#done .card .spent')).toHaveText(/^\s*\d+ s$/);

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
  // The topic being discussed right now shows its time growing without anyone touching anything
  const live = summary.locator('ul .meta');
  await expect(live).toHaveText(/of discussion$/);
  const first = await live.textContent();
  await expect.poll(async () => live.textContent(), { timeout: 6000 }).not.toBe(first);

  await step(admin, 'Finish topic');
  admin.once('dialog', (dialog) => dialog.accept());
  await step(admin, 'End meeting');
  await expect(summary.locator('#live')).toBeHidden();
  await expect(summary.locator('h2')).toHaveText(['Discussed']);
  await expect(summary.locator('#totals')).toHaveText('2 topics, 2 discussed, 1 vote from 1 person.');

  // Participants are pointed at it when the meeting ends
  await expect(alice.locator('#summaryLink')).toBeVisible();
  await expect(alice.locator('#summaryLink')).toHaveAttribute('href', `/summary/${meetingId}`);

  // Copy gives plain text that reads well in an email or chat: no formatting marks
  await summary.locator('#copySummary').click();
  await expect(summary.locator('.toast.success')).toContainText('Summary copied');
  const plain = await summary.evaluate(() => navigator.clipboard.readText());
  expect(plain.split('\n')[0]).toBe(`Meeting summary: ${meetingId}`);
  expect(plain).toContain('2 topics, 2 discussed, 1 vote from 1 person.');
  expect(plain).toMatch(/\nDISCUSSED\n1\. Release cadence \(1 vote · \d+ s of discussion\)\n   Ship every two weeks\n   - Sam drafts the calendar\n2\. Office snacks \(0 votes/);
  expect(plain).not.toMatch(/[#*>\\]/);

  // Download is the same summary as a Markdown file, for wikis and notes apps
  const copied = await summary.evaluate(() => toMarkdown());
  expect(copied).toContain(`# Meeting summary: ${meetingId}`);
  expect(copied).toContain('## Discussed');
  expect(copied).toMatch(/1\. \*\*Release cadence\*\* \(1 vote · \d+ s of discussion\)/);
  // Notes sit in a quote block under their topic, line breaks kept, the leading dash not a list
  expect(copied).toContain('(1 vote · ');
  expect(copied).toMatch(/of discussion\)\n\n    > Ship every two weeks  \n    > \\- Sam drafts the calendar  \n\n/);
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

test('notes cannot turn a topic into a heading, start lists, or ping people in the export', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Plain topic');
  await admin.locator('#todo .card').getByRole('button', { name: /^Notes: / }).click();
  await admin.locator('#tNotes').fill('===\n---\n1. first\n+ plus\n> quote\nthanks @sam');
  await admin.locator('#topicForm button[type="submit"]').click();
  await expect(admin.locator('#topicOverlay')).toBeHidden();
  const summary = await admin.context().newPage();
  await summary.goto(`/summary/${meetingId}`);
  await expect(summary.locator('h2')).toHaveText(['Still to discuss']);
  const lines = (await summary.evaluate(() => toMarkdown())).split('\n');
  const notes = lines.filter((line) => line.startsWith('    > ')).map((line) => line.trimEnd());
  expect(notes).toEqual(['    > \\===', '    > \\---', '    > 1\\. first', '    > \\+ plus', '    > \\> quote', '    > thanks \\@sam']);
  // The title line is followed by a blank line, so the notes are never read as part of it
  const titleIndex = lines.findIndex((line) => line.startsWith('- **Plain topic**'));
  expect(lines[titleIndex + 1]).toBe('');
});

test('the topic dialog does not lose typed notes by accident, and closes if the topic disappears', async ({ browser, request }) => {
  const { admin, participants: [alice] } = await openMeeting(browser, request);
  const second = await admin.context().newPage();
  await second.goto(admin.url());
  await expect(second.locator('body')).toHaveAttribute('data-role', 'facilitator');
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Needs notes');
  const open = () => admin.locator('#todo .card').getByRole('button', { name: /^Notes: / });
  await open().click();
  await admin.locator('#tNotes').fill('Half a thought');

  // Escape asks first; saying no keeps the dialog and the text
  admin.once('dialog', (dialog) => { expect(dialog.message()).toContain('Discard'); dialog.dismiss(); });
  await admin.keyboard.press('Escape');
  await expect(admin.locator('#topicOverlay')).toBeVisible();
  await expect(admin.locator('#tNotes')).toHaveValue('Half a thought');

  // The topic is deleted on another facilitator device meanwhile
  second.once('dialog', (dialog) => dialog.accept());
  await second.locator('#todo .card').getByRole('button', { name: /^Delete: / }).click();
  await expect(admin.locator('#topicOverlay')).toBeHidden();
  await expect(admin.locator('.toast.error')).toContainText('That topic was deleted');

  // With nothing typed, Escape just closes and focus returns to the button that opened it
  await addTopic(alice, 'Another');
  await open().click();
  await admin.keyboard.press('Escape');
  await expect(admin.locator('#topicOverlay')).toBeHidden();
  await expect(open()).toBeFocused();
});

test('a topic that has been voted on can no longer be changed by its author in a second round', async ({ browser, request }) => {
  const { admin, participants: [alice, bob] } = await openMeeting(browser, request, { participants: 2 });
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Alices topic');
  await step(admin, 'Start voting');
  await bob.locator('.vote-arrow.up').tap();
  await expect(bob.locator('#remaining')).toHaveText('2');
  // The facilitator goes back to collecting more topics
  await admin.locator('#moreMenu summary').click();
  await admin.locator('#startCreate').click();
  await expect(alice.locator('#createCard')).toBeVisible();
  const mine = alice.locator('#list .item', { hasText: 'Alices topic' });
  alice.once('dialog', (dialog) => dialog.accept());
  await mine.getByRole('button', { name: /^Delete your topic/ }).tap();
  await expect(alice.locator('.toast.error')).toContainText('already been voted on');
  await expect(bob.locator('#list .item')).toHaveCount(1);
});
