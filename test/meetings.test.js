const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/meetings');

const config = { createMin: 5, votingMin: 3, discussMin: 5, maxVotes: 3 };
const limits = { maxTopics: 5, maxTopicsPerParticipant: 2 };
let n = 0;
const makeId = () => `t${++n}`;
const meeting = (phase = 'create') => Object.assign(rules.newMeeting({ id: 'ABCD', adminTokenHash: 'hash-of-token', config }), { phase });
const add = (m, pid, title) => rules.addTopic(m, pid, title, { limits, makeId });

test('normalizeVoteRecordValue reads every shape older versions stored', () => {
  assert.deepEqual(rules.normalizeVoteRecordValue(null), new Map());
  assert.deepEqual(rules.normalizeVoteRecordValue(new Set(['a', 'b'])), new Map([['a', 1], ['b', 1]]));
  assert.deepEqual(rules.normalizeVoteRecordValue(['a', 'a']), new Map([['a', 2]]));
  assert.deepEqual(rules.normalizeVoteRecordValue({ total: 99, topics: [['a', 2], ['b', 0], [3, 1], ['c', -4]] }), new Map([['a', 2]]));
  assert.deepEqual(rules.normalizeVoteRecordValue({ topics: { a: 1, b: '2' } }), new Map([['a', 1], ['b', 2]]));
  assert.deepEqual(rules.normalizeVoteRecordValue(new Map([['a', 2]])), new Map([['a', 2]]));
});

test('newMeeting starts with defaults from config and no phase', () => {
  const m = meeting(null);
  assert.equal(m.phase, null);
  assert.deepEqual(m.durations, { create: 5, voting: 3, discuss: 5 });
  assert.equal(m.maxVotesPerParticipant, 3);
});

test('cleanTitle trims, strips control characters and caps length', () => {
  assert.equal(rules.cleanTitle('  hello \n\t world\u0000 '), 'hello world');
  assert.equal(rules.cleanTitle('x'.repeat(500)).length, 200);
  for (const bad of ['', '   ', '\n\u0000', null, undefined, 42, {}, ['a']]) assert.equal(rules.cleanTitle(bad), null);
});

test('addTopic enforces phase, title and caps', () => {
  const m = meeting();
  assert.equal(add(m, 'p1', 'One').ok, true);
  assert.deepEqual(add(m, 'p1', '   '), { ok: false, error: 'invalid_title' });
  assert.deepEqual(add(m, 'p1', { toString: () => 'x' }), { ok: false, error: 'invalid_title' });
  assert.equal(add(m, 'p1', 'Two').ok, true);
  assert.deepEqual(add(m, 'p1', 'Three'), { ok: false, error: 'too_many_topics' });
  for (const pid of ['p2', 'p3']) { add(m, pid, 'a'); add(m, pid, 'b'); }
  assert.equal(m.topics.length, 5);
  assert.deepEqual(add(m, 'p4', 'Overflow'), { ok: false, error: 'meeting_full' });
  for (const phase of ['voting', 'discuss', null]) {
    assert.deepEqual(add(meeting(phase), 'p9', 'Not now'), { ok: false, error: 'not_create_phase' });
  }
});

