// File-backed persistence for meetings (data/state.json).
const fs = require('fs');
const path = require('path');
const { normalizeVoteRecordValue } = require('./meetings');

function createPersistence({ dataDir, meetings, config }) {
  const stateFile = path.join(dataDir, 'state.json');

  function serialize() {
    const out = {};
    for (const [id, m] of meetings.entries()) {
      out[id] = {
        id: m.id,
        adminToken: m.adminToken,
        topics: m.topics.map(t => ({
          id: t.id, title: t.title, votes: t.votes, column: t.column, createdAt: t.createdAt,
        })),
        participants: Array.from(m.participants),
        votesByParticipant: Array.from(m.votesByParticipant.entries()).map(([pid, record]) => {
          const normalized = normalizeVoteRecordValue(record);
          return [pid, { total: normalized.total, topics: Array.from(normalized.topics.entries()) }];
        }),
        durations: m.durations,
        phase: m.phase,
        phaseEndsAt: m.phaseEndsAt,
        phasePaused: m.phasePaused,
        phaseRemainingMs: m.phaseRemainingMs,
        currentTopicId: m.currentTopicId,
        createdAt: m.createdAt,
        maxVotesPerParticipant: m.maxVotesPerParticipant,
      };
    }
    return out;
  }

  function persist() {
    try {
      if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(serialize()));
    } catch (e) {
      console.error('Persist failed:', e);
    }
  }

  // scheduleTimer(meetingId, ms) is called for meetings whose phase timer is still running.
  function restore(scheduleTimer) {
    try {
      if (!fs.existsSync(stateFile)) return;
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      for (const id of Object.keys(raw)) {
        const m = raw[id];
        const meeting = {
          id: m.id,
          adminToken: m.adminToken,
          topics: (m.topics || []).map(t => ({ ...t, voters: new Map() })),
          participants: new Set(m.participants || []),
          votesByParticipant: new Map((m.votesByParticipant || []).map(([pid, value]) => {
            const normalized = normalizeVoteRecordValue(value);
            return [pid, normalized];
          })),
          durations: m.durations || { create: config.createMin, voting: config.votingMin, discuss: config.discussMin },
          phase: m.phase || null,
          phaseEndsAt: m.phaseEndsAt || null,
          phasePaused: !!m.phasePaused,
          phaseRemainingMs: m.phaseRemainingMs || null,
          currentTopicId: m.currentTopicId || null,
          createdAt: m.createdAt || Date.now(),
          maxVotesPerParticipant: m.maxVotesPerParticipant || config.maxVotes,
        };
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
      }
    } catch (e) {
      console.error('Restore failed:', e);
    }
  }

  return { serialize, persist, restore, stateFile };
}

module.exports = { createPersistence };
