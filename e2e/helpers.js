const { test: base, expect, devices } = require('@playwright/test');

// Tests open several browser contexts (facilitator, board, phones). Playwright only closes the
// ones it created itself, so every test closes the rest when it finishes. Left open, their
// pages stay connected to the server and eventually run into its per-address connection cap.
const test = base.extend({
  closeContexts: [async ({ browser }, use) => {
    await use();
    await Promise.all(browser.contexts().map((context) => context.close().catch(() => {})));
  }, { auto: true }],
});

// Collects script errors and CSP violations from a page so tests can assert there were none.
function watch(page, problems) {
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });
  return page;
}

async function dismissHelp(page) {
  const gotIt = page.locator('#hClose');
  if (await gotIt.isVisible()) await gotIt.click();
}

// Creates a meeting through the API and returns pages for each role, already signed in.
async function openMeeting(browser, request, { participants = 1, problems = [] } = {}) {
  const response = await request.post('/api/create');
  expect(response.ok(), `creating a meeting failed with ${response.status()}`).toBeTruthy();
  const created = await response.json();
  const adminContext = await browser.newContext();
  await adminContext.addInitScript(([id, token]) => {
    localStorage.setItem(`adminToken:${id}`, token);
    localStorage.setItem('onboarded_admin_v2', '1');
  }, [created.meetingId, created.adminToken]);
  const admin = watch(await adminContext.newPage(), problems);
  await admin.goto(`/admin/${created.meetingId}`);
  // Signed in and showing the meeting
  await expect(admin.locator('body')).toHaveAttribute('data-role', 'facilitator');
  await expect(admin.locator('#nextHint')).not.toBeEmpty();

  const people = [];
  for (let i = 0; i < participants; i += 1) {
    const context = await browser.newContext({ ...devices['iPhone 13'] });
    const page = watch(await context.newPage(), problems);
    await page.goto(`/join/${created.meetingId}`);
    people.push(page);
  }
  return { ...created, admin, participants: people, problems };
}

async function addTopic(page, title) {
  await page.locator('#topicInput').fill(title);
  await page.locator('#submitBtn').click();
  await expect(page.locator('#list .item', { hasText: title })).toBeVisible();
}

// Presses the facilitator's big "next step" button, checking it offers what the test expects.
// Starting the discussion with no votes cast asks first; tests that do it on purpose say yes.
async function step(admin, label) {
  const button = admin.locator('#primaryAction');
  await expect(button).toHaveText(label);
  await expect(button).toBeEnabled();
  await button.click();
  if (/discuss the top topic/i.test(label)) {
    const confirm = admin.locator('#confirmText', { hasText: 'No one has voted yet' });
    if (await confirm.waitFor({ timeout: 400 }).then(() => true, () => false)) await admin.locator('#confirmOk').click();
  }
}

// Uses one of the manual controls kept under "More".
async function more(admin, selector) {
  await admin.locator('#moreMenu summary').click();
  await admin.locator(selector).click();
}

// Decodes a QR code from a screenshot of it and returns its text. This proves the code encodes
// the right thing and renders cleanly; it cannot prove a camera reads it from across a room.
async function scanQr(locator) {
  const jsQR = require('jsqr');
  const { PNG } = require('pngjs');
  const png = PNG.sync.read(await locator.screenshot());
  const result = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
  return result ? result.data : null;
}

module.exports = { test, watch, dismissHelp, openMeeting, addTopic, step, more, scanQr };