test('votes: only while voting, limited per participant, removable, and kept consistent', () => {
  const m = meeting();
  const a = add(m, 'p1', 'A').topicId;
  const b = add(m, 'p1', 'B').topicId;
  assert.deepEqual(rules.castVote(m, 'p1', a), { ok: false, error: 'voting_closed' });
  m.phase = 'voting';
  assert.deepEqual(rules.castVote(m, 'p1', 'nope'), { ok: false, error: 'unknown_topic' });
  assert.deepEqual(rules.castVote(m, 'p1', { id: a }), { ok: false, error: 'unknown_topic' });
  for (const id of [a, a, b]) assert.equal(rules.castVote(m, 'p1', id).ok, true);
  assert.deepEqual(rules.castVote(m, 'p1', b), { ok: false, error: 'no_votes_left' });
  assert.equal(rules.castVote(m, 'p2', b).ok, true);
  assert.deepEqual(rules.participantVotes(m, 'p1'), { topicCounts: { [a]: 2, [b]: 1 }, max: 3 });
  assert.equal(m.topics.find((t) => t.id === b).votes, 2);

  assert.equal(rules.removeVote(m, 'p1', a).ok, true);
  assert.deepEqual(rules.removeVote(m, 'p3', a), { ok: false, error: 'no_vote_to_remove' });
  m.phase = 'discuss';
  assert.deepEqual(rules.removeVote(m, 'p1', a), { ok: false, error: 'voting_closed' });
  m.phase = 'voting';
  rules.moveTopic(m, a, 'done');
  assert.deepEqual(rules.castVote(m, 'p1', a), { ok: false, error: 'topic_closed' });
  rules.moveTopic(m, a, 'todo');
  assert.equal(rules.votesUsed(m, 'p1'), 2);
  assert.equal(m.topics.find((t) => t.id === a).votes, 1);

  // Deleting a topic returns the votes spent on it
  assert.equal(rules.deleteTopic(m, b).ok, true);
  assert.equal(rules.votesUsed(m, 'p1'), 1);
  assert.equal(m.votesByParticipant.has('p2'), false);
});

test('moveTopic tracks the topic under discussion', () => {
  const m = meeting();
  const a = add(m, 'p1', 'A').topicId;
  assert.deepEqual(rules.moveTopic(m, a, 'elsewhere'), { ok: false, error: 'invalid_column' });
  assert.deepEqual(rules.moveTopic(m, a, '__proto__'), { ok: false, error: 'invalid_column' });
  rules.moveTopic(m, a, 'doing');
  assert.equal(m.currentTopicId, a);
  rules.moveTopic(m, a, 'done');
  assert.equal(m.currentTopicId, null);
  assert.equal(m.phase, 'create'); // only a discussion ends with its topic

  rules.startPhase(m, { phase: 'discuss', topicId: a });
  assert.equal(m.topics[0].column, 'doing');
  rules.moveTopic(m, a, 'todo');
  assert.equal(m.phase, null);
  assert.equal(m.phaseEndsAt, null);
});

test('settings are clamped and reject junk', () => {
  const m = meeting();
  rules.setDurations(m, { create: 9, voting: 0, discuss: 500 });
  assert.deepEqual(m.durations, { create: 9, voting: 1, discuss: 60 });
  rules.setDurations(m, { create: 'abc', voting: {}, discuss: [7] });
  assert.deepEqual(m.durations, { create: 9, voting: 1, discuss: 60 });
  assert.equal(rules.setVoteLimit(m, 50).ok, true);
  assert.equal(m.maxVotesPerParticipant, 10);
  assert.deepEqual(rules.setVoteLimit(m, 'lots'), { ok: false, error: 'invalid_number' });
  assert.deepEqual(rules.setVoteLimit(m, { valueOf: () => 5 }), { ok: false, error: 'invalid_number' });
});

test('phases: start, pause, resume, extend, end', () => {
  const m = meeting(null);
  assert.deepEqual(rules.startPhase(m, { phase: 'party' }), { ok: false, error: 'invalid_phase' });
  assert.deepEqual(rules.startPhase(m, { phase: 'discuss' }), { ok: false, error: 'no_topic' });
  assert.equal(rules.startPhase(m, { phase: 'create', minutes: 2 }).ok, true);
  assert.ok(m.phaseEndsAt - Date.now() > 110_000);
  // Durations outside 1-60 minutes, or not numbers, cannot produce an absurd timer
  rules.startPhase(m, { phase: 'create', minutes: 1e9 });
  assert.ok(m.phaseEndsAt - Date.now() <= 60 * 60_000);
  rules.startPhase(m, { phase: 'create', minutes: '999' });
  assert.ok(m.phaseEndsAt - Date.now() <= 5 * 60_000);
  rules.startPhase(m, { phase: 'create', minutes: -5 });
  assert.ok(m.phaseEndsAt - Date.now() >= 59_000);

  assert.equal(rules.pausePhase(m).ok, true);
  assert.deepEqual(rules.pausePhase(m), { ok: false, error: 'not_running' });
  const before = m.phaseRemainingMs;
  rules.addMinute(m);
  assert.equal(m.phaseRemainingMs, before + 60_000);
  assert.equal(rules.resumePhase(m).ok, true);
  assert.deepEqual(rules.resumePhase(m), { ok: false, error: 'not_paused' });
  rules.endPhase(m);
  assert.equal(m.phase, null);
  assert.deepEqual(rules.addMinute(m), { ok: false, error: 'no_phase' });
});

