// Express + Socket.IO application factory.
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const { customAlphabet } = require('nanoid');
const {
  normalizeVoteRecordValue,
  normalizeParticipantVotes,
  ensureParticipantVotes,
  votesRecordToPlainObject,
  newMeeting,
  meetingStateForClient,
} = require('./meetings');
const { createPersistence } = require('./persistence');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const ID = customAlphabet('123456789ABCDEFGHJKLMNPQRSTUVWXYZ', 6);
const TOPIC_ID = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 10);

function configFromEnv(env = process.env) {
  return {
    createMin: parseInt(env.DEFAULT_CREATE_MIN || '5', 10),
    votingMin: parseInt(env.DEFAULT_VOTING_MIN || '3', 10),
    discussMin: parseInt(env.DEFAULT_DISCUSS_MIN || '5', 10),
    maxVotes: parseInt(env.MAX_VOTES || '3', 10),
  };
}

// Minimal cookie parser
function parseCookie(str) {
  const out = {};
  if (!str) return out;
  str.split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i === -1) return;
    const k = p.slice(0, i).trim();
    const v = p.slice(i + 1).trim();
    out[k] = decodeURIComponent(v);
  });
  return out;
}

function createApp(options = {}) {
  const config = { ...configFromEnv(), ...(options.config || {}) };
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(ROOT, 'data');

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);

  // meetings: { [meetingId]: { id, adminToken, topics: Topic[], participants: Set<string>, votesByParticipant: Map<participantId, VoteRecord> } }
  const meetings = new Map();
  const timers = new Map(); // meetingId -> timeout handle
  const { persist, restore } = createPersistence({ dataDir, meetings, config });
  const stateFor = (meeting) => meetingStateForClient(meeting, config);

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(express.static(PUBLIC_DIR));

  // Simple landing page to create/join
  app.get('/', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  // Lightweight health endpoint for Cloud Run or probes
  app.get('/healthz', (req, res) => {
    res.status(200).send('ok');
  });

  function createMeeting(meetingId) {
    const adminToken = ID() + ID(); // 12 chars
    const meeting = newMeeting({ id: meetingId, adminToken, config });
    meetings.set(meetingId, meeting);
    persist();
    return {
      meetingId,
      adminToken,
      boardUrl: `/board/${meetingId}`,
      joinUrl: `/join/${meetingId}`,
      adminUrl: `/admin/${meetingId}`,
    };
  }

  // Create a meeting
  app.post('/api/create', (req, res) => {
    res.json(createMeeting(ID()));
  });

  // Create a meeting with a user-provided ID
  app.post('/api/create-with-id', (req, res) => {
    const raw = ((req.body && req.body.meetingId) || '').toString();
    // Normalize: uppercase alphanumeric only
    const normalized = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!normalized || normalized.length < 4 || normalized.length > 12) {
      return res.status(400).json({ error: 'Code must be 4-12 letters/numbers' });
    }
    if (meetings.has(normalized)) {
      return res.status(409).json({ error: 'Meeting code already exists' });
    }
    res.json(createMeeting(normalized));
  });

  // Basic route guards to ensure meeting exists
  app.get(['/board/:id', '/admin/:id', '/join/:id', '/setup/:id'], (req, res, next) => {
    const id = req.params.id.toUpperCase();
    if (!meetings.has(id)) {
      return res.redirect(`/?missing=${id}`);
    }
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
  app.get('/join/:id', (req, res) => {
    const id = (req.params.id || '').toUpperCase();
    const cookieName = `clid_${id}`;
    const cookies = parseCookie(req.headers.cookie || '');
    if (!cookies[cookieName]) {
      const pid = TOPIC_ID();
      const cookie = `${cookieName}=${encodeURIComponent(pid)}; Path=/; Max-Age=31536000; SameSite=Lax`;
      res.setHeader('Set-Cookie', cookie);
    }
    res.sendFile(path.join(PUBLIC_DIR, 'join.html'));
  });

  io.on('connection', (socket) => {
    let joinedMeetingId = null;
    let participantId = null;
    let isAdmin = false;

    // Client joins a meeting room
    socket.on('join', ({ meetingId, role, id, adminToken }) => {
      const mid = (meetingId || '').toUpperCase();
      const meeting = meetings.get(mid);
      if (!meeting) {
        socket.emit('error_msg', 'Meeting not found');
        return;
      }
      joinedMeetingId = mid;
      // Prefer server-issued cookie per meeting for participant identity
      const cookies = parseCookie(socket.handshake?.headers?.cookie || '');
      const cookiePid = cookies[`clid_${mid}`];
      participantId = role === 'participant' ? (cookiePid || id || socket.id) : (id || socket.id);
      isAdmin = role === 'admin' && adminToken === meeting.adminToken;
      meeting.participants.add(participantId);
      socket.join(mid);
      socket.emit('state', stateFor(meeting));
      if (role === 'participant') {
        const yourVotes = normalizeParticipantVotes(meeting, participantId);
        socket.emit('your_votes', {
          topicCounts: votesRecordToPlainObject(yourVotes),
          max: meeting.maxVotesPerParticipant || config.maxVotes,
        });
      }
    });

    socket.on('submit_topic', ({ meetingId, title, authorId }) => {
      const mid = (meetingId || '').toUpperCase();
      const meeting = meetings.get(mid);
      if (!meeting || !title || !authorId) return;
      if (meeting.phase && meeting.phase !== 'create') return; // only during create phase
      const topic = {
        id: TOPIC_ID(),
        title: String(title).slice(0, 200),
        authorId,
        votes: 0,
        voters: new Map(),
        column: 'todo',
        createdAt: Date.now(),
      };
      meeting.topics.push(topic);
      io.to(mid).emit('state', stateFor(meeting));
      io.to(mid).emit('topic_added', { topicId: topic.id });
      persist();
    });

    socket.on('vote', ({ meetingId, participantId: pid, topicId }) => {
      const mid = (meetingId || '').toUpperCase();
      const meeting = meetings.get(mid);
      if (!meeting) return;
      if (meeting.phase !== 'voting') return; // only during voting phase
      const topic = meeting.topics.find(t => t.id === topicId);
      if (!topic) return;
      // Use server-known participant if available
      const actualPid = (joinedMeetingId === mid && participantId) ? participantId : pid;
      const record = ensureParticipantVotes(meeting, actualPid);
      const maxVotes = meeting.maxVotesPerParticipant || config.maxVotes;
      if (record.total >= maxVotes) return; // limit reached

      const currentCount = record.topics.get(topicId) || 0;
      record.topics.set(topicId, currentCount + 1);
      if (record.topics instanceof Map) {
        let sum = 0;
        for (const n of record.topics.values()) sum += Number(n) || 0;
        record.total = sum;
      } else {
        record.total = Math.max(0, Number(record.total) || 0) + 1;
      }
      meeting.votesByParticipant.set(actualPid, record);
      topic.votes = (topic.votes || 0) + 1;
      if (!(topic.voters instanceof Map)) topic.voters = new Map();
      topic.voters.set(actualPid, (topic.voters.get(actualPid) || 0) + 1);
      io.to(mid).emit('state', stateFor(meeting));
      persist();
      if (actualPid) {
        const yourVotes = normalizeParticipantVotes(meeting, actualPid);
        socket.emit('your_votes', {
          topicCounts: votesRecordToPlainObject(yourVotes),
          max: meeting.maxVotesPerParticipant || config.maxVotes,
        });
      }
    });

    socket.on('unvote', ({ meetingId, participantId: pid, topicId }) => {
      const mid = (meetingId || '').toUpperCase();
      const meeting = meetings.get(mid);
      if (!meeting) return;
      const topic = meeting.topics.find(t => t.id === topicId);
      if (!topic) return;
      const actualPid = (joinedMeetingId === mid && participantId) ? participantId : pid;
      const record = normalizeParticipantVotes(meeting, actualPid);
      if (!record) return;
      let currentCount = record.topics.get(topicId) || 0;
      if (currentCount <= 0 && topic.voters instanceof Map) {
        const known = Number(topic.voters.get(actualPid)) || 0;
        if (known > 0) {
          currentCount = known;
          record.topics.set(topicId, known);
        }
      }
      if (currentCount <= 0) return;
      if (currentCount === 1) {
        record.topics.delete(topicId);
      } else {
        record.topics.set(topicId, currentCount - 1);
      }
      if (record.topics instanceof Map) {
        let sum = 0;
        for (const n of record.topics.values()) sum += Number(n) || 0;
        record.total = sum;
      } else {
        record.total = Math.max(0, record.total - 1);
      }
      if (record.total === 0) {
        meeting.votesByParticipant.delete(actualPid);
      } else {
        meeting.votesByParticipant.set(actualPid, record);
      }
      topic.votes = Math.max(0, (topic.votes || 0) - 1);
      if (topic.voters instanceof Map) {
        if (currentCount <= 1) topic.voters.delete(actualPid);
        else topic.voters.set(actualPid, currentCount - 1);
      }
      io.to(mid).emit('state', stateFor(meeting));
      persist();
      if (actualPid) {
        const yourVotes = normalizeParticipantVotes(meeting, actualPid);
        socket.emit('your_votes', {
          topicCounts: votesRecordToPlainObject(yourVotes),
          max: meeting.maxVotesPerParticipant || config.maxVotes,
        });
      }
    });

    socket.on('move_topic', ({ meetingId, topicId, column, adminToken }) => {
      const mid = (meetingId || '').toUpperCase();
      const meeting = meetings.get(mid);
      if (!meeting) return;
      const authorized = adminToken && adminToken === meeting.adminToken;
      if (!authorized) return; // only admin can move topics
      if (!['todo', 'doing', 'done'].includes(column)) return;
      const topic = meeting.topics.find(t => t.id === topicId);
      if (!topic) return;
      topic.column = column;
      if (column === 'doing') {
        meeting.currentTopicId = topic.id;
      } else if (meeting.currentTopicId === topic.id) {
        meeting.currentTopicId = null;
      }
      io.to(mid).emit('state', stateFor(meeting));
      persist();
    });

    socket.on('delete_topic', ({ meetingId, topicId, adminToken }) => {
      const mid = (meetingId || '').toUpperCase();
      const meeting = meetings.get(mid);
      if (!meeting) return;
      const authorized = adminToken && adminToken === meeting.adminToken;
      if (!authorized) return;
      meeting.topics = meeting.topics.filter(t => t.id !== topicId);
      // Remove votes pointing to this topic
      for (const [pid, record] of meeting.votesByParticipant.entries()) {
        const normalized = normalizeVoteRecordValue(record);
        const count = normalized.topics.get(topicId) || 0;
        if (count > 0) {
          normalized.topics.delete(topicId);
          normalized.total = Math.max(0, normalized.total - count);
          if (normalized.total === 0) meeting.votesByParticipant.delete(pid);
          else meeting.votesByParticipant.set(pid, normalized);
        }
      }
      if (meeting.currentTopicId === topicId) {
        meeting.currentTopicId = null;
      }
      io.to(mid).emit('state', stateFor(meeting));
      persist();
    });

    socket.on('disconnect', () => {
      // We keep participant counts simple and do not prune on disconnect for MVP
    });

    // Admin: set durations in minutes
    socket.on('set_durations', ({ meetingId, adminToken, create, voting, discuss }) => {
      const mid = (meetingId || '').toUpperCase();
      const meeting = meetings.get(mid);
      if (!meeting) return;
      const authorized = adminToken && adminToken === meeting.adminToken;
      if (!authorized) return;
      function toMin(v, fallback) {
        const n = parseInt(v, 10);
        if (!Number.isFinite(n)) return fallback;
        return Math.max(1, Math.min(60, n));
      }
      const d = meeting.durations;
      if (create != null) d.create = toMin(create, d.create);
      if (voting != null) d.voting = toMin(voting, d.voting);
      if (discuss != null) d.discuss = toMin(discuss, d.discuss);
      io.to(mid).emit('state', stateFor(meeting));
      persist();
    });

    socket.on('set_vote_limit', ({ meetingId, adminToken, maxVotes }) => {
      const mid = (meetingId || '').toUpperCase();
      const meeting = meetings.get(mid);
      if (!meeting) return;
      const authorized = adminToken && adminToken === meeting.adminToken;
      if (!authorized) return;
      const n = parseInt(maxVotes, 10);
      if (!Number.isFinite(n)) return;
      const clamped = Math.max(1, Math.min(10, n));
      meeting.maxVotesPerParticipant = clamped;
      io.to(mid).emit('state', stateFor(meeting));
      persist();
    });

    // Admin: start a phase with optional minutes override
    socket.on('start_phase', ({ meetingId, adminToken, phase, minutes, topicId }) => {
      const mid = (meetingId || '').toUpperCase();
      const meeting = meetings.get(mid);
      if (!meeting) return;
      const authorized = adminToken && adminToken === meeting.adminToken;
      if (!authorized) return;
      if (!['create', 'voting', 'discuss'].includes(phase)) return;
      if (phase === 'discuss') {
        const topic = meeting.topics.find(t => t.id === topicId) || (meeting.currentTopicId && meeting.topics.find(t => t.id === meeting.currentTopicId));
        if (!topic) return;
        meeting.currentTopicId = topic.id;
      }
      const durMin = Number.isFinite(minutes) ? minutes : meeting.durations[phase];
      const ms = Math.max(60000, Math.min(60 * 60000, durMin * 60000));
      meeting.phase = phase;
      meeting.phaseEndsAt = Date.now() + ms;
      meeting.phasePaused = false;
      meeting.phaseRemainingMs = null;
      io.to(mid).emit('state', stateFor(meeting));
      scheduleTimer(mid);
      persist();
    });

    // Admin: add one minute to current phase timer
    socket.on('add_minute', ({ meetingId, adminToken }) => {
      const mid = (meetingId || '').toUpperCase();
      const meeting = meetings.get(mid);
      if (!meeting) return;
      const authorized = adminToken && adminToken === meeting.adminToken;
      if (!authorized) return;
      if (!meeting.phase) return;
      if (meeting.phasePaused) {
        meeting.phaseRemainingMs = Math.max(0, (meeting.phaseRemainingMs || 0) + 60000);
      } else if (meeting.phaseEndsAt) {
        meeting.phaseEndsAt += 60000;
      }
      io.to(mid).emit('state', stateFor(meeting));
      scheduleTimer(mid);
      persist();
    });

    // Admin: end current phase without advancing
    socket.on('end_phase', ({ meetingId, adminToken }) => {
      const mid = (meetingId || '').toUpperCase();
      const meeting = meetings.get(mid);
      if (!meeting) return;
      const authorized = adminToken && adminToken === meeting.adminToken;
      if (!authorized) return;
      meeting.phase = null;
      meeting.phaseEndsAt = null;
      meeting.phasePaused = false;
      meeting.phaseRemainingMs = null;
      io.to(mid).emit('state', stateFor(meeting));
      clearTimer(mid);
      persist();
    });

    // Admin: pause/resume controls
    socket.on('pause_phase', ({ meetingId, adminToken }) => {
      const mid = (meetingId || '').toUpperCase();
      const meeting = meetings.get(mid);
      if (!meeting) return;
      const authorized = adminToken && adminToken === meeting.adminToken;
      if (!authorized) return;
      if (!meeting.phase || meeting.phasePaused) return;
      const now = Date.now();
      meeting.phaseRemainingMs = Math.max(0, (meeting.phaseEndsAt || now) - now);
      meeting.phaseEndsAt = null;
      meeting.phasePaused = true;
      io.to(mid).emit('state', stateFor(meeting));
      clearTimer(mid);
      persist();
    });

    socket.on('resume_phase', ({ meetingId, adminToken }) => {
      const mid = (meetingId || '').toUpperCase();
      const meeting = meetings.get(mid);
      if (!meeting) return;
      const authorized = adminToken && adminToken === meeting.adminToken;
      if (!authorized) return;
      if (!meeting.phase || !meeting.phasePaused) return;
      const ms = Math.max(0, meeting.phaseRemainingMs || 0);
      meeting.phaseEndsAt = Date.now() + ms;
      meeting.phaseRemainingMs = null;
      meeting.phasePaused = false;
      io.to(mid).emit('state', stateFor(meeting));
      scheduleTimer(mid);
      persist();
    });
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
      meeting.phasePaused = true;
      meeting.phaseRemainingMs = 0;
      meeting.phaseEndsAt = null;
      io.to(meetingId).emit('state', stateFor(meeting));
      io.to(meetingId).emit('phase_expired', { phase: meeting.phase, meetingId });
      persist();
      clearTimer(meetingId);
    }, ms);
    timers.set(meetingId, handle);
  }

  // Restore persisted state at boot
  restore(scheduleTimer);

  function close() {
    for (const id of Array.from(timers.keys())) clearTimer(id);
    return new Promise((resolve) => {
      io.close(() => resolve());
    });
  }

  return { app, server, io, meetings, config, close };
}

module.exports = { createApp, configFromEnv, parseCookie };
