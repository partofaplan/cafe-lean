// Meeting state and rules. Every rule function takes a meeting, changes it in place and
// returns { ok: true, ... } or { ok: false, error } so callers can report why nothing happened.

const COLUMNS = ['todo', 'doing', 'done'];
const PHASES = ['create', 'voting', 'discuss'];
const TITLE_MAX = 200;
const NAME_MAX = 80; // an optional meeting name, shown in headers and on the summary
const NOTES_MAX = 2000;

const ok = (extra) => ({ ok: true, ...extra });
const fail = (error) => ({ ok: false, error });

/**
 * Meeting: { id, adminTokenHash, topics: Topic[], votesByParticipant: Map<participantId, Map<topicId, count>>,
 *            maxVotesPerParticipant, durations, phase, phaseEndsAt, phasePaused, phaseRemainingMs, phaseTotalMs,
 *            currentTopicId, endedAt, createdAt, lastActivityAt,
 *            hideVotes, continueVote: null | Map<participantId, 'up'|'neutral'|'down'> }
 * Topic:   { id, title, authorId, votes, column: 'todo'|'doing'|'done', createdAt, notes, discussedMs,
 *            partly: true when the meeting ended while it was being discussed }
 * discussingSince: when the current topic's discussion clock last started running (null if stopped)
 */
function newMeeting({ id, adminTokenHash, config }) {
  const now = Date.now();
  return {
    id,
    adminTokenHash,
    name: '', // optional, set by the host
    topics: [],
    votesByParticipant: new Map(),
    maxVotesPerParticipant: config.maxVotes,
    durations: { create: config.createMin, voting: config.votingMin, discuss: config.discussMin }, // minutes
    phase: null, // 'create' | 'voting' | 'discuss' | null
    phaseEndsAt: null,
    phasePaused: false,
    phaseRemainingMs: null,
    phaseTotalMs: null, // full length of the current timer, for progress bars
    currentTopicId: null,
    endedAt: null, // set when the facilitator ends the meeting
    lastPhase: null, // the most recent phase that ran, kept after it ends
    hideVotes: config.hideVotes !== false, // keep vote counts secret until voting ends (on unless switched off)
    votesRevealed: true, // false from the start of a hidden vote until a discussion starts or the meeting ends
    continueVote: null, // open while a discussion's time is up: keep going or move on?
    discussingSince: null,
    createdAt: now,
    lastActivityAt: now,
  };
}

// Reads vote records in any shape earlier versions wrote to disk and returns Map<topicId, count>.
function normalizeVoteRecordValue(value) {
  const topics = new Map();
  const add = (topicId, count) => {
    const n = Math.floor(Number(count)) || 0;
    if (typeof topicId === 'string' && n > 0) topics.set(topicId, (topics.get(topicId) || 0) + n);
  };
  if (!value) return topics;
  if (value instanceof Map) { for (const [k, v] of value) add(k, v); return topics; }
  if (value instanceof Set || Array.isArray(value)) { for (const k of value) add(k, 1); return topics; }
  const inner = value.topics;
  if (inner instanceof Map || Array.isArray(inner)) { for (const [k, v] of inner) add(k, v); return topics; }
  if (inner && typeof inner === 'object') { for (const k of Object.keys(inner)) add(k, inner[k]); }
  return topics;
}

function votesUsed(meeting, participantId) {
  const record = meeting.votesByParticipant.get(participantId);
  if (!record) return 0;
  let total = 0;
  for (const n of record.values()) total += n;
  return total;
}

function participantVotes(meeting, participantId) {
  const record = meeting.votesByParticipant.get(participantId);
  return {
    topicCounts: record ? Object.fromEntries(record) : {},
    max: meeting.maxVotesPerParticipant,
    continueChoice: (meeting.continueVote && meeting.continueVote.get(participantId)) || null,
    // Which topics this participant wrote, so their own screen can offer edit and delete.
    // Authorship is never sent to anyone else.
    myTopicIds: meeting.topics.filter((t) => t.authorId === participantId).map((t) => t.id),
  };
}

