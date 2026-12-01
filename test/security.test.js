const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startApp, call, stateWhere, sleep } = require('./helpers');
const security = require('../src/security');

const EVENTS = [
  'join', 'submit_topic', 'vote', 'unvote', 'move_topic', 'delete_topic', 'set_durations',
  'set_vote_limit', 'start_phase', 'add_minute', 'end_phase', 'pause_phase', 'resume_phase',
];

test('security helpers', async (t) => {
  await t.test('parseCookie never throws on malformed input', () => {
    const parsed = security.parseCookie('a=1; b=%E0%A4%A; c=3; =x; novalue; __proto__=evil; a=2');
    assert.deepEqual(Object.keys(parsed).sort(), ['__proto__', 'a', 'c']);
    assert.equal(parsed.a, '1');
    assert.equal(Object.getPrototypeOf(parsed), null);
    for (const junk of [undefined, null, 42, {}, '', ';;;', '%']) assert.deepEqual({ ...security.parseCookie(junk) }, {});
    assert.equal(security.parseCookie('__proto__=evil').polluted, undefined);
    assert.equal({}.polluted, undefined);
  });

  await t.test('participant cookies only verify for the meeting and secret that signed them', () => {
    const value = security.signParticipant('secret-a', 'MEET1', 'abcdef123456');
    assert.equal(security.verifyParticipant('secret-a', 'MEET1', value), 'abcdef123456');
    assert.equal(security.verifyParticipant('secret-a', 'MEET2', value), null);
    assert.equal(security.verifyParticipant('secret-b', 'MEET1', value), null);
    assert.equal(security.verifyParticipant('secret-a', 'MEET1', 'abcdef123456'), null);
    assert.equal(security.verifyParticipant('secret-a', 'MEET1', `zzzzzz999999.${value.split('.')[1]}`), null);
    for (const junk of [undefined, null, 7, {}, '', '.', 'a.b', 'x'.repeat(500)]) {
      assert.equal(security.verifyParticipant('secret-a', 'MEET1', junk), null);
    }
  });

  await t.test('admin tokens are long, random and compared by hash', () => {
    const a = security.generateAdminToken();
    assert.ok(a.length >= 32);
    assert.notEqual(a, security.generateAdminToken());
    const hash = security.hashToken(a);
    assert.equal(security.tokenMatches(a, hash), true);
    for (const wrong of [`${a}x`, '', null, undefined, 123, {}, [a], 'x'.repeat(10_000)]) {
      assert.equal(security.tokenMatches(wrong, hash), false);
    }
    assert.equal(security.tokenMatches(a, ''), false);
  });

  await t.test('the cookie secret is generated once per data dir and reused', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-lean-secret-'));
    const first = security.loadSecret(dir);
    assert.ok(first.length >= 32);
    assert.equal(security.loadSecret(dir), first);
    assert.equal(security.loadSecret(dir, 'from-env'), 'from-env');
  });
});

test('malformed socket messages cannot crash the server', async (t) => {
  const app = await startApp({ limits: { socketBurst: 100_000 } });
  t.after(() => app.stop());
  const m = await app.createMeeting('CRASH1');
  const admin = await app.joinAdmin(m);
  const p = await app.joinParticipant(m.meetingId);
  const stranger = app.connect();
  const junk = [undefined, null, 0, 123, 'text', true, [], [1, 2], { meetingId: 123 }, { meetingId: {} },
    { meetingId: ['CRASH1'] }, { meetingId: null, topicId: {}, column: [], title: { length: 5 }, phase: 7, minutes: 'x', maxVotes: {} },
    { meetingId: 'CRASH1', topicId: { toString: null }, title: 12345, column: '__proto__', phase: 'constructor', minutes: Infinity }];

  for (const socket of [stranger, p, admin]) {
    for (const event of EVENTS) {
      for (const payload of junk) {
        const res = await call(socket, event, payload);
        assert.equal(typeof res.ok, 'boolean', `${event} ${JSON.stringify(payload)}`);
      }
      // No payload and no acknowledgement at all
      socket.emit(event);
      socket.emit(event, 'x', 'y', 'z');
    }
  }
  await sleep(50);

  // Still alive and still working for everyone
  assert.equal((await app.api('GET', '/healthz')).status, 200);
  assert.deepEqual(await call(admin, 'join', { meetingId: m.meetingId, role: 'admin', adminToken: m.adminToken }), { ok: true, role: 'admin' });
  assert.deepEqual(await call(admin, 'start_phase', { phase: 'create' }), { ok: true });
  assert.equal((await call(p, 'join', { meetingId: m.meetingId, role: 'participant' })).role, 'participant');
  assert.equal((await call(p, 'submit_topic', { title: 'Still here' })).ok, true);
});

