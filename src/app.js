// Express + Socket.IO application factory.
const express = require('express');
const http = require('http');
const path = require('path');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const { Server } = require('socket.io');
const { customAlphabet } = require('nanoid');
const rules = require('./meetings');
const { createPersistence } = require('./persistence');
const {
  generateAdminToken,
  hashToken,
  tokenMatches,
  loadSecret,
  signParticipant,
  verifyParticipant,
  parseCookie,
  createBucket,
} = require('./security');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const ID = customAlphabet('123456789ABCDEFGHJKLMNPQRSTUVWXYZ', 6);
const TOPIC_ID = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 10);
const PARTICIPANT_ID = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 16);
const MEETING_ID_RE = /^[A-Z0-9]{4,12}$/;

const fail = (error) => ({ ok: false, error });

function intFromEnv(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function configFromEnv(env = process.env) {
  return {
    createMin: intFromEnv(env.DEFAULT_CREATE_MIN, 5, { max: 60 }),
    votingMin: intFromEnv(env.DEFAULT_VOTING_MIN, 3, { max: 60 }),
    discussMin: intFromEnv(env.DEFAULT_DISCUSS_MIN, 5, { max: 60 }),
    maxVotes: intFromEnv(env.MAX_VOTES, 3, { max: 10 }),
  };
}

function limitsFromEnv(env = process.env) {
  return {
    maxMeetings: intFromEnv(env.MAX_MEETINGS, 5000),
    meetingTtlMs: intFromEnv(env.MEETING_TTL_HOURS, 24 * 30) * 60 * 60 * 1000,
    maxTopics: intFromEnv(env.MAX_TOPICS, 200),
    maxTopicsPerParticipant: intFromEnv(env.MAX_TOPICS_PER_PARTICIPANT, 25),
    // HTTP: meetings created, and new participant identities issued, per IP per window
    createPerWindow: intFromEnv(env.RATE_CREATE, 20),
    identitiesPerWindow: intFromEnv(env.RATE_IDENTITIES, 300),
    windowMs: 10 * 60 * 1000,
    // Sockets: burst size and sustained events per second, per connection
    socketBurst: 40,
    socketPerSecond: 10,
    socketStrikes: 200,
    maxPayloadBytes: 16 * 1024,
  };
}

// Number of proxies in front of the app, so rate limits see the real client address.
// Cloud Run always has exactly one (K_SERVICE is set there).
function trustProxyFromEnv(env = process.env) {
  if (env.TRUST_PROXY != null && env.TRUST_PROXY !== '') {
    const n = parseInt(env.TRUST_PROXY, 10);
    return Number.isFinite(n) ? n : false;
  }
  return env.K_SERVICE ? 1 : false;
}

function normalizeMeetingId(value) {
  if (typeof value !== 'string') return '';
  return value.slice(0, 64).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function createApp(options = {}) {
  const config = { ...configFromEnv(), ...(options.config || {}) };
  const limits = { ...limitsFromEnv(), ...(options.limits || {}) };
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(ROOT, 'data');
  const secret = loadSecret(dataDir, options.sessionSecret || process.env.SESSION_SECRET);
  const trustProxy = options.trustProxy !== undefined ? options.trustProxy : trustProxyFromEnv();

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { maxHttpBufferSize: limits.maxPayloadBytes });

  const meetings = new Map(); // meetingId -> meeting (see src/meetings.js)
  const timers = new Map(); // meetingId -> timeout handle
  const live = new Map(); // meetingId -> Map<participantId, open connections>
  const { persist, restore } = createPersistence({ dataDir, meetings, config });

  const participantCount = (meetingId) => (live.get(meetingId) ? live.get(meetingId).size : 0);
  const stateFor = (meeting) => rules.meetingStateForClient(meeting, { participants: participantCount(meeting.id) });
  const broadcast = (meeting) => io.to(meeting.id).emit('state', stateFor(meeting));

  // ---------------- HTTP ----------------
  app.set('trust proxy', trustProxy);
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // Inline style attributes remain until the stylesheet refactor.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  }));
  app.use(express.json({ limit: '10kb' }));
  app.use(express.static(PUBLIC_DIR, { index: false }));

  const limiter = (max, extra = {}) => rateLimit({
    windowMs: limits.windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    validate: { xForwardedForHeader: false, trustProxy: false },
    message: { error: 'Too many requests. Please wait a few minutes and try again.' },
    ...extra,
  });
  const createLimiter = limiter(limits.createPerWindow);

  // Simple landing page to create/join
  app.get('/', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  // Lightweight health endpoint for Cloud Run or probes
  app.get('/healthz', (req, res) => {
    res.status(200).send('ok');
  });

  function createMeeting(meetingId) {
    const adminToken = generateAdminToken();
    const meeting = rules.newMeeting({ id: meetingId, adminTokenHash: hashToken(adminToken), config });
    meetings.set(meetingId, meeting);
    persist();
    // The token is returned once here and never stored or sent again.
    return {
      meetingId,
      adminToken,
      boardUrl: `/board/${meetingId}`,
      joinUrl: `/join/${meetingId}`,
      adminUrl: `/admin/${meetingId}`,
    };
  }

  const hasRoom = (res) => {
    if (meetings.size < limits.maxMeetings) return true;
    res.status(503).json({ error: 'The server is hosting too many meetings right now. Try again later.' });
    return false;
  };

  // Create a meeting with a generated code
  app.post('/api/create', createLimiter, (req, res) => {
    if (!hasRoom(res)) return;
    let meetingId = ID();
    while (meetings.has(meetingId)) meetingId = ID();
    res.json(createMeeting(meetingId));
  });

  // Create a meeting with a user-provided code
  app.post('/api/create-with-id', createLimiter, (req, res) => {
    const normalized = normalizeMeetingId(isPlainObject(req.body) ? req.body.meetingId : '');
    if (!MEETING_ID_RE.test(normalized)) {
      return res.status(400).json({ error: 'Code must be 4-12 letters/numbers' });
    }
    if (meetings.has(normalized)) {
      return res.status(409).json({ error: 'Meeting code already exists' });
    }
    if (!hasRoom(res)) return;
    res.json(createMeeting(normalized));
  });

  // Basic route guards to ensure meeting exists
  app.get(['/board/:id', '/admin/:id', '/join/:id', '/setup/:id'], (req, res, next) => {
    const id = normalizeMeetingId(req.params.id);
    if (!meetings.has(id)) {
      return res.redirect(`/?missing=${encodeURIComponent(id.slice(0, 12))}`);
    }
    req.meetingId = id;
    next();
  });

  app.get('/board/:id', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'board.html'));
  });
  app.get('/admin/:id', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
  });
  app.get('/setup/:id', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'setup.html'));
  });

  const cookieName = (meetingId) => `clid_${meetingId}`;
  const participantFromCookies = (cookies, meetingId) => verifyParticipant(secret, meetingId, cookies[cookieName(meetingId)]);
  const hasIdentity = (req) => !!participantFromCookies(parseCookie(req.headers.cookie), req.meetingId);
  // Only requests that would mint a new identity count towards the limit.
  const identityLimiter = limiter(limits.identitiesPerWindow, {
    skip: hasIdentity,
    message: 'Too many people joined from this network in a short time. Please wait a few minutes and reload.',
  });

  // The participant page issues a signed, per-meeting identity cookie. It is the only
  // source of participant identity: scripts cannot read it and clients cannot choose it.
  app.get('/join/:id', identityLimiter, (req, res) => {
    if (!hasIdentity(req)) {
      const value = signParticipant(secret, req.meetingId, PARTICIPANT_ID());
      const attrs = ['Path=/', 'Max-Age=31536000', 'HttpOnly', 'SameSite=Lax'];
      if (req.secure) attrs.push('Secure');
      res.setHeader('Set-Cookie', `${cookieName(req.meetingId)}=${encodeURIComponent(value)}; ${attrs.join('; ')}`);
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(PUBLIC_DIR, 'join.html'));
  });

  app.use((req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error('Request failed:', err);
    res.status(status).json({ error: status === 500 ? 'Something went wrong' : 'Bad request' });
  });

  // ---------------- Sockets ----------------
  function trackParticipant(meetingId, participantId, delta) {
    let room = live.get(meetingId);
    if (!room) {
      if (delta < 0) return false;
      room = new Map();
      live.set(meetingId, room);
    }
    const before = room.size;
    const next = (room.get(participantId) || 0) + delta;
    if (next > 0) room.set(participantId, next); else room.delete(participantId);
    if (room.size === 0) live.delete(meetingId);
    return room.size !== before;
  }

  io.on('connection', (socket) => {
    const bucket = createBucket(limits.socketBurst, limits.socketPerSecond);
    const cookies = parseCookie(socket.handshake.headers.cookie);
    // What this connection is allowed to do. Set only by a successful `join`.
    const session = { meetingId: null, participantId: null, isAdmin: false };
    let strikes = 0;

    // Registers a handler that can never throw into the server: payloads are checked,
    // the caller's role is enforced, and the outcome is returned through the ack.
    function handle(event, { admin = false, participant = false, joined = true }, fn) {
      socket.on(event, (...args) => {
        const last = args[args.length - 1];
        const ack = typeof last === 'function' ? last : null;
        const reply = (result) => { if (ack) { try { ack(result); } catch { /* client went away */ } } };
        try {
          if (!bucket.take()) {
            strikes += 1;
            if (strikes > limits.socketStrikes) socket.disconnect(true);
            return reply(fail('rate_limited'));
          }
          const payload = args[0];
          if (!isPlainObject(payload)) return reply(fail('bad_request'));
          let meeting = null;
          if (joined) {
            meeting = session.meetingId ? meetings.get(session.meetingId) : null;
            if (!meeting) return reply(fail('not_joined'));
            if (admin && !session.isAdmin) return reply(fail('not_authorized'));
            if (participant && !session.participantId) return reply(fail('not_participant'));
          }
          reply(fn(payload, meeting) || { ok: true });
        } catch (e) {
          console.error(`Socket handler "${event}" failed:`, e);
          reply(fail('server_error'));
        }
      });
    }

    // Applies a rule result: on success, record activity, tell the room and save.
    function commit(meeting, result, { timer = false } = {}) {
      if (!result.ok) return result;
      meeting.lastActivityAt = Date.now();
      broadcast(meeting);
      if (timer) syncTimer(meeting);
      persist();
      return result;
    }

    const sendYourVotes = (meeting) => socket.emit('your_votes', rules.participantVotes(meeting, session.participantId));

    function leave() {
      if (!session.meetingId) return;
      const previous = meetings.get(session.meetingId);
      socket.leave(session.meetingId);
      if (session.participantId && trackParticipant(session.meetingId, session.participantId, -1) && previous) {
        broadcast(previous);
      }
      session.meetingId = null; session.participantId = null; session.isAdmin = false;
    }

    // Client joins a meeting room. Roles are granted here and nowhere else:
    //  - admin needs the meeting's admin token
    //  - participant needs the signed cookie issued by GET /join/:id
    //  - anything else is a read-only viewer
    handle('join', { joined: false }, (payload) => {
      const meetingId = normalizeMeetingId(payload.meetingId);
      const meeting = meetings.get(meetingId);
      if (!meeting) {
        socket.emit('error_msg', 'Meeting not found');
        return fail('not_found');
      }
      leave();
      session.meetingId = meetingId;
      let role = 'viewer';
      if (payload.role === 'admin') {
        if (tokenMatches(payload.adminToken, meeting.adminTokenHash)) { session.isAdmin = true; role = 'admin'; }
      } else if (payload.role === 'participant') {
        const participantId = participantFromCookies(cookies, meetingId);
        if (participantId) { session.participantId = participantId; role = 'participant'; }
      }
      socket.join(meetingId);
      const countChanged = session.participantId ? trackParticipant(meetingId, session.participantId, 1) : false;
      if (countChanged) broadcast(meeting); else socket.emit('state', stateFor(meeting));
      if (session.participantId) sendYourVotes(meeting);
      return { ok: true, role };
    });

    handle('submit_topic', { participant: true }, (payload, meeting) => (
      commit(meeting, rules.addTopic(meeting, session.participantId, payload.title, { limits, makeId: TOPIC_ID }))
    ));

    handle('vote', { participant: true }, (payload, meeting) => {
      const result = commit(meeting, rules.castVote(meeting, session.participantId, payload.topicId));
      if (result.ok) sendYourVotes(meeting);
      return result;
    });

    handle('unvote', { participant: true }, (payload, meeting) => {
      const result = commit(meeting, rules.removeVote(meeting, session.participantId, payload.topicId));
      if (result.ok) sendYourVotes(meeting);
      return result;
    });

    handle('move_topic', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.moveTopic(meeting, payload.topicId, payload.column))
    ));

    handle('delete_topic', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.deleteTopic(meeting, payload.topicId))
    ));

    // Admin: set durations in minutes
    handle('set_durations', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.setDurations(meeting, payload))
    ));

    handle('set_vote_limit', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.setVoteLimit(meeting, payload.maxVotes))
    ));

    // Admin: start a phase with optional minutes override
    handle('start_phase', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.startPhase(meeting, payload), { timer: true })
    ));

    // Admin: add one minute to current phase timer
    handle('add_minute', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.addMinute(meeting), { timer: true })
    ));

    // Admin: end current phase without advancing
    handle('end_phase', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.endPhase(meeting), { timer: true })
    ));

    // Admin: pause/resume controls
    handle('pause_phase', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.pausePhase(meeting), { timer: true })
    ));

    handle('resume_phase', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.resumePhase(meeting), { timer: true })
    ));

    socket.on('disconnect', leave);
  });

  // ---------------- Timers ----------------
  function clearTimer(meetingId) {
    const h = timers.get(meetingId);
    if (h) { clearTimeout(h); timers.delete(meetingId); }
  }

  function scheduleTimer(meetingId, overrideMs) {
    clearTimer(meetingId);
    const meeting = meetings.get(meetingId);
    if (!meeting || meeting.phasePaused) return;
    const now = Date.now();
    const ms = typeof overrideMs === 'number' ? overrideMs : ((meeting.phaseEndsAt || 0) - now);
    if (!meeting.phase || ms <= 0) return;
    const handle = setTimeout(() => {
      // Phase expired: pause and notify admins
      rules.expirePhase(meeting);
      broadcast(meeting);
      io.to(meetingId).emit('phase_expired', { phase: meeting.phase, meetingId });
      persist();
      clearTimer(meetingId);
    }, ms);
    timers.set(meetingId, handle);
  }

  // Makes the server-side timer match the meeting: running phases get one, anything else gets none.
  function syncTimer(meeting) {
    if (meeting.phase && !meeting.phasePaused && meeting.phaseEndsAt) scheduleTimer(meeting.id);
    else clearTimer(meeting.id);
  }

  // ---------------- Housekeeping ----------------
  // Meetings nobody has touched for the TTL are removed so memory and disk cannot grow forever.
  function sweepExpired(now = Date.now()) {
    let removed = 0;
    for (const [id, meeting] of meetings) {
      if (now - (meeting.lastActivityAt || meeting.createdAt || 0) <= limits.meetingTtlMs) continue;
      clearTimer(id);
      meetings.delete(id);
      live.delete(id);
      io.to(id).emit('error_msg', 'This meeting has expired');
      io.in(id).socketsLeave(id);
      removed += 1;
    }
    if (removed > 0) persist();
    return removed;
  }

  // Restore persisted state at boot
  restore(scheduleTimer);
  sweepExpired();
  const sweeper = setInterval(sweepExpired, 60 * 60 * 1000);
  sweeper.unref();

  function close() {
    clearInterval(sweeper);
    for (const id of Array.from(timers.keys())) clearTimer(id);
    return new Promise((resolve) => {
      io.close(() => resolve());
    });
  }

  return { app, server, io, meetings, config, limits, sweepExpired, close };
}

module.exports = { createApp, configFromEnv, limitsFromEnv, trustProxyFromEnv, normalizeMeetingId };
