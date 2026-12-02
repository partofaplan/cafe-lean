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
  await t.test('cookieValues never throws on malformed input and returns every duplicate', () => {
    const header = 'a=1; clid=%E0%A4%A; clid=first; =x; novalue; __proto__=evil; clid=second';
    assert.deepEqual(security.cookieValues(header, 'clid'), ['first', 'second']);
    assert.deepEqual(security.cookieValues(header, 'missing'), []);
    assert.deepEqual(security.cookieValues(header, '__proto__'), ['evil']);
    for (const junk of [undefined, null, 42, {}, '', ';;;', '%']) assert.deepEqual(security.cookieValues(junk, 'clid'), []);
    assert.equal({}.polluted, undefined);
  });

  await t.test('the browser cookie only verifies with the secret that signed it', () => {
    const value = security.signBrowser('secret-a', 'abcdefghijkl');
    assert.equal(security.verifyBrowser('secret-a', value), 'abcdefghijkl');
    assert.equal(security.verifyBrowser('secret-b', value), null);
    assert.equal(security.verifyBrowser('secret-a', 'abcdefghijkl'), null);
    assert.equal(security.verifyBrowser('secret-a', `zzzzzzzzzzzz.${value.split('.')[1]}`), null);
    for (const junk of [undefined, null, 7, {}, '', '.', 'a.b', 'x'.repeat(500)]) {
      assert.equal(security.verifyBrowser('secret-a', junk), null);
    }
    assert.notEqual(security.newBrowserId(), security.newBrowserId());
  });

  await t.test('participant ids are derived per meeting instance and cannot be linked or replayed', () => {
    const id = (meeting, browser = 'browser-one-id', secret = 'secret-a') => security.participantIdFor(secret, meeting, browser);
    const first = { id: 'MEET1', createdAt: 1000 };
    assert.equal(id(first), id({ id: 'MEET1', createdAt: 1000 }));
    assert.notEqual(id(first), id({ id: 'MEET2', createdAt: 1000 }));
    // A new meeting that reuses the code is a different meeting
    assert.notEqual(id(first), id({ id: 'MEET1', createdAt: 2000 }));
    assert.notEqual(id(first), id(first, 'browser-two-id'));
    assert.notEqual(id(first), id(first, 'browser-one-id', 'secret-b'));
    assert.ok(!id(first).includes('browser-one-id'));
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
    const fromEnv = 'a-long-enough-secret-from-the-environment';
    assert.equal(security.loadSecret(dir, fromEnv), fromEnv);
    // A short secret is refused outright instead of quietly weakening every signature
    assert.throws(() => security.loadSecret(dir, 'too-short'), /at least 32 characters/);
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
  const bad = 'clid=%E0%A4%A; other=%';
  const res = await fetch(`${app.url}/join/COOKIE9`, { headers: { cookie: bad } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /^clid=/);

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

  const attempt = async (socket, label, { mayAddTopics = false } = {}) => {
    for (let i = 0; i < 5; i += 1) {
      const res = await call(socket, 'vote', { meetingId: m.meetingId, topicId, participantId: `fake${i}`, id: `fake${i}` });
      assert.equal(res.ok, false, label);
    }
    if (!mayAddTopics) assert.equal((await call(socket, 'submit_topic', { meetingId: m.meetingId, title: 'spam', authorId: 'fake' })).ok, false, label);
  };

  await t.test('a socket that never joined cannot vote, even naming the meeting and an id', async () => {
    await attempt(app.connect(), 'not joined');
  });

  await t.test('viewers have no ballot (the host has exactly one: see the host ballot tests)', async () => {
    const viewer = app.connect();
    await call(viewer, 'join', { meetingId: m.meetingId, role: 'viewer', id: 'made-up' });
    await attempt(viewer, 'viewer');
    // Claiming to be the host without the key is a viewer like any other
    const impostor = app.connect();
    await call(impostor, 'join', { meetingId: m.meetingId, role: 'admin', adminToken: 'not-the-key' });
    await attempt(impostor, 'host without the key');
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

  await t.test('forged, unsigned and tampered cookies are rejected', async () => {
    const goodValue = decodeURIComponent((await app.participantCookie(m.meetingId)).split('=')[1]);
    const [browserId, sig] = goodValue.split('.');
    const forged = [
      'clid_STUFF1=abcdefghij', // the old per-meeting, unsigned format
      'clid=abcdefghijkl',
      `clid=${encodeURIComponent(`attacker0000.${sig}`)}`,
      `clid=${encodeURIComponent(`${browserId}.${sig.slice(0, -2)}AA`)}`,
    ];
    for (const cookie of forged) {
      const socket = app.connect({ extraHeaders: { cookie } });
      assert.deepEqual(await call(socket, 'join', { meetingId: m.meetingId, role: 'participant' }), { ok: true, role: 'viewer' }, cookie);
      await attempt(socket, cookie);
    }
  });

  await t.test('a planted duplicate cookie cannot lock a real participant out', async () => {
    const real = await app.participantCookie(m.meetingId);
    const socket = app.connect({ extraHeaders: { cookie: `clid=planted.value; ${real}` } });
    assert.deepEqual(await call(socket, 'join', { meetingId: m.meetingId, role: 'participant' }), { ok: true, role: 'participant' });
  });

  await t.test('the same browser is a different, unlinkable participant in another meeting', async () => {
    const cookie = await app.participantCookie(m.meetingId);
    const here = await app.joinWithCookie(m.meetingId, cookie);
    assert.deepEqual(await call(here, 'vote', { topicId }), { ok: true });
    assert.deepEqual(await call(here, 'unvote', { topicId }), { ok: true });
    const there = await app.joinWithCookie(other.meetingId, cookie);
    assert.equal(there.joinResult.role, 'participant');
    assert.deepEqual(there.lastVotes.topicCounts, {});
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
    // The facilitator can see how many different people those votes came from
    assert.equal(state.totals.voters, 1);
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
    app.flush();
    const onDisk = fs.readFileSync(path.join(app.dataDir, 'state.json'), 'utf8');
    assert.ok(!onDisk.includes(m.adminToken));
    assert.equal(JSON.parse(onDisk).TOKEN1.adminTokenHash, security.hashToken(m.adminToken));
    const viewer = await app.joinViewer('TOKEN1');
    const seen = JSON.stringify(viewer.lastState);
    assert.ok(!seen.includes(m.adminToken));
    assert.ok(!seen.includes(security.hashToken(m.adminToken)));
  });

  await t.test('facilitator rights are dropped when the same connection re-joins without the token', async () => {
    const m = await app.createMeeting('REJOIN1');
    const socket = await app.joinAdmin(m);
    assert.deepEqual(await call(socket, 'start_phase', { phase: 'create' }), { ok: true });
    assert.deepEqual(await call(socket, 'join', { meetingId: m.meetingId, role: 'admin', adminToken: 'wrong' }), { ok: true, role: 'viewer' });
    assert.deepEqual(await call(socket, 'end_phase', {}), { ok: false, error: 'not_authorized' });
    // ...and they do not carry over to another meeting
    const other = await app.createMeeting('REJOIN2');
    const again = await app.joinAdmin(m);
    assert.deepEqual(await call(again, 'join', { meetingId: other.meetingId, role: 'viewer' }), { ok: true, role: 'viewer' });
    assert.deepEqual(await call(again, 'start_phase', { phase: 'create' }), { ok: false, error: 'not_authorized' });
  });

  await t.test('a connection to a meeting that expired has no power over a new meeting with the same code', async () => {
    const old = await app.createMeeting('REUSED1');
    const admin = await app.joinAdmin(old);
    const cookie = await app.participantCookie('REUSED1');
    const participant = await app.joinWithCookie('REUSED1', cookie);
    app.meetings.get('REUSED1').lastActivityAt = Date.now() - app.limits.meetingTtlMs - 1000;
    app.meetings.get('REUSED1').createdAt = Date.now() - app.limits.meetingTtlMs - 2000;
    assert.equal(app.sweepExpired(), 1);
    const fresh = await app.createMeeting('REUSED1');
    assert.notEqual(fresh.adminToken, old.adminToken);
    assert.deepEqual(await call(admin, 'start_phase', { phase: 'create' }), { ok: false, error: 'not_joined' });
    assert.deepEqual(await call(participant, 'submit_topic', { title: 'ghost' }), { ok: false, error: 'not_joined' });
    assert.equal(app.meetings.get('REUSED1').phase, null);
    // The old token does not open the new meeting
    const retry = app.connect();
    assert.deepEqual(await call(retry, 'join', { meetingId: 'REUSED1', role: 'admin', adminToken: old.adminToken }), { ok: true, role: 'viewer' });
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
    // The plaintext token is gone from disk as soon as the server has started
    assert.ok(!fs.readFileSync(path.join(dir, 'state.json'), 'utf8').includes('ABC123DEF456'));
    const admin = await legacy.joinAdmin({ meetingId: 'LEGACY1', adminToken: 'ABC123DEF456' });
    assert.equal(admin.lastState.topics[0].votes, 2);
    assert.equal(admin.lastState.config.maxVotesPerParticipant, 4);
    assert.deepEqual(await call(admin, 'start_phase', { phase: 'create' }), { ok: true });
    legacy.flush();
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

  await t.test('at the meeting cap, never-used meetings give way; used ones are protected', async () => {
    const app = await startApp({ limits: { maxMeetings: 2 } });
    t.after(() => app.stop());
    const used = await app.createMeeting('USED1');
    const admin = await app.joinAdmin(used);
    await call(admin, 'start_phase', { phase: 'create' });
    admin.close();
    await sleep(30);
    await app.createMeeting('EMPTY1');
    // A third meeting replaces the empty one rather than being refused
    assert.equal((await app.api('POST', '/api/create-with-id', { meetingId: 'THIRD1' })).status, 200);
    assert.deepEqual(Array.from(app.meetings.keys()).sort(), ['THIRD1', 'USED1']);
    // A meeting someone is looking at is never evicted
    await app.joinViewer('THIRD1');
    assert.equal((await app.api('POST', '/api/create')).status, 503);
    assert.deepEqual(Array.from(app.meetings.keys()).sort(), ['THIRD1', 'USED1']);
  });

  await t.test('flooding the server with empty meetings does not lock others out', async () => {
    const app = await startApp({ limits: { maxMeetings: 5, createPerWindow: 1000 } });
    t.after(() => app.stop());
    for (let i = 0; i < 20; i += 1) assert.equal((await app.api('POST', '/api/create')).status, 200);
    assert.equal(app.meetings.size, 5);
    assert.equal((await app.api('POST', '/api/create-with-id', { meetingId: 'LEGIT1' })).status, 200);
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

  await t.test('meetings nobody ever used expire after a day, used ones after the full period', async () => {
    const hour = 60 * 60 * 1000;
    const app = await startApp({ limits: { meetingTtlMs: 720 * hour, unusedMeetingTtlMs: 24 * hour } });
    t.after(() => app.stop());
    const used = await app.createMeeting('KEPT1');
    const admin = await app.joinAdmin(used);
    await call(admin, 'start_phase', { phase: 'create' });
    admin.close();
    await sleep(30);
    await app.createMeeting('UNUSED1');
    const now = Date.now();
    assert.equal(app.sweepExpired(now + 23 * hour), 0);
    assert.equal(app.sweepExpired(now + 25 * hour), 1);
    assert.deepEqual(Array.from(app.meetings.keys()), ['KEPT1']);
    assert.equal(app.sweepExpired(now + 721 * hour), 1);
  });

  await t.test('connections are capped per address', async () => {
    const app = await startApp({ limits: { maxConnectionsPerIp: 3 } });
    t.after(() => app.stop());
    const m = await app.createMeeting('PERIP1');
    const open = [];
    for (let i = 0; i < 3; i += 1) open.push(await app.joinViewer(m.meetingId));
    const extra = app.connect();
    const refused = await new Promise((resolve) => { extra.once('connect_error', (e) => resolve(e.message)); extra.once('connect', () => resolve('connected')); });
    assert.equal(refused, 'too_many_connections');
    // Closing one frees a slot
    open[0].close();
    await sleep(50);
    assert.equal((await app.joinViewer(m.meetingId)).connected, true);
  });

  await t.test('connections are capped per meeting', async () => {
    const app = await startApp({ limits: { maxRoomConnections: 2 } });
    t.after(() => app.stop());
    const m = await app.createMeeting('ROOMCAP');
    await app.joinViewer(m.meetingId); await app.joinViewer(m.meetingId);
    const third = app.connect();
    assert.deepEqual(await call(third, 'join', { meetingId: m.meetingId, role: 'viewer' }), { ok: false, error: 'meeting_busy' });
  });

  await t.test('events are throttled per address, not only per connection', async () => {
    const app = await startApp({ limits: { ipBurst: 30, ipPerSecond: 1, socketBurst: 20 } });
    t.after(() => app.stop());
    const m = await app.createMeeting('IPRATE1');
    const sockets = [];
    for (let i = 0; i < 5; i += 1) sockets.push(await app.joinViewer(m.meetingId)); // 5 joins used
    const results = await Promise.all(sockets.flatMap((s) => Array.from({ length: 10 }, () => call(s, 'vote', { topicId: 'x' }))));
    const limited = results.filter((r) => r.error === 'rate_limited').length;
    // Each socket stayed inside its own allowance of 20, yet the address ran out at 30
    assert.ok(limited >= 20 && limited <= 30, `rate limited: ${limited}`);
  });

  await t.test('behind a trusted proxy the forwarded address is the one that counts', async () => {
    const app = await startApp({ trustProxy: 1, limits: { maxConnectionsPerIp: 1 } });
    t.after(() => app.stop());
    await app.createMeeting('PROXY1');
    const connectAs = (forwarded) => new Promise((resolve) => {
      const s = app.connect({ extraHeaders: { 'x-forwarded-for': forwarded } });
      s.once('connect', () => resolve('connected')); s.once('connect_error', (e) => resolve(e.message));
    });
    assert.equal(await connectAs('203.0.113.7'), 'connected');
    assert.equal(await connectAs('198.51.100.9'), 'connected');
    assert.equal(await connectAs('203.0.113.7'), 'too_many_connections');
    // A client cannot dodge the cap by prepending made-up addresses: the proxy's entry is last
    assert.equal(await connectAs('1.2.3.4, 203.0.113.7'), 'too_many_connections');
  });

  await t.test('state broadcasts are merged under load and the final state is exact', async () => {
    const app = await startApp({ limits: { broadcastMs: 80, socketBurst: 1000, ipBurst: 1000 } });
    t.after(() => app.stop());
    const m = await app.createMeeting('MERGE1');
    const admin = await app.joinAdmin(m);
    const p = await app.joinParticipant(m.meetingId);
    await call(admin, 'set_vote_limit', { maxVotes: 10 });
    await call(admin, 'start_phase', { phase: 'create' });
    const { topicId } = await call(p, 'submit_topic', { title: 'Busy topic' });
    await call(admin, 'start_phase', { phase: 'voting' });
    await sleep(200);
    const viewer = await app.joinViewer(m.meetingId);
    let received = 0;
    viewer.on('state', () => { received += 1; });
    // 60 changes in a burst: 5 votes, then 55 alternating take-backs and votes
    const calls = [];
    for (let i = 0; i < 5; i += 1) calls.push(call(p, 'vote', { topicId }));
    for (let i = 0; i < 55; i += 1) calls.push(call(p, i % 2 ? 'vote' : 'unvote', { topicId }));
    await Promise.all(calls);
    await sleep(250);
    assert.ok(received >= 1 && received <= 6, `state messages received: ${received}`);
    assert.equal(viewer.lastState.topics[0].votes, 4);
    assert.equal(viewer.lastState.totals.votesCast, 4);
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
    app.flush();
    assert.ok(!fs.readFileSync(path.join(app.dataDir, 'state.json'), 'utf8').includes('OLD1'));
  });
});

test('http hardening', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());
  await app.createMeeting('HEAD1');

  await t.test('security headers are set on pages', async () => {
    for (const pathname of ['/', '/board/HEAD1', '/join/HEAD1', '/admin/HEAD1', '/setup/HEAD1', '/summary/HEAD1']) {
      const res = await app.api('GET', pathname);
      const csp = res.headers.get('content-security-policy');
      assert.match(csp, /default-src 'self'/);
      assert.match(csp, /script-src 'self'(;|$)/);
      assert.match(csp, /style-src 'self'(;|$)/);
      assert.ok(!csp.includes('unsafe-inline'));
      assert.match(csp, /frame-ancestors 'none'/);
      assert.match(csp, /object-src 'none'/);
      assert.ok(!csp.includes('upgrade-insecure-requests'));
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('x-powered-by'), null);
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    }
  });

  await t.test('pages contain no inline scripts or styles, so the policy holds', () => {
    for (const page of ['index', 'setup', 'admin', 'board', 'join', 'summary']) {
      const html = fs.readFileSync(path.join(__dirname, '..', 'public', `${page}.html`), 'utf8');
      const inline = html.match(/<script(?![^>]*\bsrc=)[^>]*>/g);
      assert.equal(inline, null, `${page}.html has an inline script`);
      assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html), `${page}.html has an inline event handler`);
      assert.ok(!/<style[\s>]/i.test(html), `${page}.html has a <style> block`);
      assert.ok(!/\sstyle\s*=/i.test(html), `${page}.html has an inline style attribute`);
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

  await t.test('a browser that follows a bad link gets a friendly 404 page with a way on', async () => {
    const res = await fetch(`${app.url}/no-such-page`, { headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
    assert.equal(res.status, 404);
    assert.match(res.headers.get('content-type'), /text\/html/);
    const html = await res.text();
    assert.match(html, /id="joinForm"/);
    assert.match(html, /href="\/"/);
    // An API path stays plain even for a browser
    const api = await fetch(`${app.url}/api/nope`, { headers: { accept: 'text/html' } });
    assert.equal(api.status, 404);
    assert.equal(await api.text(), 'Not found');
  });
});