test('malformed cookies cannot crash the server', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());
  const m = await app.createMeeting('COOKIE9');
  const bad = 'clid_COOKIE9=%E0%A4%A; other=%';
  const res = await fetch(`${app.url}/join/COOKIE9`, { headers: { cookie: bad } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /^clid_COOKIE9=/);

  const socket = app.connect({ extraHeaders: { cookie: bad } });
  assert.deepEqual(await call(socket, 'join', { meetingId: m.meetingId, role: 'participant' }), { ok: true, role: 'viewer' });
  assert.equal((await app.api('GET', '/healthz')).status, 200);
});

test('participant identity cannot be chosen or multiplied by the client', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());
  const m = await app.createMeeting('STUFF1');
  const other = await app.createMeeting('STUFF2');
  const admin = await app.joinAdmin(m);
  const real = await app.joinParticipant(m.meetingId);
  await call(admin, 'start_phase', { phase: 'create' });
  const { topicId } = await call(real, 'submit_topic', { title: 'Target' });
  await call(admin, 'start_phase', { phase: 'voting' });

  const attempt = async (socket, label) => {
    for (let i = 0; i < 5; i += 1) {
      const res = await call(socket, 'vote', { meetingId: m.meetingId, topicId, participantId: `fake${i}`, id: `fake${i}` });
      assert.equal(res.ok, false, label);
    }
    assert.equal((await call(socket, 'submit_topic', { meetingId: m.meetingId, title: 'spam', authorId: 'fake' })).ok, false, label);
  };

  await t.test('a socket that never joined cannot vote, even naming the meeting and an id', async () => {
    await attempt(app.connect(), 'not joined');
  });

  await t.test('viewers and facilitators have no ballot', async () => {
    const viewer = app.connect();
    await call(viewer, 'join', { meetingId: m.meetingId, role: 'viewer', id: 'made-up' });
    await attempt(viewer, 'viewer');
    await attempt(admin, 'admin');
  });

  await t.test('claiming the participant role without a server-issued cookie gives a viewer', async () => {
    const noCookie = app.connect();
    assert.deepEqual(await call(noCookie, 'join', { meetingId: m.meetingId, role: 'participant', id: 'made-up' }), { ok: true, role: 'viewer' });
    await attempt(noCookie, 'no cookie');
    // Each fresh connection used to be a fresh voter
    for (let i = 0; i < 3; i += 1) {
      const again = app.connect();
      await call(again, 'join', { meetingId: m.meetingId, role: 'participant' });
      await attempt(again, 'reconnect');
    }
  });

  await t.test('forged, unsigned, tampered and other-meeting cookies are rejected', async () => {
    const otherCookie = await app.participantCookie(other.meetingId);
    const goodValue = decodeURIComponent((await app.participantCookie(m.meetingId)).split('=')[1]);
    const [pid, sig] = goodValue.split('.');
    const forged = [
      'clid_STUFF1=abcdefghij', // the old unsigned format
      `clid_STUFF1=${encodeURIComponent(`attacker00000000.${sig}`)}`,
      `clid_STUFF1=${encodeURIComponent(`${pid}.${sig.slice(0, -2)}AA`)}`,
      otherCookie.replace('clid_STUFF2', 'clid_STUFF1'),
    ];
    for (const cookie of forged) {
      const socket = app.connect({ extraHeaders: { cookie } });
      assert.deepEqual(await call(socket, 'join', { meetingId: m.meetingId, role: 'participant' }), { ok: true, role: 'viewer' }, cookie);
      await attempt(socket, cookie);
    }
  });

  await t.test('one browser has one ballot no matter how many tabs it opens', async () => {
    const cookie = await app.participantCookie(m.meetingId);
    const tabs = [await app.joinWithCookie(m.meetingId, cookie), await app.joinWithCookie(m.meetingId, cookie)];
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push((await call(tabs[i % 2], 'vote', { topicId })).ok);
    assert.deepEqual(results, [true, true, true, false]);
  });

  await t.test('only real votes were counted', async () => {
    const state = await stateWhere(admin, (s) => s.totals.votesCast === 3);
    assert.equal(state.topics.length, 1);
    assert.equal(state.topics[0].votes, 3);
  });

  await t.test('a joined socket acts only on its own meeting', async () => {
    const stray = await app.joinParticipant(other.meetingId);
    const res = await call(stray, 'vote', { meetingId: m.meetingId, topicId });
    assert.deepEqual(res, { ok: false, error: 'voting_closed' }); // judged against STUFF2, where nothing is open
    assert.equal(admin.lastState.totals.votesCast, 3);
  });

  await t.test('the identity cookie is HttpOnly and SameSite', async () => {
    const res = await app.api('GET', `/join/${m.meetingId}`);
    const cookie = res.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });
});