function findTopic(meeting, topicId) {
  if (typeof topicId !== 'string') return null;
  return meeting.topics.find((t) => t.id === topicId) || null;
}

// Whether `phase` is the current phase and its time has not run out. A paused timer with time
// left still counts as open (the clock is stopped, the activity is not); an expired one does not.
function phaseOpen(meeting, phase) {
  if (meeting.phase !== phase) return false;
  if (meeting.phasePaused) return (meeting.phaseRemainingMs || 0) > 0;
  return !meeting.phaseEndsAt || meeting.phaseEndsAt > Date.now();
}

// Trims, removes control and invisible characters and caps the length. Returns null if nothing
// visible is left. Direction overrides and zero-width characters are dropped so a title cannot
// be blank-looking or visually reordered; the cap counts whole characters, never half an emoji.
// Zero-width joiners stay: family and flag emoji, Persian and Indic text depend on them.
function cleanTitle(raw, max = TITLE_MAX) {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const visible = raw.slice(0, 4000).replace(/[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ');
  const title = Array.from(visible.replace(/\s+/g, ' ').trim()).slice(0, max).join('').trim();
  // Joiners are kept (emoji sequences and several scripts need them), but they are not content
  return title.replace(/[\u200c\u200d]/g, '').trim() ? title : null;
}

// ----- Time spent per topic -----
// The discussion clock for the current topic runs only while the discuss timer is running.
// Every rule that stops, restarts or re-targets that timer settles the time first.
function settleDiscussionTime(meeting, now = Date.now()) {
  if (meeting.discussingSince) {
    const topic = findTopic(meeting, meeting.currentTopicId);
    // Time after the timer's end does not count: the room was waiting, not discussing.
    const until = meeting.phaseEndsAt ? Math.min(now, meeting.phaseEndsAt) : now;
    if (topic) topic.discussedMs = (topic.discussedMs || 0) + Math.max(0, until - meeting.discussingSince);
  }
  meeting.discussingSince = null;
}

function startDiscussionClock(meeting, now = Date.now()) {
  meeting.discussingSince = meeting.phase === 'discuss' && !meeting.phasePaused ? now : null;
}

// Notes may span lines; otherwise cleaned like titles.
function cleanNotes(raw) {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const text = raw.slice(0, 20000).replace(/[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return Array.from(text).slice(0, NOTES_MAX).join('').trim();
}

// A topic the group has already acted on (voted for, discussed, annotated or moved) is no longer
// only its author's: in a second round of collecting, the author cannot rewrite or remove it.
function topicInUse(topic) {
  return topic.column !== 'todo' || topic.votes > 0 || !!topic.notes || (topic.discussedMs || 0) > 0;
}

// Participants may reword their own topic while topics are being collected; the facilitator
// may reword any topic at any time.
function editTopic(meeting, topicId, rawTitle, { participantId = null, byFacilitator = false } = {}) {
  const topic = findTopic(meeting, topicId);
  if (!topic) return fail('unknown_topic');
  if (!byFacilitator) {
    if (!participantId || topic.authorId !== participantId) return fail('not_yours');
    if (meeting.phase !== 'create') return fail('not_create_phase');
    if (!phaseOpen(meeting, 'create')) return fail('time_up');
    if (topicInUse(topic)) return fail('topic_locked');
  }
  const title = cleanTitle(rawTitle);
  if (!title) return fail('invalid_title');
  topic.title = title;
  return ok();
}

// The same rule for taking a topic back.
function withdrawTopic(meeting, topicId, participantId) {
  const topic = findTopic(meeting, topicId);
  if (!topic) return fail('unknown_topic');
  if (!participantId || topic.authorId !== participantId) return fail('not_yours');
  if (meeting.phase !== 'create') return fail('not_create_phase');
  if (!phaseOpen(meeting, 'create')) return fail('time_up');
  if (topicInUse(topic)) return fail('topic_locked');
  return deleteTopic(meeting, topicId);
}

// Facilitator's notes and action items for a topic. An empty string clears them.
function setNotes(meeting, topicId, rawNotes) {
  const topic = findTopic(meeting, topicId);
  if (!topic) return fail('unknown_topic');
  const notes = cleanNotes(rawNotes);
  if (notes === null) return fail('invalid_notes');
  topic.notes = notes;
  return ok();
}

const FACILITATOR = 'facilitator'; // authorId for topics the facilitator adds

// Participants add topics while topics are being collected. The facilitator may add one at
// any time (a late idea, or on behalf of someone without a device).
function addTopic(meeting, authorId, rawTitle, { limits, makeId, byFacilitator = false }) {
  if (!byFacilitator && meeting.phase !== 'create') return fail('not_create_phase');
  if (!byFacilitator && !phaseOpen(meeting, 'create')) return fail('time_up');
  const title = cleanTitle(rawTitle);
  if (!title) return fail('invalid_title');
  // The same person adding the same waiting topic again gets the one that is already there.
  // This makes a retry safe when the first answer was lost on a bad connection.
  const author = byFacilitator ? FACILITATOR : authorId;
  const same = meeting.topics.find((t) => t.authorId === author && t.column === 'todo' && t.title === title);
  if (same) return ok({ topicId: same.id, duplicate: true });
  if (meeting.topics.length >= limits.maxTopics) return fail('meeting_full');
  if (!byFacilitator) {
    const mine = meeting.topics.filter((t) => t.authorId === authorId).length;
    if (mine >= limits.maxTopicsPerParticipant) return fail('too_many_topics');
  }
  const topic = { id: makeId(), title, authorId: byFacilitator ? FACILITATOR : authorId, votes: 0, column: 'todo', createdAt: Date.now(), notes: '', discussedMs: 0 };
  meeting.topics.push(topic);
  return ok({ topicId: topic.id });
}

function castVote(meeting, participantId, topicId) {
  if (meeting.phase !== 'voting') return fail('voting_closed');
  if (!phaseOpen(meeting, 'voting')) return fail('time_up');
  const topic = findTopic(meeting, topicId);
  if (!topic) return fail('unknown_topic');
  if (topic.column !== 'todo') return fail('topic_closed');
  if (votesUsed(meeting, participantId) >= meeting.maxVotesPerParticipant) return fail('no_votes_left');
  let record = meeting.votesByParticipant.get(participantId);
  if (!record) { record = new Map(); meeting.votesByParticipant.set(participantId, record); }
  record.set(topic.id, (record.get(topic.id) || 0) + 1);
  topic.votes += 1;
  return ok();
}

function removeVote(meeting, participantId, topicId) {
  // Votes are final once voting closes; otherwise they could be pulled mid-discussion and never re-cast.
  if (meeting.phase !== 'voting') return fail('voting_closed');
  if (!phaseOpen(meeting, 'voting')) return fail('time_up');
  const topic = findTopic(meeting, topicId);
  if (!topic) return fail('unknown_topic');
  const record = meeting.votesByParticipant.get(participantId);
  const count = record ? record.get(topic.id) || 0 : 0;
  if (count <= 0) return fail('no_vote_to_remove');
  if (count === 1) record.delete(topic.id); else record.set(topic.id, count - 1);
  if (record.size === 0) meeting.votesByParticipant.delete(participantId);
  topic.votes = Math.max(0, topic.votes - 1);
  return ok();
}

function moveTopic(meeting, topicId, column) {
  if (!COLUMNS.includes(column)) return fail('invalid_column');
  const topic = findTopic(meeting, topicId);
  if (!topic) return fail('unknown_topic');
  meeting.endedAt = null; // a facilitator who is still moving topics has not finished
  settleDiscussionTime(meeting);
  if (column === 'doing') {
    // One topic is discussed at a time: bringing in another finishes the previous one.
    finishDiscussedTopics(meeting, topic.id);
    if (meeting.phase === 'discuss' && meeting.currentTopicId !== topic.id) endPhase(meeting);
    setColumn(topic, 'doing');
    meeting.currentTopicId = topic.id;
  } else {
    setColumn(topic, column);
    if (meeting.currentTopicId === topic.id) clearCurrentTopic(meeting);
  }
  startDiscussionClock(meeting); // a move that left the discussion running keeps the clock going
  return ok();
}

function finishDiscussedTopics(meeting, exceptId) {
  for (const t of meeting.topics) {
    if (t.column === 'doing' && t.id !== exceptId) setColumn(t, 'done');
  }
}

// Changes a topic's column and records when it was finished, so a summary can list topics
// in the order the meeting got through them.
function setColumn(topic, column) {
  topic.column = column;
  topic.doneAt = column === 'done' ? (topic.doneAt || Date.now()) : null;
  topic.partly = false; // moved on purpose: whatever it is now, it is that
}

// The topic that should be discussed next: most votes first, then the oldest.
function topTopic(meeting) {
  return meeting.topics
    .filter((t) => t.column === 'todo')
    .sort((a, b) => b.votes - a.votes || a.createdAt - b.createdAt)[0] || null;
}

// One step for "we are done with this, what is next": finishes whatever is being discussed,
// brings in the top remaining topic and starts its timer. With nothing left, the timer stops.
// `from` is the topic the caller saw as current. When two facilitator devices press the button
// at the same moment, the second request is stale and must not skip a topic.
function nextTopic(meeting, { from } = {}) {
  if (from !== undefined && (from || null) !== (meeting.currentTopicId || null)) return fail('stale');
  settleDiscussionTime(meeting);
  const next = topTopic(meeting);
  const discussing = meeting.phase === 'discuss' || meeting.topics.some((t) => t.column === 'doing');
  // With nothing to move on to and nothing being discussed there is no "next": do not end
  // the collecting or voting step by accident.
  if (!next && !discussing) return fail('no_topic');
  finishDiscussedTopics(meeting, null);
  meeting.currentTopicId = null;
  if (!next) {
    endPhase(meeting);
    meeting.votesRevealed = true;
    return ok({ topicId: null });
  }
  startPhase(meeting, { phase: 'discuss', topicId: next.id });
  return ok({ topicId: next.id });
}

// Undo "End meeting" without starting any timer.
function reopenMeeting(meeting) {
  if (!meeting.endedAt) return fail('not_ended');
  meeting.endedAt = null;
  return ok();
}

function endMeeting(meeting) {
  meeting.votesRevealed = true;
  settleDiscussionTime(meeting);
  // A topic still being talked about when the meeting ends was not finished: it is recorded
  // as partly discussed, not done
  for (const t of meeting.topics) {
    if (t.column === 'doing') { setColumn(t, 'done'); t.partly = true; }
  }
  meeting.currentTopicId = null;
  endPhase(meeting);
  meeting.endedAt = Date.now();
  return ok();
}

// The topic under discussion is gone (finished, moved back or deleted): a discussion timer
// with nothing to discuss makes no sense, so the discussion phase ends with it.
function clearCurrentTopic(meeting) {
  meeting.currentTopicId = null;
  if (meeting.phase === 'discuss') endPhase(meeting);
}

function deleteTopic(meeting, topicId) {
  const topic = findTopic(meeting, topicId);
  if (!topic) return fail('unknown_topic');
  settleDiscussionTime(meeting);
  meeting.topics = meeting.topics.filter((t) => t.id !== topic.id);
  const voters = []; // participants who get votes back and need to be told
  for (const [participantId, record] of meeting.votesByParticipant) {
    if (record.delete(topic.id)) voters.push(participantId);
    if (record.size === 0) meeting.votesByParticipant.delete(participantId);
  }
  if (meeting.currentTopicId === topic.id) clearCurrentTopic(meeting);
  startDiscussionClock(meeting);
  return ok({ voters });
}

// Two topics that are the same thing: the second is folded into the first. Votes move with it
// (each person's votes on both are added together, so nobody gains or loses any), notes are
// joined, and the merged topic takes the title the host chose. Both must still be waiting.
function mergeTopics(meeting, { sourceId, targetId, title }) {
  if (meeting.endedAt) return fail('meeting_ended');
  const source = findTopic(meeting, sourceId);
  const target = findTopic(meeting, targetId);
  if (!source || !target) return fail('unknown_topic');
  if (source.id === target.id) return fail('same_topic');
  if (source.column !== 'todo' || target.column !== 'todo') return fail('topic_closed');
  const newTitle = title === undefined || title === null || title === '' ? target.title : cleanTitle(title);
  if (!newTitle) return fail('invalid_title');
  const voters = [];
  for (const [participantId, record] of meeting.votesByParticipant) {
    const moved = record.get(source.id);
    if (!moved) continue;
    record.delete(source.id);
    record.set(target.id, (record.get(target.id) || 0) + moved);
    voters.push(participantId);
  }
  target.votes += source.votes;
  target.title = newTitle;
  const notes = [target.notes, source.notes].filter(Boolean).join('\n');
  target.notes = notes ? (cleanNotes(notes) || '') : '';
  meeting.topics = meeting.topics.filter((t) => t.id !== source.id);
  return ok({ voters, topicId: target.id });
}

// How two topic titles compare for "a similar topic already exists": the same words, ignoring
// case, spacing, punctuation and accents, or nearly the same set of words.
function topicKey(title) {
  return String(title || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/(\d)[.,:/](?=\d)/g, '$1x').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
function similarTitles(a, b) {
  const x = topicKey(a); const y = topicKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const wx = new Set(x.split(' ')); const wy = new Set(y.split(' '));
  if (wx.size < 3 || wy.size < 3) return false;
  // Numbers carry meaning ("standup at 9" is not "standup at 10", "from 9 to 10" is not
  // "from 10 to 9", "1.2" is not "2.1"): the same numbers, in the same order
  const numbers = (key) => key.split(' ').filter((w) => /\d/.test(w)).join(' ');
  if (numbers(x) !== numbers(y)) return false;
  let shared = 0;
  for (const w of wx) if (wy.has(w)) shared += 1;
  return shared / (wx.size + wy.size - shared) >= 0.75;
}

function toInt(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return NaN;
  return parseInt(value, 10);
}

function setDurations(meeting, { create, voting, discuss }) {
  const clamp = (value, fallback) => {
    const n = toInt(value);
    return Number.isFinite(n) ? Math.max(1, Math.min(60, n)) : fallback;
  };
  const d = meeting.durations;
  if (create != null) d.create = clamp(create, d.create);
  if (voting != null) d.voting = clamp(voting, d.voting);
  if (discuss != null) d.discuss = clamp(discuss, d.discuss);
  return ok();
}

function setVoteLimit(meeting, maxVotes) {
  const n = toInt(maxVotes);
  if (!Number.isFinite(n)) return fail('invalid_number');
  meeting.maxVotesPerParticipant = Math.max(1, Math.min(10, n));
  return ok();
}

function startPhase(meeting, { phase, minutes, topicId }, { minMs = 60_000 } = {}) {
  if (!PHASES.includes(phase)) return fail('invalid_phase');
  settleDiscussionTime(meeting);
  if (phase === 'discuss') {
    const topic = findTopic(meeting, topicId) || findTopic(meeting, meeting.currentTopicId);
    if (!topic) return fail('no_topic');
    finishDiscussedTopics(meeting, topic.id);
    setColumn(topic, 'doing');
    meeting.currentTopicId = topic.id;
  } else {
    // Going back to collecting or voting: a topic that was being discussed is not finished,
    // so it returns to the list (where it can be voted on) instead of staying "discussing".
    for (const t of meeting.topics) if (t.column === 'doing') setColumn(t, 'todo');
    meeting.currentTopicId = null;
  }
  const durationMin = (typeof minutes === 'number' && Number.isFinite(minutes)) ? minutes : meeting.durations[phase];
  const ms = Math.max(minMs, Math.min(60 * 60_000, Math.round(durationMin * 60_000)));
  // Hidden totals stay hidden from the moment voting starts until the group moves on to
  // discussing: stopping the timer or going back to collecting must not reveal them early.
  if (phase === 'voting' && meeting.hideVotes) meeting.votesRevealed = false;
  if (phase === 'discuss') meeting.votesRevealed = true;
  meeting.phase = phase;
  meeting.lastPhase = phase;
  meeting.phaseEndsAt = Date.now() + ms;
  meeting.phasePaused = false;
  meeting.phaseRemainingMs = null;
  meeting.phaseTotalMs = ms;
  meeting.endedAt = null; // starting anything reopens an ended meeting
  meeting.continueVote = null;
  startDiscussionClock(meeting);
  return ok();
}

const MAX_PHASE_MS = 6 * 60 * 60_000;

function addMinute(meeting) {
  if (!meeting.phase) return fail('no_phase');
  const now = Date.now();
  const restarted = meeting.phasePaused && (meeting.phaseRemainingMs || 0) <= 0;
  if (restarted) {
    // Time had run out: one more minute means the clock starts again, not a paused minute.
    meeting.phaseEndsAt = now + 60_000;
    meeting.phasePaused = false;
    meeting.phaseRemainingMs = null;
    meeting.continueVote = null; // the room's answer was "keep going"; ask again next time
    startDiscussionClock(meeting, now);
  } else if (meeting.phasePaused) {
    meeting.phaseRemainingMs = Math.min(MAX_PHASE_MS, meeting.phaseRemainingMs + 60_000);
  } else {
    // If the end has just passed and the server has not noticed yet, the gap is not discussion time
    const missedEnd = !!meeting.phaseEndsAt && meeting.phaseEndsAt <= now;
    if (missedEnd) settleDiscussionTime(meeting, now);
    meeting.phaseEndsAt = Math.min(now + MAX_PHASE_MS, Math.max(now, meeting.phaseEndsAt || now) + 60_000);
    if (missedEnd) startDiscussionClock(meeting, now);
  }
  if (restarted) {
    // A fresh one-minute countdown: its progress bar starts empty, not half full
    meeting.phaseTotalMs = 60_000;
  } else {
    // State saved by older versions has no total; start from the configured length.
    const baseTotal = meeting.phaseTotalMs || (meeting.durations[meeting.phase] || 0) * 60_000;
    meeting.phaseTotalMs = Math.min(MAX_PHASE_MS, baseTotal + 60_000);
  }
  return ok();
}

function endPhase(meeting) {
  settleDiscussionTime(meeting);
  meeting.phase = null;
  meeting.phaseEndsAt = null;
  meeting.phasePaused = false;
  meeting.phaseRemainingMs = null;
  meeting.phaseTotalMs = null;
  meeting.continueVote = null;
  return ok();
}

function pausePhase(meeting) {
  if (!meeting.phase || meeting.phasePaused) return fail('not_running');
  settleDiscussionTime(meeting);
  const now = Date.now();
  // Time has already run out (the server's own timer is a moment behind): that is an expiry, not a pause
  if (meeting.phaseEndsAt && meeting.phaseEndsAt <= now) { expirePhase(meeting); return ok(); }
  meeting.phaseRemainingMs = Math.max(0, (meeting.phaseEndsAt || now) - now);
  meeting.phaseEndsAt = null;
  meeting.phasePaused = true;
  return ok();
}

function resumePhase(meeting) {
  if (!meeting.phase || !meeting.phasePaused) return fail('not_paused');
  if ((meeting.phaseRemainingMs || 0) <= 0) return fail('time_up'); // nothing left to resume; add a minute instead
  meeting.phaseEndsAt = Date.now() + Math.max(0, meeting.phaseRemainingMs || 0);
  meeting.phaseRemainingMs = null;
  meeting.phasePaused = false;
  startDiscussionClock(meeting);
  return ok();
}

// The timer ran out: the phase stays current but is paused at zero until the facilitator decides.
function expirePhase(meeting) {
  settleDiscussionTime(meeting);
  meeting.phasePaused = true;
  meeting.phaseRemainingMs = 0;
  meeting.phaseEndsAt = null;
  // When a discussion runs out of time, the room is asked whether to keep going.
  meeting.continueVote = meeting.phase === 'discuss' ? new Map() : null;
}

// ----- Undo for the last step -----
// Before each step of the meeting (a phase starting or stopping, the next topic, a topic moved,
// the end) the parts of the meeting that the step can change are copied. For a short while the
// host can put them back. Topics, votes and notes added in the meantime are kept; the clock
// carries on from where it was when the step was taken.
const UNDO_MS = 10_000;
function snapshotStep(meeting, label, now = Date.now()) {
  const running = meeting.phase && !meeting.phasePaused && meeting.phaseEndsAt;
  const runningFor = (t) => (meeting.discussingSince && meeting.currentTopicId === t.id
    ? Math.max(0, Math.min(now, meeting.phaseEndsAt || now) - meeting.discussingSince) : 0);
  return {
    label,
    until: now + UNDO_MS,
    phase: meeting.phase,
    phasePaused: meeting.phasePaused,
    remainingMs: running ? Math.max(0, meeting.phaseEndsAt - now) : meeting.phaseRemainingMs,
    phaseTotalMs: meeting.phaseTotalMs,
    currentTopicId: meeting.currentTopicId,
    lastPhase: meeting.lastPhase,
    endedAt: meeting.endedAt,
    votesRevealed: meeting.votesRevealed,
    discussing: !!meeting.discussingSince,
    continueVote: meeting.continueVote ? new Map(meeting.continueVote) : null,
    topics: new Map(meeting.topics.map((t) => [t.id, {
      column: t.column, doneAt: t.doneAt || null, discussedMs: (t.discussedMs || 0) + runningFor(t), partly: !!t.partly,
    }])),
  };
}
function undoStep(meeting, now = Date.now()) {
  const snap = meeting.undo;
  meeting.undo = null;
  if (!snap || now > snap.until) return fail('nothing_to_undo');
  for (const t of meeting.topics) {
    const before = snap.topics.get(t.id);
    if (!before) continue; // added since: stays as it is
    t.column = before.column; t.doneAt = before.doneAt; t.discussedMs = before.discussedMs; t.partly = before.partly;
  }
  meeting.phase = snap.phase;
  meeting.phasePaused = snap.phasePaused;
  meeting.phaseTotalMs = snap.phaseTotalMs;
  if (snap.phase && !snap.phasePaused) { meeting.phaseEndsAt = now + (snap.remainingMs || 0); meeting.phaseRemainingMs = null; } else { meeting.phaseEndsAt = null; meeting.phaseRemainingMs = snap.remainingMs; }
  meeting.currentTopicId = findTopic(meeting, snap.currentTopicId) ? snap.currentTopicId : null;
  meeting.lastPhase = snap.lastPhase;
  meeting.endedAt = snap.endedAt;
  // Undo can hide totals again but never reveal them: undoing "Start voting" after people have
  // voted must not show counts that were hidden while they voted
  meeting.votesRevealed = snap.votesRevealed && meeting.votesRevealed;
  meeting.continueVote = snap.continueVote;
  meeting.discussingSince = snap.discussing && meeting.currentTopicId ? now : null;
  // The topic that was being discussed has since been deleted: no clock runs for nothing
  if (meeting.phase === 'discuss' && !meeting.currentTopicId) {
    meeting.phase = null; meeting.phaseEndsAt = null; meeting.phasePaused = false;
    meeting.phaseRemainingMs = null; meeting.phaseTotalMs = null; meeting.continueVote = null;
    meeting.lastPhase = 'discuss';
  }
  return ok({ label: snap.label });
}

const CONTINUE_CHOICES = ['up', 'neutral', 'down']; // keep going / not sure / move on

// One answer per participant; answering again changes it.
function castContinueVote(meeting, participantId, choice) {
  if (!meeting.continueVote) return fail('no_continue_vote');
  if (!CONTINUE_CHOICES.includes(choice)) return fail('invalid_choice');
  meeting.continueVote.set(participantId, choice);
  return ok();
}

function continueTally(meeting) {
  if (!meeting.continueVote) return null;
  const tally = { up: 0, neutral: 0, down: 0 };
  for (const choice of meeting.continueVote.values()) tally[choice] += 1;
  return tally;
}

function setOptions(meeting, { hideVotes, name }) {
  // Validate everything before changing anything
  let cleanName;
  if (name !== undefined) {
    if (typeof name !== 'string') return fail('invalid_option');
    cleanName = name.trim() === '' ? '' : cleanTitle(name, NAME_MAX);
    if (cleanName === null) return fail('invalid_option');
  }
  if (hideVotes !== undefined && typeof hideVotes !== 'boolean') return fail('invalid_option');
  if (cleanName !== undefined) meeting.name = cleanName;
  if (hideVotes !== undefined) {
    if (typeof hideVotes !== 'boolean') return fail('invalid_option');
    // Switching it on while people are voting hides from now on; switching it off is the
    // facilitator choosing to show the totals.
    if (hideVotes && !meeting.hideVotes && meeting.phase === 'voting') meeting.votesRevealed = false;
    if (!hideVotes) meeting.votesRevealed = true;
    meeting.hideVotes = hideVotes;
  }
  return ok();
}

// What every client in the room may see. No tokens, no participant ids, no authorship.
function meetingStateForClient(meeting, { participants = 0, people = [] } = {}) {
  const votesHidden = !!meeting.hideVotes && meeting.votesRevealed === false;
  let votesCast = 0;
  for (const record of meeting.votesByParticipant.values()) {
    for (const n of record.values()) votesCast += n;
  }
  return {
    id: meeting.id,
    name: meeting.name || '',
    topics: meeting.topics.map((t) => ({
      id: t.id,
      title: t.title,
      // Hidden counts are withheld here, on the server, so no client can peek.
      votes: votesHidden ? null : t.votes,
      column: t.column,
      createdAt: t.createdAt,
      notes: t.notes || '',
      discussedMs: t.discussedMs || 0,
      doneAt: t.doneAt || null,
      partly: !!t.partly,
    })),
    // `voters` is how many different people the votes came from, so a facilitator can spot
    // a tally that does not match the room.
    totals: { participants, votesCast, voters: meeting.votesByParticipant.size },
    // Who is in the room right now, by nickname (never linked to topics or votes)
    people,
    config: { maxVotesPerParticipant: meeting.maxVotesPerParticipant, hideVotes: !!meeting.hideVotes, reactions: !meeting.reactionsOff },
    votesHidden,
    continueVote: continueTally(meeting),
    phase: meeting.phase,
    phaseEndsAt: meeting.phaseEndsAt,
    phasePaused: meeting.phasePaused,
    phaseRemainingMs: meeting.phaseRemainingMs,
    phaseTotalMs: meeting.phaseTotalMs,
    now: Date.now(),
    durations: meeting.durations,
    currentTopicId: meeting.currentTopicId,
    ended: !!meeting.endedAt,
    lastPhase: meeting.lastPhase || null,
    // Lets screens show time spent on the current topic as it grows
    discussingSince: meeting.discussingSince,
    // The step the host can still take back, and until when
    undo: meeting.undo && meeting.undo.until > Date.now() ? { label: meeting.undo.label, until: meeting.undo.until } : null,
    createdAt: meeting.createdAt,
  };
}

module.exports = {
  mergeTopics,
  similarTitles,
  topicKey,
  snapshotStep,
  undoStep,
  UNDO_MS,
  COLUMNS,
  PHASES,
  TITLE_MAX,
  NAME_MAX,
  newMeeting,
  normalizeVoteRecordValue,
  votesUsed,
  participantVotes,
  cleanTitle,
  cleanNotes,
  editTopic,
  withdrawTopic,
  setNotes,
  settleDiscussionTime,
  topicInUse,
  NOTES_MAX,
  phaseOpen,
  addTopic,
  castVote,
  removeVote,
  moveTopic,
  deleteTopic,
  topTopic,
  nextTopic,
  endMeeting,
  reopenMeeting,
  FACILITATOR,
  setDurations,
  setVoteLimit,
  startPhase,
  addMinute,
  endPhase,
  pausePhase,
  resumePhase,
  expirePhase,
  castContinueVote,
  continueTally,
  setOptions,
  CONTINUE_CHOICES,
  meetingStateForClient,
};
