// Automated accessibility checks (axe-core) on every screen, in both themes; the participant and
// facilitator screens are also checked at phone size.
// They catch contrast, labelling and structure problems; they do not replace trying the app
// with a keyboard and a screen reader.
const { expect, devices } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { test, watch, addTopic, step } = require('./helpers');

async function check(page, name) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const problems = results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}\n    ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join('\n    ')}`);
  expect(problems, `accessibility problems on ${name}`).toEqual([]);
  // "Incomplete" means axe could not decide. Most are contrast it cannot measure (text over
  // a picture, mid-transition); misuse of ARIA attributes is never acceptable, so that is checked.
  const undecided = results.incomplete.filter((r) => r.id.startsWith('aria-')).map((r) => `${r.id}: ${r.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`);
  expect(undecided, `unresolved ARIA checks on ${name}`).toEqual([]);
}

for (const colorScheme of ['light', 'dark']) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test('landing page, including errors', async ({ page }) => {
      await page.goto('/?missing=NOPE99');
      await page.locator('#joinCode').fill('zz');
      await page.locator('#joinBtn').click();
      await expect(page.locator('#joinError')).not.toBeEmpty();
      await page.locator('#customDetails summary').click();
      await check(page, 'landing');
    });

    test('every meeting screen at each step', async ({ browser, request }) => {
      test.setTimeout(90_000);
      const created = await (await request.post('/api/create')).json();
      const id = created.meetingId;
      const problems = []; // script errors and anything the Content-Security-Policy blocked
      const context = await browser.newContext({ colorScheme });
      await context.addInitScript(([mid, token]) => { localStorage.setItem(`adminToken:${mid}`, token); localStorage.setItem('onboarded_admin_v2', '1'); }, [id, created.adminToken]);
      const admin = watch(await context.newPage(), problems);
      await admin.goto(`/admin/${id}`);
      await expect(admin.locator('body')).toHaveAttribute('data-role', 'facilitator');
      const setup = await context.newPage();
      await setup.goto(`/setup/${id}`);
      await setup.locator('#settingsDetails summary').click(); // timers and votes are folded away by default
      const board = await (await browser.newContext({ colorScheme, viewport: { width: 1600, height: 900 } })).newPage();
      await board.goto(`/board/${id}`);
      const phone = watch(await (await browser.newContext({ ...devices['iPhone 13'], colorScheme })).newPage(), problems);
      await phone.goto(`/join/${id}`);
      // The facilitator running the meeting from a phone
      const adminPhoneContext = await browser.newContext({ ...devices['iPhone 13'], colorScheme });
      await adminPhoneContext.addInitScript(([mid, token]) => { localStorage.setItem(`adminToken:${mid}`, token); localStorage.setItem('onboarded_admin_v2', '1'); }, [id, created.adminToken]);
      const adminPhone = watch(await adminPhoneContext.newPage(), problems);
      await adminPhone.goto(`/admin/${id}`);
      await expect(adminPhone.locator('body')).toHaveAttribute('data-role', 'facilitator');
      const viewer = await (await browser.newContext({ colorScheme })).newPage();
      await viewer.addInitScript(() => localStorage.setItem('onboarded_admin_v2', '1'));
      await viewer.goto(`/admin/${id}`);
      await expect(viewer.locator('#viewOnly')).toBeVisible();

      await expect(phone.locator('#phaseBanner')).toContainText('You are in');
      await check(setup, 'setup');
      await check(admin, 'facilitator, before start');
      await check(board, 'board, inviting');
      await check(phone, 'participant, waiting');
      await check(viewer, 'facilitator screen, view only');
      await check(adminPhone, 'facilitator on a phone, before start');

      await step(admin, 'Start collecting topics');
      await addTopic(phone, 'Should standup move to 10am?');
      await addTopic(phone, 'Flaky builds');
      await phone.locator('#list .item').first().getByRole('button', { name: /^Edit your topic/ }).tap();
      await check(phone, 'participant, collecting and editing');
      await phone.locator('#editInput').press('Escape');
      await check(board, 'board, collecting');
      // A message on screen (they use their own colours)
      // (earlier ones are removed first: one caught half-faded would fail on contrast for no real reason)
      for (const kind of ['success', 'error', 'info']) {
        await phone.evaluate((type) => { document.querySelectorAll('.toast').forEach((node) => node.remove()); toast('Something happened', type, 20_000); }, kind);
        await expect(phone.locator(`.toast.${kind}`)).toBeVisible();
        await phone.waitForTimeout(400);
        await check(phone, `participant, with a ${kind} message`);
      }
      await phone.evaluate(() => document.querySelectorAll('.toast').forEach((node) => node.remove()));

      await step(admin, 'Start voting');
      await phone.locator('.vote-arrow.up').first().tap();
      await expect(phone.locator('#remaining')).toHaveText('2');
      await check(phone, 'participant, voting');
      await check(admin, 'facilitator, voting');
      await check(adminPhone, 'facilitator on a phone, voting');

      await step(admin, 'Discuss the top topic');
      await admin.locator('#doing .card').getByRole('button', { name: /^Notes: / }).click();
      await admin.locator('#tNotes').fill('Decided to try it for two weeks');
      await check(admin, 'facilitator, notes dialog');
      await admin.locator('#topicForm button[type="submit"]').click(); // Done
      await admin.locator('#adjustTimers').click();
      await check(admin, 'facilitator, settings dialog');
      await admin.keyboard.press('Escape');
      await admin.locator('#moreMenu summary').click();
      await check(admin, 'facilitator, more menu');
      await admin.locator('#moreMenu summary').click();
      await admin.locator('#showQr').click();
      await check(admin, 'facilitator, join code dialog');
      await admin.keyboard.press('Escape');

      // Time runs out: the question for the room
      await admin.evaluate(() => new Promise((resolve) => socket.emit('start_phase', { phase: 'discuss', topicId: state.currentTopicId, minutes: 0.04 }, resolve)));
      await expect(phone.locator('#continueCard')).toBeVisible({ timeout: 10_000 });
      await phone.getByRole('button', { name: /Keep going/ }).tap();
      await expect(phone.getByRole('button', { name: /Keep going/ })).toHaveAttribute('aria-pressed', 'true');
      await phone.waitForTimeout(400); // let the colour transition finish before measuring contrast
      await check(phone, 'participant, time is up');
      await check(admin, 'facilitator, time is up');
      await check(board, 'board, time is up');
      await phone.locator('#helpBtn').tap();
      await check(phone, 'participant, help dialog');
      await phone.locator('#hClose').tap();

      await admin.locator('#moreMenu summary').click();
      await admin.locator('#endMeeting').click();
      await admin.locator('#confirmOk').click();
      await expect(phone.locator('#summaryLink')).toBeVisible();
      await check(phone, 'participant, ended');
      await check(board, 'board, ended');
      const summary = await context.newPage();
      await summary.goto(`/summary/${id}`);
      await expect(summary.locator('.summary-list').first()).toBeVisible();
      await check(summary, 'summary');

      // No connection: the bar that says so
      await phone.context().setOffline(true);
      await phone.evaluate(() => socket.io.engine.close());
      await expect(phone.locator('#offlineBar')).toBeVisible({ timeout: 15_000 });
      await check(phone, 'participant, offline');
      expect(problems.filter((p) => !/ERR_INTERNET_DISCONNECTED|WebSocket|Failed to load resource/.test(p))).toEqual([]);
    });

    // The switch on the page uses its own block of the stylesheet (not the one for devices that
    // ask for dark), so it is checked as well: here the device asks for the opposite theme.
    test('the theme chosen with the switch, against the device setting', async ({ browser, request }) => {
      const chosen = colorScheme === 'dark' ? 'light' : 'dark';
      const created = await (await request.post('/api/create')).json();
      const context = await browser.newContext({ colorScheme });
      await context.addInitScript(([mid, token, theme]) => {
        localStorage.setItem(`adminToken:${mid}`, token); localStorage.setItem('onboarded_admin_v2', '1'); localStorage.setItem('cafeLeanTheme', theme);
      }, [created.meetingId, created.adminToken, chosen]);
      const admin = await context.newPage();
      await admin.goto(`/admin/${created.meetingId}`);
      await expect(admin.locator('html')).toHaveAttribute('data-theme', chosen);
      await expect(admin.locator('body')).toHaveAttribute('data-role', 'facilitator');
      const person = await context.newPage();
      await person.goto(`/join/${created.meetingId}`);
      await step(admin, 'Start collecting topics');
      await addTopic(person, 'A topic');
      await step(admin, 'Start voting');
      await person.locator('.vote-arrow.up').first().click();
      await expect(person.locator('#remaining')).toHaveText('2');
      await person.waitForTimeout(400);
      await check(person, `participant, ${chosen} chosen on a ${colorScheme} device`);
      await check(admin, `facilitator, ${chosen} chosen on a ${colorScheme} device`);
    });
  });
}