test('participant count reflects people currently connected', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());
  const m = await app.createMeeting('COUNT1');
  const admin = await app.joinAdmin(m);
  await app.joinViewer(m.meetingId);
  assert.equal(admin.lastState.totals.participants, 0);

  const cookie = await app.participantCookie(m.meetingId);
  const tab1 = await app.joinWithCookie(m.meetingId, cookie);
  const tab2 = await app.joinWithCookie(m.meetingId, cookie);
  await stateWhere(admin, (s) => s.totals.participants === 1);
  await app.joinParticipant(m.meetingId);
  await stateWhere(admin, (s) => s.totals.participants === 2);
  tab1.close();
  await sleep(50);
  assert.equal(admin.lastState.totals.participants, 2);
  tab2.close();
  await stateWhere(admin, (s) => s.totals.participants === 1);
});

test('admin token handling', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());

  await t.test('only the hash is written to disk and nothing secret reaches clients', async () => {
    const m = await app.createMeeting('TOKEN1');
    const onDisk = fs.readFileSync(path.join(app.dataDir, 'state.json'), 'utf8');
    assert.ok(!onDisk.includes(m.adminToken));
    assert.equal(JSON.parse(onDisk).TOKEN1.adminTokenHash, security.hashToken(m.adminToken));
    const viewer = await app.joinViewer('TOKEN1');
    const seen = JSON.stringify(viewer.lastState);
    assert.ok(!seen.includes(m.adminToken));
    assert.ok(!seen.includes(security.hashToken(m.adminToken)));
  });

  await t.test('a meeting saved by an older version keeps working with its original token', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-lean-legacy-'));
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      LEGACY1: {
        id: 'LEGACY1', adminToken: 'ABC123DEF456',
        topics: [{ id: 'topic00001', title: 'Old topic', votes: 2, column: 'todo', createdAt: 1 }],
        participants: ['p-old'],
        votesByParticipant: [['p-old', { total: 2, topics: [['topic00001', 2]] }]],
        durations: { create: 4, voting: 2, discuss: 6 }, phase: null, maxVotesPerParticipant: 4, createdAt: Date.now(),
      },
      'bad id!': { id: 'x' },
      BROKEN1: 'not an object',
    }));
    const legacy = await startApp({ dataDir: dir });
    t.after(() => legacy.stop());
    assert.deepEqual(Array.from(legacy.meetings.keys()), ['LEGACY1']);
    const admin = await legacy.joinAdmin({ meetingId: 'LEGACY1', adminToken: 'ABC123DEF456' });
    assert.equal(admin.lastState.topics[0].votes, 2);
    assert.equal(admin.lastState.config.maxVotesPerParticipant, 4);
    assert.deepEqual(await call(admin, 'start_phase', { phase: 'create' }), { ok: true });
    assert.ok(!fs.readFileSync(path.join(dir, 'state.json'), 'utf8').includes('ABC123DEF456'));
  });
});

