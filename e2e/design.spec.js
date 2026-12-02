// Behaviour of the design system itself: themes, printing, keyboard focus, crowded screens.
const { expect, devices } = require('@playwright/test');
const { test, openMeeting, addTopic, step } = require('./helpers');

test('the theme switch follows the device until someone chooses, and can go back to following it', async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: 'light' });
  const page = await context.newPage();
  await page.goto('/');
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const light = await background();
  const toggle = page.locator('#themeToggle');
  await expect(toggle).toHaveAttribute('aria-label', 'Switch to dark theme');

  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(toggle).toHaveAttribute('aria-label', 'Switch to light theme');
  expect(await background()).not.toBe(light);
  // Another tab of the site follows the choice without a reload
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.locator('html')).toHaveAttribute('data-theme', 'dark');
  await other.locator('#themeToggle').click();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/);

  // Back on what the device asks for, nothing is saved: the page follows the device again
  expect(await page.evaluate(() => localStorage.getItem('cafeLeanTheme'))).toBeNull();
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await background()).not.toBe(light);
  await expect(toggle).toHaveAttribute('aria-label', 'Switch to light theme'); // the label kept up with the device
});

test('the summary prints dark text on white even when the screen is dark', async ({ browser, request }) => {
  const { meetingId, admin, participants: [alice] } = await openMeeting(browser, request);
  await step(admin, 'Start collecting topics');
  await addTopic(alice, 'Printed topic');
  for (const setting of [{ colorScheme: 'dark' }, { colorScheme: 'light', saved: 'dark' }]) {
    const context = await browser.newContext({ colorScheme: setting.colorScheme });
    if (setting.saved) await context.addInitScript((theme) => localStorage.setItem('cafeLeanTheme', theme), setting.saved);
    const summary = await context.newPage();
    await summary.goto(`/summary/${meetingId}`);
    await expect(summary.locator('.summary-list .topic')).toHaveText('Printed topic');
    await summary.emulateMedia({ media: 'print' });
    const colours = await summary.evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.querySelector('.summary-list .topic')).color]);
    expect(colours).toEqual(['rgb(255, 255, 255)', 'rgb(0, 0, 0)']);
  }
});

test('keyboard focus is never lost or hidden on the participant screen', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request, { participants: 0 });
  const context = await browser.newContext({ viewport: { width: 360, height: 640 } });
  const page = await context.newPage();
  await page.goto(admin.url().replace('/admin/', '/join/'));
  await step(admin, 'Start collecting topics');
  for (let i = 1; i <= 8; i += 1) await addTopic(page, `Topic ${i} with a fairly long title that wraps onto a second line`);
  await step(admin, 'Start voting');

  // (adding a topic glides the page to it: let the last glide finish before walking the focus)
  await expect.poll(async () => {
    const before = await page.evaluate(() => window.scrollY);
    await page.waitForTimeout(250);
    return (await page.evaluate(() => window.scrollY)) === before;
  }).toBe(true);
  // Tabbing backwards up a scrolled list never leaves the focused button under the sticky bar
  await page.locator('#list .item').last().locator('.vote-arrow.up').focus();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press('Shift+Tab');
    const position = await page.evaluate(() => {
      const bar = document.querySelector('.statusbar').getBoundingClientRect();
      const focused = document.activeElement.getBoundingClientRect();
      return { inList: !!document.activeElement.closest('#list'), clear: focused.top >= bar.bottom - 1 };
    });
    expect(position, `focus after ${i + 1} steps back`).toEqual({ inList: true, clear: true });
  }

  // Spending the last vote with the keyboard: the + is disabled, focus moves to the − beside it
  const first = page.locator('#list .item').first();
  await first.locator('.vote-arrow.up').focus();
  for (let i = 0; i < 3; i += 1) await page.keyboard.press('Enter');
  await expect(page.locator('#remaining')).toHaveText('0');
  await expect(first.locator('.vote-arrow.down')).toBeFocused();

  // The help dialog keeps Tab inside and gives focus back
  await page.locator('#helpBtn').click();
  await expect(page.locator('#hClose')).toBeFocused();
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement.closest('#helpOverlay'))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('#helpOverlay')).toBeHidden();
  await expect(page.locator('#helpBtn')).toBeFocused();
});

test('a very long topic title does not let the status bar take over a phone screen', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request, { participants: 0 });
  const page = await (await browser.newContext({ viewport: { width: 360, height: 640 } })).newPage();
  await page.goto(admin.url().replace('/admin/', '/join/'));
  await step(admin, 'Start collecting topics');
  await addTopic(page, 'Long '.repeat(39).trim());
  await step(admin, 'Start voting');
  await step(admin, 'Discuss the top topic');
  await expect(page.locator('#phaseBanner')).toContainText('Discussing: Long');
  const bar = await page.locator('.statusbar').boundingBox();
  expect(bar.height).toBeLessThan(640 * 0.3);
  // The whole title is still readable in the list
  await expect(page.locator('#list .item .topic-title')).toHaveText('Long '.repeat(39).trim());
});

test('Escape closes the More menu and keeps keyboard focus somewhere visible', async ({ browser, request }) => {
  const { admin } = await openMeeting(browser, request);
  await admin.locator('#moreMenu summary').focus();
  await admin.keyboard.press('Enter');
  await admin.keyboard.press('Tab');
  await expect(admin.locator('#startCreate')).toBeFocused();
  await admin.keyboard.press('Escape');
  await expect(admin.locator('#startCreate')).toBeHidden();
  await expect(admin.locator('#moreMenu summary')).toBeFocused();
});

test('a board with many topics keeps how-to-join on screen and uses the width', async ({ browser, request }) => {
  const { meetingId, admin } = await openMeeting(browser, request, { participants: 0 });
  await step(admin, 'Start collecting topics');
  await admin.evaluate(async () => {
    for (let i = 1; i <= 36; i += 1) await new Promise((resolve) => socket.emit('submit_topic', { meetingId: CafeLean.meetingId, title: `Topic number ${i}` }, resolve));
  });
  const board = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
  await board.goto(`/board/${meetingId}`);
  await expect(board.locator('#todo .card')).toHaveCount(36);
  await expect(board.locator('#joinPanel')).toBeInViewport({ ratio: 1 });
  // To discuss flows into more than one column of cards
  const lefts = await board.locator('#todo .card').evaluateAll((cards) => [...new Set(cards.map((c) => Math.round(c.getBoundingClientRect().left)))]);
  expect(lefts.length).toBeGreaterThanOrEqual(2);
  const overflow = await board.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('touch targets are at least 44px on a phone', async ({ browser, request }) => {
  const created = await (await request.post('/api/create')).json();
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  await context.addInitScript(([id, token]) => { localStorage.setItem(`adminToken:${id}`, token); localStorage.setItem('onboarded_admin_v2', '1'); }, [created.meetingId, created.adminToken]);
  const admin = await context.newPage();
  await admin.goto(`/admin/${created.meetingId}`);
  await expect(admin.locator('body')).toHaveAttribute('data-role', 'facilitator');
  await admin.locator('#addTopicInput').fill('A topic');
  await admin.locator('#addTopicForm button').tap();
  await expect(admin.locator('#todo .card')).toHaveCount(1);
  const small = await admin.evaluate(() => Array.from(document.querySelectorAll('button, a.btn, summary.btn, a.brand'))
    .filter((node) => node.offsetParent !== null)
    .map((node) => ({ name: (node.getAttribute('aria-label') || node.textContent).trim().slice(0, 30), height: Math.round(node.getBoundingClientRect().height) }))
    .filter((item) => item.height < 44));
  expect(small).toEqual([]);
});
