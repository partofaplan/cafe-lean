// Shared helpers for integration tests: boot the app on a random port with a temp data dir.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { io: ioClient } = require('socket.io-client');
const { createApp } = require('../src/app');

async function startApp(options = {}) {
  // A data dir the test passed in is the test's to keep (restart tests reuse it); ours is removed on stop.
  const ownsDataDir = !options.dataDir && !options.keepDataDir;
  const dataDir = options.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-lean-test-'));
  // Tests see every state change at once; coalescing is tested on its own.
  // Most tests are about counting votes, so they see totals; the hidden-by-default rule has its own test.
  const instance = createApp({ ...options, dataDir, config: { hideVotes: false, ...(options.config || {}) }, limits: { broadcastMs: 0, ...(options.limits || {}) } });
  await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const { port } = instance.server.address();
  const url = `http://127.0.0.1:${port}`;
  const sockets = [];

  function connect(extra = {}) {
    const socket = ioClient(url, { transports: ['websocket'], forceNew: true, reconnection: false, ...extra });
    sockets.push(socket);
    socket.on('state', (state) => { socket.lastState = state; });
    socket.on('your_votes', (votes) => { socket.lastVotes = votes; });
    return socket;
  }

  async function stop() {
    for (const s of sockets) s.close();
    await instance.close();
    if (ownsDataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  }

  async function api(method, pathname, body) {
    const res = await fetch(url + pathname, {
      method,
      redirect: 'manual',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return res;
  }

  async function createMeeting(meetingId) {
    const res = meetingId
      ? await api('POST', '/api/create-with-id', { meetingId })
      : await api('POST', '/api/create');
    return res.json();
  }

  // Loads the join page like a browser would, to receive the participant cookie.
  async function participantCookie(meetingId) {
    const res = await api('GET', `/join/${meetingId}`);
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
    return set.filter(Boolean).map((c) => c.split(';')[0]).join('; ');
  }

  async function joinParticipant(meetingId) {
    const cookie = await participantCookie(meetingId);
    const socket = connect({ extraHeaders: { cookie } });
    socket.emit('join', { meetingId, role: 'participant' });
    await stateWhere(socket, () => true);
    await votesWhere(socket, () => true);
    return socket;
  }

  async function joinAdmin(meeting) {
    const socket = connect();
    socket.emit('join', { meetingId: meeting.meetingId, role: 'admin', adminToken: meeting.adminToken });
    await stateWhere(socket, () => true);
    return socket;
  }

  async function joinViewer(meetingId) {
    const socket = connect();
    socket.emit('join', { meetingId, role: 'viewer' });
    await stateWhere(socket, () => true);
    return socket;
  }

  // A participant socket for a browser that already holds `cookie`.
  async function joinWithCookie(meetingId, cookie) {
    const socket = connect({ extraHeaders: { cookie } });
    const res = await call(socket, 'join', { meetingId, role: 'participant' });
    socket.joinResult = res;
    return socket;
  }

  return { ...instance, url, dataDir, connect, stop, api, createMeeting, participantCookie, joinParticipant, joinWithCookie, joinAdmin, joinViewer };
}

function nextEvent(socket, event, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for "${event}"`)), timeoutMs);
    socket.once(event, (payload) => { clearTimeout(timer); resolve(payload); });
  });
}

// Emits an event and resolves with the server's acknowledgement.
function call(socket, event, payload, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No acknowledgement for "${event}"`)), timeoutMs);
    const ack = (result) => { clearTimeout(timer); resolve(result); };
    if (payload === undefined) socket.emit(event, ack); else socket.emit(event, payload, ack);
  });
}

// Resolves with the first state (already received or future) that satisfies the predicate.
function stateWhere(socket, predicate, timeoutMs = 2000) {
  return waitFor(socket, 'state', 'lastState', predicate, timeoutMs);
}

function votesWhere(socket, predicate, timeoutMs = 2000) {
  return waitFor(socket, 'your_votes', 'lastVotes', predicate, timeoutMs);
}

function waitFor(socket, event, lastKey, predicate, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (socket[lastKey] && predicate(socket[lastKey])) return resolve(socket[lastKey]);
    const onEvent = (payload) => {
      if (!predicate(payload)) return;
      clearTimeout(timer); socket.off(event, onEvent); resolve(payload);
    };
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timed out waiting for a matching "${event}"; last: ${JSON.stringify(socket[lastKey])}`));
    }, timeoutMs);
    socket.on(event, onEvent);
  });
}

// Resolves true if no `event` arrives within the window (for "nothing happened" assertions).
function noEvent(socket, event, windowMs = 250) {
  return new Promise((resolve) => {
    const onEvent = () => { clearTimeout(timer); resolve(false); };
    const timer = setTimeout(() => { socket.off(event, onEvent); resolve(true); }, windowMs);
    socket.once(event, onEvent);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { startApp, nextEvent, call, stateWhere, votesWhere, noEvent, sleep };