test('limits', async (t) => {
  await t.test('creating meetings is rate limited per client', async () => {
    const app = await startApp({ limits: { createPerWindow: 3 } });
    t.after(() => app.stop());
    const statuses = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await app.api('POST', '/api/create')).status);
    assert.deepEqual(statuses, [200, 200, 200, 429, 429]);
    assert.equal((await app.api('POST', '/api/create-with-id', { meetingId: 'LIMIT99' })).status, 429);
  });

  await t.test('the server refuses new meetings beyond its cap', async () => {
    const app = await startApp({ limits: { maxMeetings: 2 } });
    t.after(() => app.stop());
    await app.createMeeting(); await app.createMeeting();
    assert.equal((await app.api('POST', '/api/create')).status, 503);
    assert.equal((await app.api('POST', '/api/create-with-id', { meetingId: 'ONEMORE' })).status, 503);
  });

  await t.test('new identities are rate limited, returning browsers are not', async () => {
    const app = await startApp({ limits: { identitiesPerWindow: 2 } });
    t.after(() => app.stop());
    await app.createMeeting('IDENT1');
    const cookie = await app.participantCookie('IDENT1');
    assert.equal((await app.api('GET', '/join/IDENT1')).status, 200);
    assert.equal((await app.api('GET', '/join/IDENT1')).status, 429);
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await fetch(`${app.url}/join/IDENT1`, { headers: { cookie } })).status, 200);
    }
  });

  await t.test('topics are capped per participant and per meeting', async () => {
    const app = await startApp({ limits: { maxTopics: 3, maxTopicsPerParticipant: 2 } });
    t.after(() => app.stop());
    const m = await app.createMeeting('CAPS1');
    const admin = await app.joinAdmin(m);
    await call(admin, 'start_phase', { phase: 'create' });
    const p1 = await app.joinParticipant('CAPS1');
    const p2 = await app.joinParticipant('CAPS1');
    assert.equal((await call(p1, 'submit_topic', { title: 'a' })).ok, true);
    assert.equal((await call(p1, 'submit_topic', { title: 'b' })).ok, true);
    assert.deepEqual(await call(p1, 'submit_topic', { title: 'c' }), { ok: false, error: 'too_many_topics' });
    assert.equal((await call(p2, 'submit_topic', { title: 'd' })).ok, true);
    assert.deepEqual(await call(p2, 'submit_topic', { title: 'e' }), { ok: false, error: 'meeting_full' });
    assert.deepEqual(await call(p2, 'submit_topic', { title: '   ' }), { ok: false, error: 'invalid_title' });
  });

  await t.test('a flooding socket is throttled and then disconnected', async () => {
    const app = await startApp({ limits: { socketBurst: 5, socketPerSecond: 1, socketStrikes: 20 } });
    t.after(() => app.stop());
    const m = await app.createMeeting('FLOOD1');
    const socket = await app.joinViewer(m.meetingId);
    const results = await Promise.all(Array.from({ length: 10 }, () => call(socket, 'vote', { topicId: 'x' })));
    assert.ok(results.some((r) => r.error === 'rate_limited'));
    const gone = new Promise((resolve) => socket.once('disconnect', resolve));
    for (let i = 0; i < 60; i += 1) socket.emit('vote', { topicId: 'x' });
    await gone;
    assert.equal((await app.api('GET', '/healthz')).status, 200);
  });

  await t.test('oversized socket messages are dropped', async () => {
    const app = await startApp();
    t.after(() => app.stop());
    const m = await app.createMeeting('BIG1');
    const socket = await app.joinParticipant(m.meetingId);
    const gone = new Promise((resolve) => socket.once('disconnect', resolve));
    socket.emit('submit_topic', { title: 'x'.repeat(200_000) });
    await gone;
    assert.equal((await app.api('GET', '/healthz')).status, 200);
  });

  await t.test('oversized or invalid JSON bodies get a 4xx, not a crash', async () => {
    const app = await startApp();
    t.after(() => app.stop());
    const post = (body) => fetch(`${app.url}/api/create-with-id`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    assert.equal((await post('{not json')).status, 400);
    assert.equal((await post(JSON.stringify({ meetingId: 'x'.repeat(50_000) }))).status, 413);
    assert.equal((await post(JSON.stringify({ meetingId: { a: 1 } }))).status, 400);
    assert.equal((await post('null')).status, 400);
    assert.equal((await post('[1]')).status, 400);
  });

  await t.test('idle meetings expire and active ones stay', async () => {
    const app = await startApp({ limits: { meetingTtlMs: 60_000 } });
    t.after(() => app.stop());
    await app.createMeeting('OLD1');
    await app.createMeeting('FRESH1');
    app.meetings.get('OLD1').lastActivityAt = Date.now() - 120_000;
    assert.equal(app.sweepExpired(), 1);
    assert.deepEqual(Array.from(app.meetings.keys()), ['FRESH1']);
    assert.equal((await app.api('GET', '/board/OLD1')).status, 302);
    assert.ok(!fs.readFileSync(path.join(app.dataDir, 'state.json'), 'utf8').includes('OLD1'));
  });
});

