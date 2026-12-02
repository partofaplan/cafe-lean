// File-backed persistence for meetings (<dataDir>/state.json).
const fs = require('fs');
const path = require('path');
const { normalizeVoteRecordValue, settleDiscussionTime, cleanTitle, COLUMNS, PHASES, NAME_MAX } = require('./meetings');

const DAY_MS = 24 * 60 * 60 * 1000;
const { hashToken } = require('./security');

function createPersistence({ dataDir, meetings, config, debounceMs = 200 }) {
  const stateFile = path.join(dataDir, 'state.json');

  function serialize() {
    const out = {};
    for (const [id, m] of meetings.entries()) {
      out[id] = {
        id: m.id,
        adminTokenHash: m.adminTokenHash,
        topics: m.topics.map((t) => ({
          id: t.id, title: t.title, authorId: t.authorId, votes: t.votes, column: t.column, createdAt: t.createdAt,
          notes: t.notes || '', discussedMs: t.discussedMs || 0, doneAt: t.doneAt || null, partly: !!t.partly,
        })),
        votesByParticipant: Array.from(m.votesByParticipant.entries()).map(([pid, record]) => (
          [pid, { topics: Array.from(record.entries()) }]
        )),
        durations: m.durations,
        phase: m.phase,
        phaseEndsAt: m.phaseEndsAt,
        phasePaused: m.phasePaused,
        phaseRemainingMs: m.phaseRemainingMs,
        phaseTotalMs: m.phaseTotalMs,
        currentTopicId: m.currentTopicId,
        endedAt: m.endedAt,
        lastPhase: m.lastPhase,
        name: m.name || '',
        hideVotes: !!m.hideVotes,
        votesRevealed: m.votesRevealed !== false,
        discussingSince: m.discussingSince,
        createdAt: m.createdAt,
        lastActivityAt: m.lastActivityAt,
        maxVotesPerParticipant: m.maxVotesPerParticipant,
      };
    }
    return out;
  }

  let pending = null;

  // Writes to a temp file and renames it over the old one, so a crash mid-write
  // can never leave a truncated state file behind.
  function flush() {
    if (pending) { clearTimeout(pending); pending = null; }
    const tmpFile = `${stateFile}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(tmpFile, JSON.stringify(serialize()), { mode: 0o600 });
      fs.renameSync(tmpFile, stateFile);
    } catch (e) {
      console.error('Persist failed:', e);
      try { fs.unlinkSync(tmpFile); } catch { /* nothing to clean up */ }
    }
  }

  // Coalesces bursts of changes (a room full of people voting) into one write.
  function persist() {
    if (pending) return;
    pending = setTimeout(flush, debounceMs);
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
        notes: typeof t.notes === 'string' ? t.notes.slice(0, 8000) : '',
        discussedMs: Math.min(DAY_MS, Math.max(0, Number(t.discussedMs) || 0)),
        doneAt: Number(t.doneAt) || null,
        partly: t.partly === true && t.column === 'done',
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
      phaseTotalMs: Number(m.phaseTotalMs) || null,
      currentTopicId: byId.has(m.currentTopicId) ? m.currentTopicId : null,
      endedAt: Number(m.endedAt) || null,
      lastPhase: PHASES.includes(m.lastPhase) ? m.lastPhase : (PHASES.includes(m.phase) ? m.phase : null),
      name: (typeof m.name === 'string' && cleanTitle(m.name, NAME_MAX)) || '',
      hideVotes: m.hideVotes === true,
      votesRevealed: m.votesRevealed !== false,
      discussingSince: Number(m.discussingSince) || null,
      continueVote: null,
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
      const text = fs.readFileSync(stateFile, 'utf8');
      if (!text.trim()) return false; // a new, empty file is not an error
      raw = JSON.parse(text);
    } catch (e) {
      console.error('Restore failed:', e);
      // Keep the unreadable file for inspection: the next save would otherwise overwrite it.
      try { fs.copyFileSync(stateFile, `${stateFile}.corrupt-${Date.now()}`); } catch { /* best effort */ }
      return false;
    }
    if (!raw || typeof raw !== 'object') return false;
    for (const id of Object.keys(raw)) {
      try {
        if (!/^[A-Z0-9]{4,12}$/.test(id) || !raw[id] || typeof raw[id] !== 'object') continue;
        const meeting = reviveMeeting(id, raw[id]);
        if (meeting.legacyToken) migrated = true;
        delete meeting.legacyToken;
        // The meeting must be registered before its timer is scheduled: the scheduler looks it up.
        meetings.set(id, meeting);
        // If a phase was active, reconcile timer
        if (meeting.phase && !meeting.phasePaused) {
          const now = Date.now();
          if (meeting.phaseEndsAt && meeting.phaseEndsAt > now) {
            // Continue running
            scheduleTimer(id, meeting.phaseEndsAt - now);
          } else {
            // Expired while down (or no end time recorded): count the discussion up to the
            // moment its timer ended, then pause with 0 remaining
            settleDiscussionTime(meeting, meeting.phaseEndsAt || Date.now());
            meeting.phasePaused = true; meeting.phaseRemainingMs = 0; meeting.phaseEndsAt = null;
          }
        }
        // The discussion clock only ever runs alongside a running discussion timer
        if (!(meeting.phase === 'discuss' && !meeting.phasePaused)) meeting.discussingSince = null;
        // A discussion whose time is up is waiting on the room's keep-going answer; answers
        // given before the restart are not kept, so the question simply opens again.
        if (meeting.phase === 'discuss' && meeting.phasePaused && !meeting.phaseRemainingMs) meeting.continueVote = new Map();
      } catch (e) {
        console.error(`Skipping unreadable meeting ${id}:`, e.message);
      }
    }
    return migrated;
  }

  return { serialize, persist, flush, restore, stateFile };
}

module.exports = { createPersistence };
