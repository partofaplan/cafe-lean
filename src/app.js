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
const { nicknameFor, orderFor, cleanName, REACTIONS } = require('./nicknames');
const {
  generateAdminToken,
  hashToken,
  tokenMatches,
  loadSecret,
  newBrowserId,
  signBrowser,
  verifyBrowser,
  participantIdFor,
  cookieValues,
  createBucket,
} = require('./security');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
// Codes are read off a screen and typed on a phone: no characters that look alike
// (0/O, 1/I/L, 2/Z, 5/S, 8/B). 25 characters, six long: about 244 million codes.
const CODE_ALPHABET = '34679ACDEFGHJKMNPQRTUVWXY';
const ID = customAlphabet(CODE_ALPHABET, 6);
const TOPIC_ID = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 10);
const MEETING_ID_RE = /^[A-Z0-9]{4,12}$/;
const QR_LIBRARY = require.resolve('qrcode-generator');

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
    // New meetings keep vote totals hidden until voting ends, so early votes do not sway later ones
    hideVotes: env.HIDE_VOTES !== 'false',
  };
}

function limitsFromEnv(env = process.env) {
  return {
    maxMeetings: intFromEnv(env.MAX_MEETINGS, 5000),
    meetingTtlMs: intFromEnv(env.MEETING_TTL_HOURS, 24 * 30) * 60 * 60 * 1000,
    // A meeting nobody ever did anything in is cleared much sooner
    unusedMeetingTtlMs: intFromEnv(env.UNUSED_MEETING_TTL_HOURS, 24) * 60 * 60 * 1000,
    maxTopics: intFromEnv(env.MAX_TOPICS, 200),
    maxTopicsPerParticipant: intFromEnv(env.MAX_TOPICS_PER_PARTICIPANT, 10),
    // HTTP: meetings created, and new browser identities issued, per IP per window
    createPerWindow: intFromEnv(env.RATE_CREATE, 20),
    identitiesPerWindow: intFromEnv(env.RATE_IDENTITIES, 120),
    lookupsPerWindow: intFromEnv(env.RATE_LOOKUPS, 300),
    windowMs: 10 * 60 * 1000,
    // Sockets: open connections in total, per IP and per meeting
    maxConnections: intFromEnv(env.MAX_CONNECTIONS, 5000),
    maxConnectionsPerIp: intFromEnv(env.MAX_CONNECTIONS_PER_IP, 200),
    maxRoomConnections: intFromEnv(env.MAX_ROOM_CONNECTIONS, 500),
    // Events: burst size and sustained events per second, per connection and per IP
    socketBurst: 40,
    socketPerSecond: 10,
    socketStrikes: 200,
    ipBurst: 600,
    ipPerSecond: 100,
    maxPayloadBytes: 16 * 1024,
    // State is sent to a meeting at most this often; changes in between are merged
    broadcastMs: 100,
    reactionMs: 250, // reactions are gathered for this long and sent as one message
    reactionGapMs: 300, // one person can send a reaction this often
    reactionBatchMax: 24, // and a whole meeting this many per batch, whoever sends them
    // Names are shown once this many people have joined: in a smaller room a name next to
    // "a topic just appeared" would say who wrote it
    namesMinPeople: intFromEnv(env.NAMES_MIN_PEOPLE, 3),
    // Shortest timer the server will run. One minute in real use; tests lower it to stay fast.
    minPhaseMs: intFromEnv(env.MIN_PHASE_SECONDS, 60) * 1000,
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
  const io = new Server(server, {
    maxHttpBufferSize: limits.maxPayloadBytes,
    // A phone that walks out of signal should find out in seconds, not most of a minute
    pingInterval: 10000,
    pingTimeout: 10000,
  });

  const meetings = new Map(); // meetingId -> meeting (see src/meetings.js)
  const timers = new Map(); // meetingId -> timeout handle
  const live = new Map(); // meetingId -> Map<participantId, open connections>
  const { persist, flush, restore } = createPersistence({ dataDir, meetings, config, debounceMs: options.persistDebounceMs });

  const participantCount = (meetingId) => (live.get(meetingId) ? live.get(meetingId).size : 0);
  // The first faces in the room, in the order they arrived (a full room is shown as a count)
  const MAX_FACES = 40;
  // What a person is called: the name they typed for themselves, or else their nickname.
  // Typed names live only in memory, for as long as the meeting does.
  const personFor = (meeting, participantId) => {
    const typed = meeting.names && meeting.names.get(participantId);
    const nickname = nicknameFor(participantId, secret);
    return typed ? { name: typed, hue: nickname.hue, custom: true } : nickname;
  };
  // The people shown in a meeting are everyone who has joined it, not who is connected this
  // second, in an order that has nothing to do with when they arrived. Someone watching the
  // list therefore cannot tell who was present when a topic or a vote appeared. In a very
  // small room even that would give authorship away, so names wait until enough have joined.
  function noteJoined(meeting, participantId) {
    if (!meeting.joined) meeting.joined = new Map();
    if (meeting.joined.has(participantId)) return false;
    meeting.joined.set(participantId, orderFor(participantId, secret));
    return true;
  }
  function peopleIn(meeting) {
    const joined = meeting.joined;
    if (!joined || joined.size < limits.namesMinPeople) return [];
    return Array.from(joined.entries())
      .sort((a, b) => (a[1] < b[1] ? -1 : 1))
      .slice(0, MAX_FACES)
      .map(([id]) => personFor(meeting, id));
  }
  const stateFor = (meeting) => rules.meetingStateForClient(meeting, { participants: participantCount(meeting.id), people: peopleIn(meeting) });

  // Reactions are confetti, not data: they are counted for a moment and sent to the room as
  // one small message, so a room full of people tapping costs a few messages a second.
  const reactionBatches = new Map(); // meetingId -> { counts, timer }
  function addReaction(meeting, emoji) {
    let batch = reactionBatches.get(meeting.id);
    if (!batch) {
      batch = { counts: {}, timer: null };
      batch.timer = setTimeout(() => {
        reactionBatches.delete(meeting.id);
        if (meetings.get(meeting.id) === meeting) io.to(meeting.id).emit('reactions', batch.counts);
      }, limits.reactionMs);
      reactionBatches.set(meeting.id, batch);
    }
    // A whole room tapping at once is still a handful of emoji per message
    const total = Object.values(batch.counts).reduce((sum, n) => sum + n, 0);
    if (total >= limits.reactionBatchMax) return;
    batch.counts[emoji] = (batch.counts[emoji] || 0) + 1;
  }

  // Sends the meeting's state to everyone in it. The first change goes out at once; further
  // changes inside the window are merged into one message at its end. A room full of people
  // voting therefore costs a few broadcasts a second, however many events arrive.
  const broadcasts = new Map(); // meetingId -> { timer, dirty }
  function broadcast(meeting) {
    const pending = broadcasts.get(meeting.id);
    if (pending) { pending.dirty = true; return; }
    io.to(meeting.id).emit('state', stateFor(meeting));
    if (!limits.broadcastMs) return;
    const entry = { dirty: false, timer: null };
    entry.timer = setTimeout(() => {
      broadcasts.delete(meeting.id);
      if (entry.dirty && meetings.get(meeting.id) === meeting) broadcast(meeting);
    }, limits.broadcastMs);
    broadcasts.set(meeting.id, entry);
  }

  // ---------------- HTTP ----------------
  app.set('trust proxy', trustProxy);
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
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
  // Icons and images rarely change and are referenced on every redraw of a list:
  // let browsers keep them for an hour instead of asking again each time
  app.use('/assets', express.static(path.join(PUBLIC_DIR, 'assets'), { index: false, maxAge: '1h' }));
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

  // The QR code generator runs in the browser (so links that carry the facilitator key are
  // never sent to the server); it is served from the installed package.
  app.get('/vendor/qrcode.js', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(QR_LIBRARY);
  });

  // Lets the landing page check a code before sending someone to a page that does not exist.
  app.get('/api/meetings/:id', limiter(limits.lookupsPerWindow), (req, res) => {
    const id = normalizeMeetingId(req.params.id);
    if (!meetings.has(id)) return res.status(404).json({ exists: false });
    res.json({ exists: true, meetingId: id });
  });

  const neverUsed = (meeting) => meeting.lastActivityAt === meeting.createdAt && !io.sockets.adapter.rooms.has(meeting.id);

  // At the cap, the oldest meeting that nobody ever used gives way, so abandoned or
  // mass-created empty meetings cannot lock everyone else out until they expire.
  const hasRoom = (res) => {
    if (meetings.size < limits.maxMeetings) return true;
    let oldest = null;
    for (const meeting of meetings.values()) {
      if (neverUsed(meeting) && (!oldest || meeting.createdAt < oldest.createdAt)) oldest = meeting;
    }
    if (oldest) { removeMeeting(oldest.id); return true; }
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
  app.get(['/board/:id', '/admin/:id', '/join/:id', '/setup/:id', '/summary/:id'], (req, res, next) => {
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
  app.get('/summary/:id', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'summary.html'));
  });

  // One signed cookie identifies the browser. Who that browser is inside a given meeting is
  // derived from it on the server (see participantIdFor), so there is one small cookie no
  // matter how many meetings someone attends.
  const BROWSER_COOKIE = 'clid';
  // Stands in for a browser id when working out the host's ballot. Real browser ids are random
  // and signed, so no participant can ever land on it.
  const HOST_BALLOT = 'host-ballot';
  function browserFromCookies(header) {
    for (const value of cookieValues(header, BROWSER_COOKIE)) {
      const browserId = verifyBrowser(secret, value);
      if (browserId) return browserId;
    }
    return null;
  }
  const hasIdentity = (req) => !!browserFromCookies(req.headers.cookie);
  // Only requests that would mint a new identity count towards the limit.
  const identityLimiter = limiter(limits.identitiesPerWindow, {
    skip: hasIdentity,
    message: 'Too many people joined from this network in a short time. Please wait a few minutes and reload.',
  });

  // The participant page issues the identity cookie. It is the only source of participant
  // identity: scripts cannot read it and clients cannot choose it.
  app.get('/join/:id', identityLimiter, (req, res) => {
    if (!hasIdentity(req)) {
      const value = signBrowser(secret, newBrowserId());
      const attrs = ['Path=/', 'Max-Age=31536000', 'HttpOnly', 'SameSite=Lax'];
      if (req.secure) attrs.push('Secure');
      res.setHeader('Set-Cookie', `${BROWSER_COOKIE}=${encodeURIComponent(value)}; ${attrs.join('; ')}`);
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(PUBLIC_DIR, 'join.html'));
  });

  // A person who followed a bad link gets a page that helps them on; anything else a plain answer
  app.use((req, res) => {
    const forPeople = (req.method === 'GET' || req.method === 'HEAD') && !req.path.startsWith('/api/') && req.accepts(['text/plain', 'html']) === 'html';
    if (forPeople) return res.status(404).sendFile(path.join(PUBLIC_DIR, '404.html'));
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

  // The address a connection really comes from, honouring the configured number of proxies.
  function clientIp(handshake) {
    const direct = handshake.address || 'unknown';
    const hops = typeof trustProxy === 'number' ? trustProxy : 0;
    if (hops <= 0) return direct;
    const forwarded = String(handshake.headers['x-forwarded-for'] || '').split(',').map((part) => part.trim()).filter(Boolean);
    return forwarded.length ? forwarded[Math.max(0, forwarded.length - hops)] : direct;
  }

  // Per-socket limits alone can be multiplied by opening more sockets, so connections and
  // events are also counted per address.
  const byIp = new Map(); // ip -> { connections, bucket }
  io.use((socket, next) => {
    const ip = clientIp(socket.handshake);
    const entry = byIp.get(ip);
    if (io.engine.clientsCount > limits.maxConnections) return next(new Error('server_busy'));
    if (entry && entry.connections >= limits.maxConnectionsPerIp) return next(new Error('too_many_connections'));
    socket.data.ip = ip;
    next();
  });

  io.on('connection', (socket) => {
    const ip = socket.data.ip;
    let address = byIp.get(ip);
    if (!address) { address = { connections: 0, bucket: createBucket(limits.ipBurst, limits.ipPerSecond) }; byIp.set(ip, address); }
    address.connections += 1;
    socket.on('disconnect', () => {
      address.connections -= 1;
      if (address.connections <= 0 && byIp.get(ip) === address) byIp.delete(ip);
    });

    const bucket = createBucket(limits.socketBurst, limits.socketPerSecond);
    const browserId = browserFromCookies(socket.handshake.headers.cookie);
    // What this connection is allowed to do. Set only by a successful `join`. It holds the
    // meeting object itself: if that meeting is removed and its code reused, the session is void.
    // `participantId` is the ballot this connection votes with. A participant's comes from
    // their browser; the host has one of their own that goes with the role, so it is the same
    // ballot on every device they run the meeting from. `counted` is true only for people who
    // joined as participants: they are the ones shown and counted as taking part.
    const session = { meeting: null, participantId: null, isAdmin: false, counted: false };
    let strikes = 0;

    // Registers a handler that can never throw into the server: payloads are checked,
    // the caller's role is enforced, and the outcome is returned through the ack.
    function handle(event, { admin = false, participant = false, ballot = false, joined = true }, fn) {
      socket.on(event, (...args) => {
        const last = args[args.length - 1];
        const ack = typeof last === 'function' ? last : null;
        const reply = (result) => { if (ack) { try { ack(result); } catch { /* client went away */ } } };
        try {
          if (!bucket.take() || !address.bucket.take()) {
            strikes += 1;
            if (strikes > limits.socketStrikes) socket.disconnect(true);
            return reply(fail('rate_limited'));
          }
          const payload = args[0];
          if (!isPlainObject(payload)) return reply(fail('bad_request'));
          let meeting = null;
          if (joined) {
            meeting = session.meeting && meetings.get(session.meeting.id) === session.meeting ? session.meeting : null;
            if (!meeting) return reply(fail('not_joined'));
            if (admin && !session.isAdmin) return reply(fail('not_authorized'));
            if (participant && !session.counted) return reply(fail('not_participant'));
            if (ballot && !session.participantId) return reply(fail('not_participant'));
          }
          reply(fn(payload, meeting) || { ok: true });
        } catch (e) {
          console.error(`Socket handler "${event}" failed:`, e);
          reply(fail('server_error'));
        }
      });
    }

    // A step of the meeting the host can take back for a few seconds (see snapshotStep).
    function step(meeting, label, apply) {
      const previous = meeting.undo;
      meeting.undo = rules.snapshotStep(meeting, label); // in place before the broadcast, so the host sees Undo
      const result = commit(meeting, apply(), { timer: true });
      if (!result.ok) meeting.undo = previous;
      return result;
    }
    const titleOf = (meeting, topicId) => { const topic = meeting.topics.find((t) => t.id === topicId); return topic ? `"${topic.title}"` : 'the topic'; };
    const PHASE_STEP = { create: 'Collect topics', voting: 'Start voting', discuss: 'Start the discussion' };

    // Applies a rule result: on success, record activity, tell the room and save.
    function commit(meeting, result, { timer = false } = {}) {
      if (!result.ok) return result;
      meeting.lastActivityAt = Math.max(Date.now(), meeting.createdAt + 1);
      broadcast(meeting);
      if (timer) syncTimer(meeting);
      persist();
      return result;
    }

    // A participant's private view (their votes, their answer) goes to every tab and device
    // that browser has open, so they never disagree with each other.
    const participantRoom = (meeting, participantId) => `${meeting.id}:p:${participantId}`;
    const privateView = (meeting, participantId) => ({ ...rules.participantVotes(meeting, participantId), you: personFor(meeting, participantId) });
    const sendVotesTo = (meeting, participantId) => io.to(participantRoom(meeting, participantId)).emit('your_votes', privateView(meeting, participantId));
    const sendYourVotes = (meeting) => sendVotesTo(meeting, session.participantId);

    function leave() {
      const previous = session.meeting;
      if (!previous) return;
      socket.leave(previous.id);
      if (session.participantId) socket.leave(participantRoom(previous, session.participantId));
      const stillThere = meetings.get(previous.id) === previous;
      if (session.counted && stillThere && trackParticipant(previous.id, session.participantId, -1)) {
        broadcast(previous);
      }
      session.meeting = null; session.participantId = null; session.isAdmin = false; session.counted = false;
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
      const room = io.sockets.adapter.rooms.get(meetingId);
      if (room && room.size >= limits.maxRoomConnections) return fail('meeting_busy');
      session.meeting = meeting;
      let role = 'viewer';
      if (payload.role === 'admin') {
        if (tokenMatches(payload.adminToken, meeting.adminTokenHash)) {
          session.isAdmin = true; role = 'admin';
          // The host votes like anyone else, with the host's one ballot: moving to a phone
          // mid-meeting shows the same votes, not a fresh set. They are the host, though, not
          // one of the people counted and listed as taking part.
          session.participantId = participantIdFor(secret, meeting, HOST_BALLOT);
        }
      } else if (payload.role === 'participant' && browserId) {
        session.participantId = participantIdFor(secret, meeting, browserId);
        session.counted = true;
        role = 'participant';
      }
      socket.join(meetingId);
      socket.emit('state', stateFor(meeting));
      if (session.participantId) {
        socket.join(participantRoom(meeting, session.participantId));
        socket.emit('your_votes', privateView(meeting, session.participantId));
      }
      if (session.counted) {
        const firstVisit = noteJoined(meeting, session.participantId);
        if (trackParticipant(meetingId, session.participantId, 1) || firstVisit) broadcast(meeting);
      }
      return { ok: true, role };
    });

    // People may replace their nickname with a name of their own (or clear it to get the
    // nickname back). It is shown as who is in the room, never next to a topic or a vote.
    handle('set_name', { participant: true }, (payload, meeting) => {
      const name = payload.name === '' || payload.name === null ? null : cleanName(payload.name);
      if (payload.name !== '' && payload.name !== null && !name) return fail('invalid_name');
      if (!meeting.names) meeting.names = new Map();
      if (name) meeting.names.set(session.participantId, name); else meeting.names.delete(session.participantId);
      broadcast(meeting);
      sendYourVotes(meeting);
      return { ok: true, name: personFor(meeting, session.participantId).name };
    });

    // A quick reaction (a thumbs-up, a laugh) that floats across everyone's screen. Anyone
    // taking part or running the meeting may send one while a topic is being discussed, unless
    // the host has switched reactions off. The pace is kept per person, not per connection,
    // so opening many tabs does not buy more.
    let lastHostReaction = 0;
    handle('react', {}, (payload, meeting) => {
      if (!session.participantId && !session.isAdmin) return fail('not_participant');
      if (!REACTIONS.includes(payload.emoji)) return fail('invalid_reaction');
      if (meeting.reactionsOff) return fail('reactions_off');
      if (meeting.phase !== 'discuss' || meeting.endedAt) return fail('not_discussing');
      const now = Date.now();
      if (session.participantId) {
        if (!meeting.lastReaction) meeting.lastReaction = new Map();
        if (now - (meeting.lastReaction.get(session.participantId) || 0) < limits.reactionGapMs) return fail('slow_down');
        meeting.lastReaction.set(session.participantId, now);
      } else {
        if (now - lastHostReaction < limits.reactionGapMs) return fail('slow_down');
        lastHostReaction = now;
      }
      addReaction(meeting, payload.emoji);
      return { ok: true };
    });

    // The host can switch reactions off (and on again) for the whole meeting
    handle('set_reactions', { admin: true }, (payload, meeting) => {
      if (typeof payload.on !== 'boolean') return fail('invalid_option');
      meeting.reactionsOff = !payload.on;
      broadcast(meeting);
      return { ok: true };
    });

    // Participants propose topics; the facilitator may add one at any time.
    handle('submit_topic', {}, (payload, meeting) => {
      if (!session.participantId && !session.isAdmin) return fail('not_participant');
      const result = commit(meeting, rules.addTopic(meeting, session.participantId, payload.title, {
        limits, makeId: TOPIC_ID, byFacilitator: session.isAdmin,
      }));
      if (result.ok && session.participantId) sendYourVotes(meeting);
      return result;
    });

    handle('vote', { ballot: true }, (payload, meeting) => {
      const result = commit(meeting, rules.castVote(meeting, session.participantId, payload.topicId));
      if (result.ok) sendYourVotes(meeting);
      return result;
    });

    handle('unvote', { ballot: true }, (payload, meeting) => {
      const result = commit(meeting, rules.removeVote(meeting, session.participantId, payload.topicId));
      if (result.ok) sendYourVotes(meeting);
      return result;
    });

    // Moving or deleting the topic under discussion can end the discussion, hence the timer sync.
    // Participants answer "keep going or move on?" when a discussion's time is up
    handle('continue_vote', { participant: true }, (payload, meeting) => {
      const result = commit(meeting, rules.castContinueVote(meeting, session.participantId, payload.choice));
      if (result.ok) sendYourVotes(meeting);
      return result;
    });

    handle('set_options', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.setOptions(meeting, payload))
    ));

    handle('move_topic', { admin: true }, (payload, meeting) => (
      step(meeting, `Move ${titleOf(meeting, payload.topicId)}`, () => rules.moveTopic(meeting, payload.topicId, payload.column))
    ));

    // The facilitator may delete any topic; participants may take back their own while collecting.
    handle('delete_topic', {}, (payload, meeting) => {
      if (!session.isAdmin && !session.participantId) return fail('not_authorized');
      const outcome = session.isAdmin
        ? rules.deleteTopic(meeting, payload.topicId)
        : rules.withdrawTopic(meeting, payload.topicId, session.participantId);
      const { voters, ...result } = commit(meeting, outcome, { timer: true });
      // People who had voted for it get those votes back: tell them, or their count stays wrong
      for (const participantId of voters || []) sendVotesTo(meeting, participantId);
      if (result.ok && session.participantId) sendYourVotes(meeting);
      return result;
    });

    // The host folds one topic into another that is the same thing
    handle('merge_topics', { admin: true }, (payload, meeting) => {
      const { voters, ...result } = commit(meeting, rules.mergeTopics(meeting, payload));
      for (const participantId of voters || []) sendVotesTo(meeting, participantId);
      return result;
    });

    handle('edit_topic', {}, (payload, meeting) => {
      if (!session.isAdmin && !session.participantId) return fail('not_authorized');
      return commit(meeting, rules.editTopic(meeting, payload.topicId, payload.title, {
        participantId: session.participantId, byFacilitator: session.isAdmin,
      }));
    });

    handle('set_notes', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.setNotes(meeting, payload.topicId, payload.notes))
    ));

    // Admin: finish the current topic and start discussing the top remaining one
    handle('next_topic', { admin: true }, (payload, meeting) => {
      const from = payload.from === undefined ? undefined : (typeof payload.from === 'string' ? payload.from : null);
      return step(meeting, meeting.currentTopicId ? 'Next topic' : 'Start the discussion', () => rules.nextTopic(meeting, { from }));
    });

    handle('reopen_meeting', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.reopenMeeting(meeting))
    ));

    handle('end_meeting', { admin: true }, (payload, meeting) => (
      step(meeting, 'End meeting', () => rules.endMeeting(meeting))
    ));

    handle('undo_step', { admin: true }, (payload, meeting) => {
      const result = commit(meeting, rules.undoStep(meeting), { timer: true });
      // A restored keep-going question comes back with each phone's own answer showing
      if (result.ok && meeting.continueVote) for (const participantId of meeting.continueVote.keys()) sendVotesTo(meeting, participantId);
      return result;
    });

    // Admin: set durations in minutes
    handle('set_durations', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.setDurations(meeting, payload))
    ));

    handle('set_vote_limit', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.setVoteLimit(meeting, payload.maxVotes))
    ));

    // Admin: start a phase with optional minutes override
    handle('start_phase', { admin: true }, (payload, meeting) => (
      step(meeting, payload.phase === 'discuss' ? `Discuss ${titleOf(meeting, payload.topicId)}` : (PHASE_STEP[payload.phase] || 'Start'), () => rules.startPhase(meeting, payload, { minMs: limits.minPhaseMs }))
    ));

    // Admin: add one minute to current phase timer
    handle('add_minute', { admin: true }, (payload, meeting) => (
      commit(meeting, rules.addMinute(meeting), { timer: true })
    ));

    // Admin: end current phase without advancing
    handle('end_phase', { admin: true }, (payload, meeting) => (
      step(meeting, 'Stop the timer', () => rules.endPhase(meeting))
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
  function removeMeeting(id) {
    clearTimer(id);
    const pending = broadcasts.get(id);
    if (pending) { clearTimeout(pending.timer); broadcasts.delete(id); }
    meetings.delete(id);
    live.delete(id);
    io.to(id).emit('error_msg', 'This meeting has expired');
    io.in(id).socketsLeave(id);
    persist();
  }

  function sweepExpired(now = Date.now()) {
    let removed = 0;
    for (const [id, meeting] of meetings) {
      const idle = now - (meeting.lastActivityAt || meeting.createdAt || 0);
      const ttl = neverUsed(meeting) ? Math.min(limits.unusedMeetingTtlMs, limits.meetingTtlMs) : limits.meetingTtlMs;
      if (idle <= ttl) continue;
      removeMeeting(id);
      removed += 1;
    }
    return removed;
  }

  // Restore persisted state at boot. Anything upgraded from an older format (plaintext admin
  // tokens) is written back immediately so the old form does not linger on disk.
  if (restore(scheduleTimer)) flush();
  sweepExpired();
  const sweeper = setInterval(sweepExpired, 60 * 60 * 1000);
  sweeper.unref();

  // Stops timers, writes any pending state to disk and closes all connections.
  function close() {
    clearInterval(sweeper);
    for (const id of Array.from(timers.keys())) clearTimer(id);
    for (const pending of broadcasts.values()) clearTimeout(pending.timer);
    broadcasts.clear();
    for (const batch of reactionBatches.values()) clearTimeout(batch.timer);
    reactionBatches.clear();
    flush();
    return new Promise((resolve) => {
      io.close(() => resolve());
    });
  }

  const hasTimer = (meetingId) => timers.has(meetingId); // for tests

  return { app, server, io, meetings, config, limits, sweepExpired, hasTimer, flush, close };
}

module.exports = { createApp, configFromEnv, limitsFromEnv, trustProxyFromEnv, normalizeMeetingId, newMeetingCode: () => ID() };
