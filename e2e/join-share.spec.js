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
    await expect(page.locator('#joinCode')).toHaveAttribute('aria-invalid', 'true');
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

  test('pasting the whole invitation link works as well as typing the code', async ({ page, request }) => {
    const { meetingId } = await (await request.post('/api/create')).json();
    for (const pasted of [
      `https://cafe.example.com/join/${meetingId}`,
      `cafe.example.com/join/${meetingId.toLowerCase()}/`,
      `http://localhost:3000/board/${meetingId}?x=1`,
      `x.io/${meetingId}`,
    ]) {
      await page.goto('/');
      await page.locator('#joinCode').fill(pasted);
      await expect(page.locator('#joinCode')).toHaveValue(pasted); // nothing is cut off
      await page.locator('#joinCode').press('Enter');
      await expect(page, pasted).toHaveURL(new RegExp(`/join/${meetingId}$`));
    }
    await page.goto('/');
    await page.locator('#joinCode').fill('https://cafe.example.com/join/NOPE99');
    await page.locator('#joinCode').press('Enter');
    await expect(page.locator('#joinError')).toContainText('There is no meeting with the code NOPE99');
  });

  test('slow page loads cannot be double-pressed into several meetings', async ({ page }) => {
    let creates = 0;
    page.on('request', (r) => { if (r.url().includes('/api/create')) creates += 1; });
    await page.route('**/setup/**', async (route) => { await new Promise((r) => setTimeout(r, 600)); await route.continue(); });
    await page.goto('/');
    const start = page.locator('#startBtn');
    await start.click();
    for (let i = 0; i < 6; i += 1) await start.click({ force: true, timeout: 500 }).catch(() => {});
    await expect(page).toHaveURL(/\/setup\/[A-Z0-9]{6}$/);
    expect(creates).toBe(1);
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
    // Anything but letters and numbers never makes it into the box
    await page.locator('#customCode').pressSequentially('a-b c!');
    await expect(page.locator('#customCode')).toHaveValue('ABC');
    await page.locator('#customBtn').click();
    await expect(page.locator('#startError')).toHaveText('Add 1 more.');
    await expect(page.locator('#customCode')).toHaveAttribute('aria-invalid', 'true');
    await page.locator('#customCode').pressSequentially('d');
    await expect(page.locator('#startError')).toHaveText('');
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
  test('the board shows a scannable code and the address: large while the room is empty-handed, a strip once there are topics', async ({ browser, request }) => {
    const { meetingId, admin, participants: [person] } = await openMeeting(browser, request);
    const board = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
    await board.goto(`/board/${meetingId}`);
    const joinUrl = new URL(`/join/${meetingId}`, board.url()).href;

    await expect(board.locator('#joinUrl')).toHaveText(joinUrl.replace(/^https?:\/\//, ''));
    await expect(board.locator('#joinCode')).toHaveText(meetingId);
    expect(await scanQr(board.locator('#joinQr'))).toBe(joinUrl);
    expect((await board.locator('#joinQr').boundingBox()).width).toBeGreaterThan(250);
    // The test server is reached as 127.0.0.1, which phones could not use: the board says so
    await expect(board.locator('#joinLocal')).toBeVisible();

    // Someone who scans it really lands in the meeting
    const scanner = await (await browser.newContext({ ...devices['iPhone 13'] })).newPage();
    await scanner.goto(await scanQr(board.locator('#joinQr')));
    await expect(scanner.locator('#code')).toHaveText(meetingId);

    // Still large while people are only being asked to add topics...
    await step(admin, 'Start collecting topics');
    expect((await board.locator('#joinQr').boundingBox()).width).toBeGreaterThan(250);
    // ...and out of the way as soon as there is something to read
    await addTopic(person, 'A topic');
    await expect.poll(async () => (await board.locator('#joinQr').boundingBox()).width).toBeLessThan(160);
    expect(await scanQr(board.locator('#joinPanel'))).toBe(joinUrl);
    for (let i = 0; i < 9; i += 1) await addTopic(person, `Topic number ${i + 2}`);
    await expect(board.locator('#todo .card')).toHaveCount(10);
    await expect(board.locator('#todo .card').last()).toBeInViewport();

    // Gone when the meeting is over
    await admin.locator('#endNow').click();
    await admin.locator('#confirmOk').click();
    await expect(board.locator('#joinPanel')).toBeHidden();
  });

  test('if the QR script cannot load, the screens say so and still show the address', async ({ browser, request }) => {
    const { meetingId } = await (await request.post('/api/create')).json();
    const context = await browser.newContext();
    await context.route('**/vendor/qrcode.js', (route) => route.abort());
    const board = await context.newPage();
    await board.goto(`/board/${meetingId}`);
    await expect(board.locator('#joinQr')).toContainText('could not be loaded');
    const box = await board.locator('#joinQr').boundingBox();
    expect(box.height).toBeGreaterThan(20);
    await expect(board.locator('#joinUrl')).toContainText(`/join/${meetingId}`);
  });

  test('the facilitator can show the join code full size from their screen', async ({ browser, request }) => {
    const { meetingId, admin } = await openMeeting(browser, request);
    await admin.locator('#showQr').click();
    const joinUrl = new URL(`/join/${meetingId}`, admin.url()).href;
    expect(await scanQr(admin.locator('#joinQr'))).toBe(joinUrl);
    // The code itself, in type large enough to read out and type in
    await expect(admin.locator('#joinCodeBig')).toHaveText(meetingId);
    expect(parseFloat(await admin.locator('#joinCodeBig').evaluate((el) => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(44);
    await admin.keyboard.press('Escape');
    await expect(admin.locator('#qrOverlay')).toBeHidden();
    // Once the meeting is over there is nobody left to invite
    await admin.locator('#endNow').click();
    await admin.locator('#confirmOk').click();
    await expect(admin.locator('#showQr')).toBeHidden();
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

    // It is a secret: it never stays on screen when attention moves elsewhere
    await setup.locator('#showAdminQr').click();
    await expect(setup.locator('#adminQr')).toBeVisible();
    await expect(setup.locator('#showAdminQr')).toHaveText('Hide the code');
    await setup.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(setup.locator('#adminQr')).toBeHidden();
    await expect(setup.locator('#adminQr svg')).toHaveCount(0);
    await expect(setup.locator('#showAdminQr')).toHaveText('Show my private code');
  });
});
