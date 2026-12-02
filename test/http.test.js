const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');

test('http api', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());

  await t.test('healthz responds ok', async () => {
    const res = await app.api('GET', '/healthz');
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'ok');
  });

  await t.test('icons and images may be kept by the browser; pages and scripts are always re-checked', async () => {
    const icons = await app.api('GET', '/assets/icons.svg');
    assert.equal(icons.status, 200);
    assert.match(icons.headers.get('cache-control'), /max-age=3600/);
    const script = await app.api('GET', '/js/common.js');
    assert.match(script.headers.get('cache-control'), /max-age=0/);
  });

  await t.test('create returns a code, a token and urls', async () => {
    const m = await app.createMeeting();
    assert.match(m.meetingId, /^[1-9A-Z]{6}$/);
    assert.ok(m.adminToken.length >= 12);
    assert.equal(m.joinUrl, `/join/${m.meetingId}`);
  });

  await t.test('create-with-id normalises the code and rejects bad or taken ones', async () => {
    const m = await app.createMeeting('team-42');
    assert.equal(m.meetingId, 'TEAM42');
    assert.equal((await app.api('POST', '/api/create-with-id', { meetingId: 'ab' })).status, 400);
    assert.equal((await app.api('POST', '/api/create-with-id', { meetingId: 'x'.repeat(13) })).status, 400);
    assert.equal((await app.api('POST', '/api/create-with-id', { meetingId: 'team42' })).status, 409);
  });

  await t.test('pages for unknown meetings redirect to the landing page', async () => {
    for (const page of ['board', 'admin', 'join', 'setup']) {
      const res = await app.api('GET', `/${page}/NOPE99`);
      assert.equal(res.status, 302, page);
      assert.match(res.headers.get('location'), /^\/\?missing=NOPE99$/);
    }
  });

  await t.test('pages for known meetings are served, case-insensitively', async () => {
    const m = await app.createMeeting('PAGES1');
    for (const page of ['board', 'admin', 'join', 'setup']) {
      const res = await app.api('GET', `/${page}/${m.meetingId.toLowerCase()}`);
      assert.equal(res.status, 200, page);
      assert.match(await res.text(), /<!doctype html>/i);
    }
  });

  await t.test('join page issues one identity cookie per browser, once', async () => {
    const m = await app.createMeeting('COOKIE1');
    await app.createMeeting('COOKIE2');
    const cookie = await app.participantCookie(m.meetingId);
    assert.match(cookie, /^clid=/);
    // The same browser keeps its one cookie, in this meeting and in any other
    for (const id of ['COOKIE1', 'COOKIE2']) {
      const again = await fetch(`${app.url}/join/${id}`, { headers: { cookie } });
      assert.equal(again.headers.get('set-cookie'), null);
    }
  });
});

test('joining and sharing endpoints', async (t) => {
  const app = await startApp({ limits: { lookupsPerWindow: 6 } });
  t.after(() => app.stop());
  await app.createMeeting('LOOKUP1');

  await t.test('the landing page can check whether a code exists', async () => {
    const found = await app.api('GET', '/api/meetings/lookup-1');
    assert.equal(found.status, 200);
    assert.deepEqual(await found.json(), { exists: true, meetingId: 'LOOKUP1' });
    const missing = await app.api('GET', '/api/meetings/NOPE99');
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { exists: false });
    // Nothing about the meeting leaks through the lookup
    assert.deepEqual(Object.keys(await (await app.api('GET', '/api/meetings/LOOKUP1')).json()).sort(), ['exists', 'meetingId']);
  });

  await t.test('lookups are rate limited so codes cannot be enumerated quickly', async () => {
    const statuses = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await app.api('GET', `/api/meetings/GUESS${i}`)).status);
    assert.ok(statuses.includes(429), statuses.join(','));
  });

  await t.test('the QR library is served from this origin as JavaScript', async () => {
    const res = await app.api('GET', '/vendor/qrcode.js');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
    assert.match(await res.text(), /QR Code Generator/);
  });
});

test('generated meeting codes never use characters that look alike', () => {
  const { newMeetingCode } = require('../src/app');
  for (let i = 0; i < 5000; i++) {
    const code = newMeetingCode();
    assert.match(code, /^[A-Z0-9]{6}$/);
    assert.doesNotMatch(code, /[0O1IL2Z5S8B]/, code);
  }
});

test('a created meeting gets an unambiguous code', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());
  const res = await app.api('POST', '/api/create', {});
  const { meetingId } = await res.json();
  assert.match(meetingId, /^[34679ACDEFGHJKMNPQRTUVWXY]{6}$/);
});
