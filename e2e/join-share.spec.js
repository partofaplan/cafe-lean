const { expect, devices } = require('@playwright/test');
const { test, openMeeting, addTopic, step, scanQr } = require('./helpers');

test.describe('landing page', () => {
  test('joining by code: forgiving input, clear errors, no browser pop-ups', async ({ page, request }) => {
    const { meetingId } = await (await request.post('/api/create')).json();
    page.on('dialog', () => { throw new Error('the landing page must not use browser dialogs'); });
    await page.goto('/');
    await expect(page.locator('#joinCode')).toBeFocused();

    await page.locator('#joinBtn').click();
    await expect(page.locator('#joinError')).toHaveText('Enter the meeting code you were given.');
    await page.locator('#joinCode').fill('ab');
    await page.locator('#joinCode').press('Enter');
    await expect(page.locator('#joinError')).toContainText('4 to 12 letters or numbers');
    await page.locator('#joinCode').fill('nope-99');
    await page.locator('#joinCode').press('Enter');
    await expect(page.locator('#joinError')).toContainText('There is no meeting with the code NOPE99');
    await expect(page).toHaveURL(/\/$/);

    // Lower case, spaces and dashes are all fine
    const sloppy = ` ${meetingId.slice(0, 3).toLowerCase()}-${meetingId.slice(3).toLowerCase()} `;
    await page.locator('#joinCode').fill(sloppy);
    await page.locator('#joinCode').press('Enter');
    await expect(page).toHaveURL(new RegExp(`/join/${meetingId}$`));
  });

  test('a link to a meeting that does not exist explains itself and offers the join form', async ({ page }) => {
    await page.goto('/join/nope99');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('#notice')).toContainText('could not find a meeting with the code NOPE99');
    await expect(page.locator('#joinCode')).toHaveValue('NOPE99');
    await expect(page.locator('#joinCode')).toBeFocused();
    await page.goto('/?missing=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E');
    await expect(page.locator('#notice')).toBeVisible();
    expect(await page.locator('#notice img').count()).toBe(0);
  });

  test('starting with your own code, and being told when it is taken', async ({ page, request }) => {
    const code = `OWN${Date.now().toString(36).slice(-5)}`.toUpperCase();
    await request.post('/api/create-with-id', { data: { meetingId: 'TAKEN88' } });
    await page.goto('/');
    await page.locator('#customDetails summary').click();
    await page.locator('#customCode').fill('abc');
    await page.locator('#customBtn').click();
    await expect(page.locator('#startError')).toContainText('4 to 12 letters or numbers');
    await page.locator('#customCode').fill('taken88');
    await page.locator('#customBtn').click();
    await expect(page.locator('#startError')).toContainText('TAKEN88 is already in use');
    await expect(page).toHaveURL(/\/$/);
    await page.locator('#customCode').fill(code.toLowerCase());
    await page.locator('#customBtn').click();
    await expect(page).toHaveURL(new RegExp(`/setup/${code}$`));
  });
});

test.describe('sharing', () => {
  test('the board shows a scannable code and the address, large until voting starts', async ({ browser, request }) => {
    const { meetingId, admin, participants: [person] } = await openMeeting(browser, request);
    const board = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
    await board.goto(`/board/${meetingId}`);
    const joinUrl = new URL(`/join/${meetingId}`, board.url()).href;

    await expect(board.locator('#joinUrl')).toHaveText(joinUrl.replace(/^https?:\/\//, ''));
    await expect(board.locator('#joinCode')).toHaveText(meetingId);
    expect(await scanQr(board.locator('#joinQr'))).toBe(joinUrl);
    const bigWidth = (await board.locator('#joinQr').boundingBox()).width;
    expect(bigWidth).toBeGreaterThan(250);

    // Someone who scans it really lands in the meeting
    const scanner = await (await browser.newContext({ ...devices['iPhone 13'] })).newPage();
    await scanner.goto(await scanQr(board.locator('#joinQr')));
    await expect(scanner.locator('#code')).toHaveText(meetingId);

    // Once the meeting moves on, the code stays available but stops dominating the screen
    await step(admin, 'Start collecting topics');
    await addTopic(person, 'A topic');
    await step(admin, 'Start voting');
    await expect.poll(async () => (await board.locator('#joinQr').boundingBox()).width).toBeLessThan(140);
    expect(await scanQr(board.locator('#joinPanel'))).toBe(joinUrl);
  });

  test('the facilitator can show the join code full size from their screen', async ({ browser, request }) => {
    const { meetingId, admin } = await openMeeting(browser, request);
    await admin.locator('#showQr').click();
    const joinUrl = new URL(`/join/${meetingId}`, admin.url()).href;
    expect(await scanQr(admin.locator('#joinQr'))).toBe(joinUrl);
    await admin.keyboard.press('Escape');
    await expect(admin.locator('#qrOverlay')).toBeHidden();
  });

  test('setup offers a code to move the facilitator role to a phone, without sending the key anywhere', async ({ browser, request }) => {
    const { meetingId, adminToken, admin } = await openMeeting(browser, request);
    const setup = await admin.context().newPage();
    const urls = [];
    setup.on('request', (r) => urls.push(r.url()));
    await setup.goto(`/setup/${meetingId}`);
    await expect(setup.locator('#adminQr')).toBeHidden();
    await setup.locator('#showAdminQr').click();
    const link = await scanQr(setup.locator('#adminQr'));
    expect(link).toBe(`${new URL(setup.url()).origin}/admin/${meetingId}#k=${adminToken}`);
    expect(urls.filter((u) => u.includes(adminToken))).toEqual([]);

    const phoneContext = await browser.newContext({ ...devices['iPhone 13'] });
    await phoneContext.addInitScript(() => localStorage.setItem('onboarded_admin_v2', '1'));
    const phone = await phoneContext.newPage();
    await phone.goto(link);
    await expect(phone.locator('#viewOnly')).toBeHidden();
    await expect(phone.locator('#primaryAction')).toBeVisible();

    await setup.locator('#showAdminQr').click();
    await expect(setup.locator('#adminQr')).toBeHidden();
  });
});
