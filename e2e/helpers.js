const { expect, devices } = require('@playwright/test');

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
  const created = await (await request.post('/api/create')).json();
  const adminContext = await browser.newContext();
  await adminContext.addInitScript(([id, token]) => {
    localStorage.setItem(`adminToken:${id}`, token);
    localStorage.setItem('onboarded_admin_v1', '1');
  }, [created.meetingId, created.adminToken]);
  const admin = watch(await adminContext.newPage(), problems);
  await admin.goto(`/admin/${created.meetingId}`);
  await expect(admin.locator('#viewOnly')).toBeHidden();

  const people = [];
  for (let i = 0; i < participants; i += 1) {
    const context = await browser.newContext({ ...devices['iPhone 13'] });
    await context.addInitScript(() => localStorage.setItem('onboarded_join_v1', '1'));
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

module.exports = { watch, dismissHelp, openMeeting, addTopic };