test('http hardening', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());
  await app.createMeeting('HEAD1');

  await t.test('security headers are set on pages', async () => {
    for (const pathname of ['/', '/board/HEAD1', '/join/HEAD1', '/admin/HEAD1']) {
      const res = await app.api('GET', pathname);
      const csp = res.headers.get('content-security-policy');
      assert.match(csp, /default-src 'self'/);
      assert.match(csp, /script-src 'self'(;|$)/);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.match(csp, /object-src 'none'/);
      assert.ok(!csp.includes('upgrade-insecure-requests'));
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('x-powered-by'), null);
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    }
  });

  await t.test('pages contain no inline scripts, so the policy holds', () => {
    for (const page of ['index', 'setup', 'admin', 'board', 'join']) {
      const html = fs.readFileSync(path.join(__dirname, '..', 'public', `${page}.html`), 'utf8');
      const inline = html.match(/<script(?![^>]*\bsrc=)[^>]*>/g);
      assert.equal(inline, null, `${page}.html has an inline script`);
      assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html), `${page}.html has an inline event handler`);
    }
  });

  await t.test('the missing-meeting redirect cannot be steered by the URL', async () => {
    for (const evil of ['%0d%0aSet-Cookie:x=1', '..%2f..%2fetc', '%3Cscript%3E', 'a&admin=1#x', 'x'.repeat(300)]) {
      const res = await app.api('GET', `/board/${evil}`);
      assert.equal(res.status, 302);
      assert.match(res.headers.get('location'), /^\/\?missing=[A-Z0-9]{0,12}$/);
      assert.equal(res.headers.get('set-cookie'), null);
    }
  });

  await t.test('unknown routes return a plain 404', async () => {
    const res = await app.api('GET', '/api/nope');
    assert.equal(res.status, 404);
    assert.equal(await res.text(), 'Not found');
  });
});
