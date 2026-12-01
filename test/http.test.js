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
