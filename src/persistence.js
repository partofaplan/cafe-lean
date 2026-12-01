// File-backed persistence for meetings (<dataDir>/state.json).
const fs = require('fs');
const path = require('path');
const { normalizeVoteRecordValue, COLUMNS, PHASES } = require('./meetings');
const { hashToken } = require('./security');

function createPersistence({ dataDir, meetings, config }) {
  const stateFile = path.join(dataDir, 'state.json');

  function serialize() {
    const out = {};
    for (const [id, m] of meetings.entries()) {
      out[id] = {
        id: m.id,
        adminTokenHash: m.adminTokenHash,
        topics: m.topics.map((t) => ({
          id: t.id, title: t.title, authorId: t.authorId, votes: t.votes, column: t.column, createdAt: t.createdAt,
        })),
        votesByParticipant: Array.from(m.votesByParticipant.entries()).map(([pid, record]) => (
          [pid, { topics: Array.from(record.entries()) }]
        )),
        durations: m.durations,
        phase: m.phase,
        phaseEndsAt: m.phaseEndsAt,
        phasePaused: m.phasePaused,
        phaseRemainingMs: m.phaseRemainingMs,
        currentTopicId: m.currentTopicId,
        createdAt: m.createdAt,
        lastActivityAt: m.lastActivityAt,
        maxVotesPerParticipant: m.maxVotesPerParticipant,
      };
    }
    return out;
  }

  function persist() {
    try {
      if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(serialize()), { mode: 0o600 });
    } catch (e) {
      console.error('Persist failed:', e);
    }
  }

  function reviveMeeting(id, m) {
    const topics = (Array.isArray(m.topics) ? m.topics : [])
      .filter((t) => t && typeof t.id === 'string' && typeof t.title === 'string')
      .map((t) => ({
        id: t.id,
        title: t.title,
        authorId: typeof t.authorId === 'string' ? t.authorId : null,
        votes: 0,
        column: COLUMNS.includes(t.column) ? t.column : 'todo',
        createdAt: Number(t.createdAt) || Date.now(),
      }));
    const byId = new Map(topics.map((t) => [t.id, t]));
    // Votes are rebuilt from the per-participant records so the two can never disagree.
    const votesByParticipant = new Map();
    for (const entry of Array.isArray(m.votesByParticipant) ? m.votesByParticipant : []) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
      const record = normalizeVoteRecordValue(entry[1]);
      for (const [topicId, count] of record) {
        const topic = byId.get(topicId);
        if (topic) topic.votes += count; else record.delete(topicId);
      }
      if (record.size > 0) votesByParticipant.set(entry[0], record);
    }
    const d = m.durations || {};
    return {
      id,
      // Older state files stored the token itself; keep only its hash from now on.
      adminTokenHash: typeof m.adminTokenHash === 'string' ? m.adminTokenHash : hashToken(m.adminToken || ''),
      legacyToken: typeof m.adminTokenHash !== 'string',
      topics,
      votesByParticipant,
      durations: {
        create: Number(d.create) || config.createMin,
        voting: Number(d.voting) || config.votingMin,
        discuss: Number(d.discuss) || config.discussMin,
      },
      phase: PHASES.includes(m.phase) ? m.phase : null,
      phaseEndsAt: Number(m.phaseEndsAt) || null,
      phasePaused: !!m.phasePaused,
      phaseRemainingMs: Number(m.phaseRemainingMs) || null,
      currentTopicId: byId.has(m.currentTopicId) ? m.currentTopicId : null,
      createdAt: Number(m.createdAt) || Date.now(),
      lastActivityAt: Number(m.lastActivityAt) || Number(m.createdAt) || Date.now(),
      maxVotesPerParticipant: Number(m.maxVotesPerParticipant) || config.maxVotes,
    };
  }

  // scheduleTimer(meetingId, ms) is called for meetings whose phase timer is still running.
  // Returns true if anything was upgraded from an older format and should be saved again.
  function restore(scheduleTimer) {
    let migrated = false;
    let raw;
    try {
      if (!fs.existsSync(stateFile)) return false;
      raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    } catch (e) {
      console.error('Restore failed:', e);
      return false;
    }
    if (!raw || typeof raw !== 'object') return false;
    for (const id of Object.keys(raw)) {
      try {
        if (!/^[A-Z0-9]{4,12}$/.test(id) || !raw[id] || typeof raw[id] !== 'object') continue;
        const meeting = reviveMeeting(id, raw[id]);
        if (meeting.legacyToken) migrated = true;
        delete meeting.legacyToken;
        // If a phase was active, reconcile timer
        if (meeting.phase) {
          const now = Date.now();
          if (meeting.phasePaused) {
            // Keep remaining as-is
          } else if (meeting.phaseEndsAt && meeting.phaseEndsAt > now) {
            // Continue running
            scheduleTimer(id, meeting.phaseEndsAt - now);
          } else if (meeting.phaseEndsAt && meeting.phaseEndsAt <= now) {
            // Expired while down: pause with 0 remaining
            meeting.phasePaused = true; meeting.phaseRemainingMs = 0; meeting.phaseEndsAt = null;
          }
        }
        meetings.set(id, meeting);
      } catch (e) {
        console.error(`Skipping unreadable meeting ${id}:`, e.message);
      }
    }
    return migrated;
  }

  return { serialize, persist, restore, stateFile };
}

module.exports = { createPersistence };