test('client state never includes the admin token hash, participant ids or authorship', () => {
  const m = meeting();
  const a = add(m, 'participant-one', 'Hello').topicId;
  m.phase = 'voting';
  rules.castVote(m, 'participant-one', a);
  const state = rules.meetingStateForClient(m, { participants: 4 });
  const json = JSON.stringify(state);
  assert.ok(!json.includes('hash-of-token'));
  assert.ok(!json.includes('participant-one'));
  assert.deepEqual(state.totals, { participants: 4, votesCast: 1, voters: 1 });
  assert.deepEqual(Object.keys(state.topics[0]).sort(), ['column', 'createdAt', 'id', 'title', 'votes']);
});

// ---- Expired and paused timers ----

test('when time runs out the activity is closed until the facilitator adds time', () => {
  const m = meeting('create');
  const a = add(m, 'p1', 'A').topicId;
  rules.startPhase(m, { phase: 'voting', minutes: 1 });
  assert.equal(rules.castVote(m, 'p1', a).ok, true);

  rules.expirePhase(m);
  assert.equal(rules.phaseOpen(m, 'voting'), false);
  assert.deepEqual(rules.castVote(m, 'p1', a), { ok: false, error: 'time_up' });
  assert.deepEqual(rules.removeVote(m, 'p1', a), { ok: false, error: 'time_up' });
  assert.deepEqual(rules.resumePhase(m), { ok: false, error: 'time_up' });

  // One more minute restarts the clock rather than adding a paused minute
  assert.equal(rules.addMinute(m).ok, true);
  assert.equal(m.phasePaused, false);
  assert.ok(m.phaseEndsAt - Date.now() > 59_000 && m.phaseEndsAt - Date.now() <= 60_000);
  assert.equal(m.phaseTotalMs, 120_000);
  assert.equal(rules.castVote(m, 'p1', a).ok, true);

  // The same holds for adding topics
  rules.startPhase(m, { phase: 'create', minutes: 1 });
  rules.expirePhase(m);
  assert.deepEqual(add(m, 'p2', 'Late'), { ok: false, error: 'time_up' });
});

test('a timer whose end has passed counts as expired even before the server notices', () => {
  const m = meeting('create');
  const a = add(m, 'p1', 'A').topicId;
  rules.startPhase(m, { phase: 'voting', minutes: 1 });
  m.phaseEndsAt = Date.now() - 5;
  assert.deepEqual(rules.castVote(m, 'p1', a), { ok: false, error: 'time_up' });
  // Adding a minute counts from now, not from the missed end time
  rules.addMinute(m);
  assert.ok(m.phaseEndsAt - Date.now() > 59_000);
});

test('a manual pause stops the clock but not the activity', () => {
  const m = meeting('create');
  const a = add(m, 'p1', 'A').topicId;
  rules.startPhase(m, { phase: 'voting', minutes: 2 });
  rules.pausePhase(m);
  assert.equal(rules.phaseOpen(m, 'voting'), true);
  assert.equal(rules.castVote(m, 'p1', a).ok, true);
  const before = m.phaseRemainingMs;
  rules.addMinute(m);
  assert.equal(m.phasePaused, true);
  assert.equal(m.phaseRemainingMs, before + 60_000);
});

test('adding a minute to state saved without a total starts from the configured length', () => {
  const m = meeting(null);
  rules.startPhase(m, { phase: 'create', minutes: 5 });
  m.phaseTotalMs = null; // as written by an older version
  rules.addMinute(m);
  assert.equal(m.phaseTotalMs, 6 * 60_000);
});
