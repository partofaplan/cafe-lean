// Meeting state helpers: vote records, meeting creation and the client-facing view.

function normalizeVoteRecordValue(value) {
  if (!value) return { total: 0, topics: new Map() };
  if (value instanceof Map) {
    // Map of topic -> count but no total yet
    const total = Array.from(value.values()).reduce((acc, n) => acc + (Number(n) || 0), 0);
    return { total, topics: new Map(value) };
  }
  if (value instanceof Set) {
    const topics = new Map();
    for (const topicId of value) {
      topics.set(topicId, (topics.get(topicId) || 0) + 1);
    }
    return { total: value.size, topics };
  }
  if (value?.topics instanceof Map) {
    const sum = Array.from(value.topics.values()).reduce((acc, n) => acc + (Number(n) || 0), 0);
    return { total: sum, topics: new Map(value.topics) };
  }
  if (Array.isArray(value?.topics)) {
    const topics = new Map();
    for (const [topicId, count] of value.topics) {
      const n = Number(count) || 0;
      if (n > 0 && typeof topicId === 'string') {
        topics.set(topicId, n);
      }
    }
    const sum = Array.from(topics.values()).reduce((acc, n) => acc + n, 0);
    return { total: sum, topics };
  }
  if (value && typeof value === 'object' && value.topics && typeof value.topics === 'object') {
    const topics = new Map();
    for (const key of Object.keys(value.topics)) {
      const n = Number(value.topics[key]) || 0;
      if (n > 0) topics.set(key, n);
    }
    const sum = Array.from(topics.values()).reduce((acc, n) => acc + n, 0);
    return { total: sum, topics };
  }
  if (Array.isArray(value)) {
    const topics = new Map();
    for (const topicId of value) {
      if (typeof topicId === 'string') {
        topics.set(topicId, (topics.get(topicId) || 0) + 1);
      }
    }
    return { total: value.length, topics };
  }
  return { total: 0, topics: new Map() };
}

function normalizeParticipantVotes(meeting, participantId) {
  if (!participantId) return null;
  const existing = meeting.votesByParticipant.get(participantId);
  if (!existing) return null;
  const normalized = normalizeVoteRecordValue(existing);
  if (
    meeting &&
    Array.isArray(meeting.topics) &&
    normalized &&
    normalized.total > 0 &&
    normalized.topics instanceof Map &&
    normalized.topics.size === 0
  ) {
    let recovered = 0;
    for (const topic of meeting.topics) {
      if (topic && topic.voters instanceof Map) {
        const count = Number(topic.voters.get(participantId)) || 0;
        if (count > 0 && typeof topic.id === 'string') {
          normalized.topics.set(topic.id, count);
          recovered += count;
        }
      }
    }
    if (recovered > 0) normalized.total = recovered;
  }
  meeting.votesByParticipant.set(participantId, normalized);
  return normalized;
}

function ensureParticipantVotes(meeting, participantId) {
  if (!participantId) return { total: 0, topics: new Map() };
  const existing = normalizeParticipantVotes(meeting, participantId);
  if (existing) return existing;
  const created = { total: 0, topics: new Map() };
  meeting.votesByParticipant.set(participantId, created);
  return created;
}

function votesRecordToPlainObject(record) {
  if (!record) return {};
  if (record.topics instanceof Map) {
    return Object.fromEntries(record.topics.entries());
  }
  if (Array.isArray(record.topics)) {
    const out = {};
    for (const [topicId, count] of record.topics) {
      const n = Number(count) || 0;
      if (n > 0 && typeof topicId === 'string') out[topicId] = n;
    }
    return out;
  }
  if (record.topics && typeof record.topics === 'object') {
    const out = {};
    for (const key of Object.keys(record.topics)) {
      const n = Number(record.topics[key]) || 0;
      if (n > 0) out[key] = n;
    }
    return out;
  }
  return {};
}

/**
 * Topic shape:
 * { id, title, authorId, votes: number, voters: Map<participantId, number>, column: 'todo'|'doing'|'done', createdAt }
 */

function newMeeting({ id, adminToken, config }) {
  return {
    id,
    adminToken,
    topics: [],
    participants: new Set(),
    votesByParticipant: new Map(),
    maxVotesPerParticipant: config.maxVotes,
    durations: { create: config.createMin, voting: config.votingMin, discuss: config.discussMin }, // minutes
    phase: null, // 'create' | 'voting' | 'discuss' | null
    phaseEndsAt: null,
    phasePaused: false,
    phaseRemainingMs: null,
    currentTopicId: null,
    createdAt: Date.now(),
  };
}

function meetingStateForClient(meeting, config) {
  const totalVotesCast = Array.from(meeting.votesByParticipant.values()).reduce((acc, rec) => {
    if (!rec) return acc;
    if (rec.total != null) return acc + rec.total;
    if (rec.size != null) return acc + rec.size; // legacy set support
    return acc;
  }, 0);
  return {
    id: meeting.id,
    topics: meeting.topics.map(t => ({
      id: t.id,
      title: t.title,
      votes: t.votes,
      column: t.column,
      createdAt: t.createdAt,
    })),
    // Provide only counts for privacy
    totals: {
      participants: meeting.participants.size,
      votesCast: totalVotesCast,
    },
    config: { maxVotesPerParticipant: meeting.maxVotesPerParticipant || config.maxVotes },
    phase: meeting.phase,
    phaseEndsAt: meeting.phaseEndsAt,
    phasePaused: meeting.phasePaused,
    phaseRemainingMs: meeting.phaseRemainingMs,
    now: Date.now(),
    durations: meeting.durations,
    currentTopicId: meeting.currentTopicId,
  };
}

module.exports = {
  normalizeVoteRecordValue,
  normalizeParticipantVotes,
  ensureParticipantVotes,
  votesRecordToPlainObject,
  newMeeting,
  meetingStateForClient,
};
