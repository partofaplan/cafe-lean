const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/meetings');

const config = { createMin: 5, votingMin: 3, discussMin: 5, maxVotes: 3, hideVotes: false };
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
  assert.deepEqual(rules.participantVotes(m, 'p1'), { topicCounts: { [a]: 2, [b]: 1 }, max: 3, continueChoice: null, myTopicIds: [a, b] });
  assert.deepEqual(rules.participantVotes(m, 'p2').myTopicIds, []);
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
  assert.deepEqual(Object.keys(state.topics[0]).sort(), ['column', 'createdAt', 'discussedMs', 'doneAt', 'id', 'notes', 'partly', 'title', 'votes']);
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
  assert.equal(m.phaseTotalMs, 60_000, 'a restarted clock is a fresh minute, so its progress bar starts empty');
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

// ---- Facilitator flow ----

function meetingWithTopics(votes) {
  const m = meeting('create');
  const ids = votes.map((count, i) => {
    const id = add(m, `p${i}`, `Topic ${i}`).topicId;
    m.topics.find((t) => t.id === id).votes = count;
    m.topics.find((t) => t.id === id).createdAt = 1000 + i;
    return id;
  });
  return { m, ids };
}

test('nextTopic walks through topics by votes, then by age, and stops at the end', () => {
  const { m, ids } = meetingWithTopics([1, 3, 3, 0]);
  m.phase = 'voting';
  assert.deepEqual(rules.nextTopic(m), { ok: true, topicId: ids[1] });
  assert.equal(m.phase, 'discuss');
  assert.equal(m.currentTopicId, ids[1]);
  assert.equal(m.phaseTotalMs, 5 * 60_000);
  assert.deepEqual(m.topics.map((t) => t.column), ['todo', 'doing', 'todo', 'todo']);

  assert.deepEqual(rules.nextTopic(m), { ok: true, topicId: ids[2] });
  assert.deepEqual(m.topics.map((t) => t.column), ['todo', 'done', 'doing', 'todo']);
  rules.nextTopic(m); rules.nextTopic(m);
  assert.deepEqual(m.topics.map((t) => t.column), ['done', 'done', 'done', 'doing']);

  assert.deepEqual(rules.nextTopic(m), { ok: true, topicId: null });
  assert.deepEqual(m.topics.map((t) => t.column), ['done', 'done', 'done', 'done']);
  assert.equal(m.phase, null);
  assert.equal(m.currentTopicId, null);
});

test('only one topic is discussed at a time', () => {
  const { m, ids } = meetingWithTopics([2, 1, 0]);
  rules.startPhase(m, { phase: 'discuss', topicId: ids[0] });
  // Dragging another topic in finishes the first and stops its timer
  rules.moveTopic(m, ids[1], 'doing');
  assert.deepEqual(m.topics.map((t) => t.column), ['done', 'doing', 'todo']);
  assert.equal(m.currentTopicId, ids[1]);
  assert.equal(m.phase, null);
  // Starting a timer directly on a third does the same
  rules.startPhase(m, { phase: 'discuss', topicId: ids[2] });
  assert.deepEqual(m.topics.map((t) => t.column), ['done', 'done', 'doing']);
  // Re-dropping the current topic where it already is changes nothing
  rules.moveTopic(m, ids[2], 'doing');
  assert.equal(m.phase, 'discuss');
});

test('the facilitator can add a topic at any time; participants only while collecting', () => {
  for (const phase of [null, 'create', 'voting', 'discuss']) {
    const m = meeting(phase);
    const res = rules.addTopic(m, null, 'From the facilitator', { limits, makeId, byFacilitator: true });
    assert.equal(res.ok, true, String(phase));
    assert.equal(m.topics[0].authorId, rules.FACILITATOR);
  }
  // The per-participant cap does not apply, the meeting cap does
  const m = meeting('voting');
  for (let i = 0; i < 5; i += 1) assert.equal(rules.addTopic(m, null, `t${i}`, { limits, makeId, byFacilitator: true }).ok, true);
  assert.deepEqual(rules.addTopic(m, null, 'one more', { limits, makeId, byFacilitator: true }), { ok: false, error: 'meeting_full' });
});

test('ending the meeting finishes the current topic and is undone by starting again', () => {
  const { m, ids } = meetingWithTopics([1, 0]);
  rules.startPhase(m, { phase: 'discuss', topicId: ids[0] });
  rules.endMeeting(m);
  assert.equal(m.phase, null);
  assert.deepEqual(m.topics.map((t) => t.column), ['done', 'todo']);
  assert.equal(rules.meetingStateForClient(m).ended, true);
  rules.startPhase(m, { phase: 'create' });
  assert.equal(rules.meetingStateForClient(m).ended, false);
});

// ---- Review fixes: stale and empty next-topic requests, reopening, last phase ----

test('nextTopic ignores a request that was made against an older state', () => {
  const { m, ids } = meetingWithTopics([3, 2, 1]);
  rules.startPhase(m, { phase: 'voting' });
  assert.deepEqual(rules.nextTopic(m, { from: null }), { ok: true, topicId: ids[0] });
  // A second device pressed at the same moment, still believing nothing was being discussed
  assert.deepEqual(rules.nextTopic(m, { from: null }), { ok: false, error: 'stale' });
  assert.equal(m.currentTopicId, ids[0]);
  assert.deepEqual(m.topics.map((t) => t.column), ['doing', 'todo', 'todo']);
  assert.deepEqual(rules.nextTopic(m, { from: ids[0] }), { ok: true, topicId: ids[1] });
  // Callers that do not say what they saw are still served
  assert.equal(rules.nextTopic(m).ok, true);
});

test('nextTopic does not end collecting or voting when there is nothing to discuss', () => {
  for (const phase of ['create', 'voting']) {
    const m = meeting(null);
    rules.startPhase(m, { phase });
    assert.deepEqual(rules.nextTopic(m), { ok: false, error: 'no_topic' });
    assert.equal(m.phase, phase);
  }
  // ...but finishing the last topic of a discussion is a real step
  const { m, ids } = meetingWithTopics([1]);
  rules.startPhase(m, { phase: 'discuss', topicId: ids[0] });
  assert.deepEqual(rules.nextTopic(m), { ok: true, topicId: null });
  assert.equal(m.phase, null);
});

test('ties in votes go to the topic that was added first, whatever the list order', () => {
  const { m, ids } = meetingWithTopics([2, 2, 2]);
  m.topics[0].createdAt = 3000; m.topics[1].createdAt = 1000; m.topics[2].createdAt = 2000;
  assert.equal(rules.topTopic(m).id, ids[1]);
  rules.nextTopic(m); rules.nextTopic(m);
  assert.equal(m.currentTopicId, ids[2]);
});

test('the last phase is remembered after it ends, and an ended meeting can be reopened without a timer', () => {
  const { m, ids } = meetingWithTopics([1, 0]);
  assert.equal(rules.meetingStateForClient(m).lastPhase, null);
  rules.startPhase(m, { phase: 'voting' });
  rules.endPhase(m);
  assert.equal(rules.meetingStateForClient(m).lastPhase, 'voting');

  assert.deepEqual(rules.reopenMeeting(m), { ok: false, error: 'not_ended' });
  rules.endMeeting(m);
  assert.equal(rules.reopenMeeting(m).ok, true);
  assert.equal(m.endedAt, null);
  assert.equal(m.phase, null, 'reopening starts nothing');

  // Moving a topic after ending also means the meeting is not over
  rules.endMeeting(m);
  rules.moveTopic(m, ids[1], 'doing');
  assert.equal(rules.meetingStateForClient(m).ended, false);
});

// ---- Continue vote and hidden counts ----

test('when a discussion runs out of time the room is asked whether to keep going', () => {
  const { m, ids } = meetingWithTopics([2, 1]);
  rules.startPhase(m, { phase: 'voting' });
  rules.expirePhase(m);
  assert.equal(rules.continueTally(m), null, 'only discussions ask the question');
  assert.deepEqual(rules.castContinueVote(m, 'p1', 'up'), { ok: false, error: 'no_continue_vote' });

  rules.nextTopic(m);
  assert.equal(rules.continueTally(m), null, 'not while the clock is running');
  rules.expirePhase(m);
  assert.deepEqual(rules.continueTally(m), { up: 0, neutral: 0, down: 0 });
  for (const bad of ['yes', '', null, 1, {}, '__proto__']) {
    assert.deepEqual(rules.castContinueVote(m, 'p1', bad), { ok: false, error: 'invalid_choice' });
  }
  rules.castContinueVote(m, 'p1', 'up');
  rules.castContinueVote(m, 'p2', 'down');
  rules.castContinueVote(m, 'p3', 'neutral');
  rules.castContinueVote(m, 'p1', 'down'); // changing your mind replaces your answer
  assert.deepEqual(rules.continueTally(m), { up: 0, neutral: 1, down: 2 });
  assert.equal(rules.participantVotes(m, 'p1').continueChoice, 'down');
  assert.equal(rules.participantVotes(m, 'p9').continueChoice, null);
  assert.deepEqual(rules.meetingStateForClient(m).continueVote, { up: 0, neutral: 1, down: 2 });
  assert.ok(!JSON.stringify(rules.meetingStateForClient(m)).includes('p1'));

  // Keeping going closes the question; it is asked afresh next time
  rules.addMinute(m);
  assert.equal(rules.continueTally(m), null);
  rules.expirePhase(m);
  assert.deepEqual(rules.continueTally(m), { up: 0, neutral: 0, down: 0 });
  // Moving on closes it too
  rules.nextTopic(m);
  assert.equal(rules.continueTally(m), null);
  assert.equal(m.currentTopicId, ids[1]);
  rules.expirePhase(m);
  rules.endMeeting(m);
  assert.equal(rules.continueTally(m), null);
});

test('hidden vote counts are withheld from everyone until voting ends', () => {
  const { m, ids } = meetingWithTopics([0, 0]);
  assert.deepEqual(rules.setOptions(m, { hideVotes: 'yes' }), { ok: false, error: 'invalid_option' });
  assert.equal(rules.setOptions(m, {}).ok, true);
  assert.equal(rules.meetingStateForClient(m).config.hideVotes, false);
  rules.setOptions(m, { hideVotes: true });

  rules.startPhase(m, { phase: 'voting' });
  rules.castVote(m, 'p1', ids[1]);
  rules.castVote(m, 'p2', ids[1]);
  let state = rules.meetingStateForClient(m);
  assert.equal(state.votesHidden, true);
  assert.deepEqual(state.topics.map((t) => t.votes), [null, null]);
  assert.equal(state.totals.votesCast, 2, 'the overall count is still shown so the room can see progress');
  // The voter still sees their own votes
  assert.deepEqual(rules.participantVotes(m, 'p1').topicCounts, { [ids[1]]: 1 });
  // Still hidden when time is up but voting has not been closed
  rules.expirePhase(m);
  assert.equal(rules.meetingStateForClient(m).votesHidden, true);

  rules.nextTopic(m);
  state = rules.meetingStateForClient(m);
  assert.equal(state.votesHidden, false);
  assert.deepEqual(state.topics.map((t) => t.votes), [0, 2]);
  assert.equal(m.currentTopicId, ids[1], 'the hidden winner is still discussed first');
});

// ---- Review fixes: hidden totals stay hidden, pause at zero, votes returned on delete ----

test('hidden totals stay hidden however voting is interrupted, until a discussion starts', () => {
  const hidden = (m) => rules.meetingStateForClient(m).votesHidden;
  const { m, ids } = meetingWithTopics([0, 0]);
  rules.setOptions(m, { hideVotes: true });
  assert.equal(hidden(m), false, 'nothing to hide before anyone has voted');
  rules.startPhase(m, { phase: 'voting' });
  rules.castVote(m, 'p1', ids[0]);
  assert.equal(hidden(m), true);
  // Stopping the timer, or going back to collecting, used to reveal the totals to everyone
  rules.endPhase(m);
  assert.equal(hidden(m), true);
  assert.deepEqual(rules.meetingStateForClient(m).topics.map((t) => t.votes), [null, null]);
  rules.startPhase(m, { phase: 'create' });
  assert.equal(hidden(m), true);
  rules.startPhase(m, { phase: 'voting' });
  assert.equal(hidden(m), true);
  // Moving on to discussion is what reveals them
  rules.nextTopic(m);
  assert.equal(hidden(m), false);
  assert.deepEqual(rules.meetingStateForClient(m).topics.map((t) => t.votes), [1, 0]);
  // A second round of voting hides them again
  rules.startPhase(m, { phase: 'voting' });
  assert.equal(hidden(m), true);
  rules.endMeeting(m);
  assert.equal(hidden(m), false);
});

test('the hidden-totals switch: on mid-vote hides from then on, off shows them', () => {
  const hidden = (m) => rules.meetingStateForClient(m).votesHidden;
  const { m } = meetingWithTopics([0]);
  rules.startPhase(m, { phase: 'voting' });
  assert.equal(hidden(m), false);
  rules.setOptions(m, { hideVotes: true });
  assert.equal(hidden(m), true);
  rules.setOptions(m, { hideVotes: false });
  assert.equal(hidden(m), false);
  // Switching it on between steps does not hide results that are already public
  rules.endPhase(m);
  rules.setOptions(m, { hideVotes: true });
  assert.equal(hidden(m), false);
});

test('pausing a discussion whose time has already passed asks the room instead', () => {
  const { m, ids } = meetingWithTopics([1]);
  rules.startPhase(m, { phase: 'discuss', topicId: ids[0] });
  m.phaseEndsAt = Date.now() - 20; // the server timer has not fired yet
  assert.equal(rules.pausePhase(m).ok, true);
  assert.equal(m.phaseRemainingMs, 0);
  assert.deepEqual(rules.continueTally(m), { up: 0, neutral: 0, down: 0 });
});

test('deleting a topic says whose votes were returned', () => {
  const { m, ids } = meetingWithTopics([0, 0]);
  rules.startPhase(m, { phase: 'voting' });
  rules.castVote(m, 'p1', ids[0]); rules.castVote(m, 'p1', ids[1]); rules.castVote(m, 'p2', ids[1]);
  const result = rules.deleteTopic(m, ids[1]);
  assert.deepEqual(result.voters.sort(), ['p1', 'p2']);
  assert.deepEqual(rules.deleteTopic(m, ids[0]).voters, ['p1']);
});

test('the shortest timer can be lowered for tests but is a minute by default', () => {
  const m = meeting(null);
  rules.startPhase(m, { phase: 'create', minutes: 0.05 });
  assert.equal(m.phaseTotalMs, 60_000);
  rules.startPhase(m, { phase: 'create', minutes: 0.05 }, { minMs: 2000 });
  assert.equal(m.phaseTotalMs, 3000);
});

// ---- Own topics, notes and time spent ----

test('participants can reword or withdraw their own topics only while collecting', () => {
  const m = meeting('create');
  const mine = add(m, 'p1', 'Frist topic').topicId;
  const theirs = add(m, 'p2', 'Other').topicId;
  assert.equal(rules.editTopic(m, mine, '  First topic ', { participantId: 'p1' }).ok, true);
  assert.equal(m.topics[0].title, 'First topic');
  assert.deepEqual(rules.editTopic(m, theirs, 'x', { participantId: 'p1' }), { ok: false, error: 'not_yours' });
  assert.deepEqual(rules.editTopic(m, mine, '   ', { participantId: 'p1' }), { ok: false, error: 'invalid_title' });
  assert.deepEqual(rules.editTopic(m, 'nope', 'x', { participantId: 'p1' }), { ok: false, error: 'unknown_topic' });
  assert.deepEqual(rules.editTopic(m, mine, 'x', {}), { ok: false, error: 'not_yours' });
  assert.deepEqual(rules.withdrawTopic(m, theirs, 'p1'), { ok: false, error: 'not_yours' });
  // A topic the facilitator added belongs to no participant, whatever id a client holds
  const fromFacilitator = rules.addTopic(m, null, 'Facilitator topic', { limits, makeId, byFacilitator: true }).topicId;
  assert.deepEqual(rules.withdrawTopic(m, fromFacilitator, 'p1'), { ok: false, error: 'not_yours' });
  rules.deleteTopic(m, fromFacilitator);

  m.phase = 'voting';
  assert.deepEqual(rules.editTopic(m, mine, 'Too late', { participantId: 'p1' }), { ok: false, error: 'not_create_phase' });
  assert.deepEqual(rules.withdrawTopic(m, mine, 'p1'), { ok: false, error: 'not_create_phase' });
  // The facilitator can still fix a typo at any time
  assert.equal(rules.editTopic(m, mine, 'Fixed by facilitator', { byFacilitator: true }).ok, true);

  m.phase = 'create';
  assert.equal(rules.withdrawTopic(m, mine, 'p1').ok, true);
  assert.deepEqual(m.topics.map((t) => t.title), ['Other']);
});

test('notes keep line breaks, drop invisible characters and are capped', () => {
  const m = meeting('create');
  const a = add(m, 'p1', 'A').topicId;
  assert.equal(rules.setNotes(m, a, '  Decided: ship it \n\n\n\n- Action: Sam to write up\t \n').ok, true);
  assert.equal(m.topics[0].notes, 'Decided: ship it\n\n- Action: Sam to write up');
  rules.setNotes(m, a, `x​‮y\u0000z`);
  assert.equal(m.topics[0].notes, 'xy z');
  rules.setNotes(m, a, 'n'.repeat(5000));
  assert.equal(m.topics[0].notes.length, rules.NOTES_MAX);
  assert.equal(rules.setNotes(m, a, '').ok, true);
  assert.equal(m.topics[0].notes, '');
  for (const bad of [null, undefined, 5, {}, ['x']]) assert.deepEqual(rules.setNotes(m, a, bad), { ok: false, error: 'invalid_notes' });
  assert.deepEqual(rules.setNotes(m, 'nope', 'x'), { ok: false, error: 'unknown_topic' });
  assert.equal(rules.meetingStateForClient(m).topics[0].notes, '');
});

test('time spent on a topic counts only while its discussion clock is running', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const tick = (ms) => t.mock.timers.tick(ms);
  const { m, ids } = meetingWithTopics([2, 1]);
  const spent = () => m.topics.map((x) => x.discussedMs);

  rules.startPhase(m, { phase: 'voting' });
  tick(30_000);
  assert.deepEqual(spent(), [0, 0], 'voting time is not discussion time');

  rules.nextTopic(m);                 // discussing topic 0
  tick(60_000);
  rules.pausePhase(m);
  tick(45_000);                       // paused: not counted
  rules.resumePhase(m);
  tick(20_000);
  rules.addMinute(m);                 // extending a running timer changes nothing about time spent
  tick(10_000);
  rules.nextTopic(m);                 // topic 0 done after 90 s, discussing topic 1
  assert.deepEqual(spent(), [90_000, 0]);

  tick(5 * 60_000 + 40_000);          // the 5 minute timer ran out 40 s ago
  rules.expirePhase(m);
  assert.deepEqual(spent(), [90_000, 300_000], 'waiting after time is up is not counted');
  tick(15_000);
  rules.addMinute(m);                 // keep going: clock restarts
  tick(25_000);
  rules.moveTopic(m, ids[1], 'done'); // finishing the topic settles its time
  assert.deepEqual(spent(), [90_000, 325_000]);
  assert.equal(m.discussingSince, null);

  // Reopening and discussing again adds to the same total
  rules.startPhase(m, { phase: 'discuss', topicId: ids[0] });
  tick(10_000);
  rules.endMeeting(m);
  assert.deepEqual(spent(), [100_000, 325_000]);
  assert.deepEqual(rules.meetingStateForClient(m).topics.map((x) => x.discussedMs), [100_000, 325_000]);
});

test('deleting the topic under discussion does not leave a clock running', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 5_000_000 });
  const { m, ids } = meetingWithTopics([1, 0]);
  rules.startPhase(m, { phase: 'discuss', topicId: ids[0] });
  t.mock.timers.tick(10_000);
  rules.deleteTopic(m, ids[0]);
  assert.equal(m.discussingSince, null);
  assert.equal(m.phase, null);
  assert.deepEqual(m.topics.map((x) => x.discussedMs), [0]);
});

// ---- Review fixes: locked topics, restart accounting, finish order, joiners ----

test('an author cannot rewrite or remove a topic the group has already acted on', () => {
  const m = meeting('create');
  const voted = add(m, 'p1', 'Voted on').topicId;
  const noted = add(m, 'p1', 'Has notes').topicId;
  const discussed = add(m, 'p2', 'Was discussed').topicId;
  const fresh = add(m, 'p2', 'Untouched').topicId;
  rules.startPhase(m, { phase: 'voting' });
  rules.castVote(m, 'p9', voted);
  rules.setNotes(m, noted, 'Decision: do X');
  rules.startPhase(m, { phase: 'discuss', topicId: discussed });
  rules.moveTopic(m, discussed, 'done');
  // The facilitator opens a second round of collecting
  rules.startPhase(m, { phase: 'create' });
  for (const [id, owner] of [[voted, 'p1'], [noted, 'p1'], [discussed, 'p2']]) {
    assert.deepEqual(rules.editTopic(m, id, 'Free beer', { participantId: owner }), { ok: false, error: 'topic_locked' });
    assert.deepEqual(rules.withdrawTopic(m, id, owner), { ok: false, error: 'topic_locked' });
  }
  assert.equal(m.topics.find((t) => t.id === noted).notes, 'Decision: do X');
  assert.equal(rules.editTopic(m, fresh, 'Still mine', { participantId: 'p2' }).ok, true);
  assert.equal(rules.withdrawTopic(m, fresh, 'p2').ok, true);
  // The facilitator is not restricted
  assert.equal(rules.editTopic(m, voted, 'Tidied', { byFacilitator: true }).ok, true);
});

test('rewording and withdrawing are refused once collecting time is up', () => {
  const m = meeting(null);
  rules.startPhase(m, { phase: 'create', minutes: 1 });
  const mine = add(m, 'p1', 'Mine').topicId;
  rules.expirePhase(m);
  assert.deepEqual(rules.editTopic(m, mine, 'Late', { participantId: 'p1' }), { ok: false, error: 'time_up' });
  assert.deepEqual(rules.withdrawTopic(m, mine, 'p1'), { ok: false, error: 'time_up' });
});

test('moving or deleting another topic leaves the current discussion clock running', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 9_000_000 });
  const { m, ids } = meetingWithTopics([3, 2, 1]);
  rules.startPhase(m, { phase: 'discuss', topicId: ids[0] });
  t.mock.timers.tick(10_000);
  rules.moveTopic(m, ids[1], 'done');   // some other topic is moved
  t.mock.timers.tick(10_000);
  rules.deleteTopic(m, ids[2]);         // some other topic is deleted
  t.mock.timers.tick(10_000);
  assert.ok(m.discussingSince, 'the clock must still be running');
  rules.endPhase(m);
  assert.equal(m.topics.find((x) => x.id === ids[0]).discussedMs, 30_000);
});

test('adding a minute just after the end time passed does not count the gap as discussion', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 20_000_000 });
  const { m, ids } = meetingWithTopics([1]);
  rules.startPhase(m, { phase: 'discuss', topicId: ids[0] });  // 5 minutes
  t.mock.timers.tick(5 * 60_000 + 30_000);                     // the server timer is 30 s late
  rules.addMinute(m);
  t.mock.timers.tick(20_000);
  rules.endPhase(m);
  assert.equal(m.topics[0].discussedMs, 5 * 60_000 + 20_000);
});

test('finished topics remember the order they were finished in', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 30_000_000 });
  const { m, ids } = meetingWithTopics([1, 5, 3]);
  rules.moveTopic(m, ids[0], 'done');
  t.mock.timers.tick(1000);
  rules.startPhase(m, { phase: 'discuss', topicId: ids[2] });
  t.mock.timers.tick(1000);
  rules.nextTopic(m);                       // finishes ids[2], starts ids[1]
  t.mock.timers.tick(1000);
  rules.nextTopic(m);                       // finishes ids[1]
  const done = rules.meetingStateForClient(m).topics.slice().sort((a, b) => a.doneAt - b.doneAt).map((x) => x.id);
  assert.deepEqual(done, [ids[0], ids[2], ids[1]]);
  rules.moveTopic(m, ids[0], 'todo');       // reopening clears it
  assert.equal(m.topics[0].doneAt, null);
});

test('joined emoji and scripts that need joiners survive cleaning; joiner-only text is still empty', () => {
  assert.equal(rules.cleanTitle('👨‍💻 pairing 🏳️‍🌈'), '👨‍💻 pairing 🏳️‍🌈');
  assert.equal(rules.cleanTitle('می‌خواهم'), 'می‌خواهم');
  assert.equal(rules.cleanTitle('‍‌ ‍'), null);
  assert.equal(rules.cleanNotes('👨‍💻 owns it'), '👨‍💻 owns it');
  // Lines made only of non-breaking spaces collapse like any other blank line
  assert.equal(rules.cleanNotes(`a${'\n '.repeat(50)}\nb`), 'a\n\nb');
});

// ---- Usability round ----

test('going back to voting or collecting returns the topic under discussion to the list', () => {
  for (const phase of ['voting', 'create']) {
    const { m, ids } = meetingWithTopics([2, 1]);
    rules.startPhase(m, { phase: 'discuss', topicId: ids[0] });
    rules.startPhase(m, { phase });
    assert.deepEqual(m.topics.map((t) => t.column), ['todo', 'todo'], phase);
    assert.equal(m.currentTopicId, null);
    if (phase === 'voting') assert.equal(rules.castVote(m, 'p9', ids[0]).ok, true, 'it can be voted on again');
  }
});

test('adding the same waiting topic again returns the existing one instead of a duplicate', () => {
  const m = meeting('create');
  const first = add(m, 'p1', 'Roadmap for Q3');
  // A retry after a lost answer, with stray spaces
  const again = add(m, 'p1', '  Roadmap for Q3 ');
  assert.equal(again.ok, true);
  assert.equal(again.topicId, first.topicId);
  assert.equal(m.topics.length, 1);
  // Someone else may raise the same thing, and so may the same person once it is no longer waiting
  assert.equal(add(m, 'p2', 'Roadmap for Q3').ok, true);
  m.topics[0].column = 'done';
  assert.equal(add(m, 'p1', 'Roadmap for Q3').ok, true);
  assert.equal(m.topics.length, 3);
});

test('a step can be undone for a short while: phase, timer, topic columns and revealed votes come back', () => {
  const m = meeting('voting');
  m.phaseEndsAt = Date.now() + 120_000; m.phaseTotalMs = 180_000; m.lastPhase = 'voting';
  m.hideVotes = true; m.votesRevealed = false;
  const a = add(Object.assign(m, { phase: 'create' }), 'p1', 'Alpha').topicId;
  m.phase = 'voting';
  const before = rules.snapshotStep(m, 'Start the discussion');
  m.undo = before;
  assert.equal(rules.nextTopic(m, {}).ok, true);
  assert.equal(m.phase, 'discuss');
  assert.equal(m.votesRevealed, true);
  // A topic added since stays
  m.topics.push({ id: 'late', title: 'Late', column: 'todo', votes: 0, createdAt: Date.now(), discussedMs: 0 });
  const undone = rules.undoStep(m);
  assert.deepEqual(undone, { ok: true, label: 'Start the discussion' });
  assert.equal(m.phase, 'voting');
  assert.equal(m.votesRevealed, false);
  assert.equal(m.currentTopicId, null);
  assert.equal(m.topics.find((t) => t.id === a).column, 'todo');
  assert.ok(m.topics.some((t) => t.id === 'late'));
  assert.ok(m.phaseEndsAt - Date.now() > 115_000 && m.phaseEndsAt - Date.now() <= 120_000);
  // Only once, and only for a while
  assert.deepEqual(rules.undoStep(m), { ok: false, error: 'nothing_to_undo' });
  m.undo = Object.assign(rules.snapshotStep(m, 'x'), { until: Date.now() - 1 });
  assert.deepEqual(rules.undoStep(m), { ok: false, error: 'nothing_to_undo' });
});

test('ending the meeting marks the topic under discussion partly discussed, not done', () => {
  const m = meeting('create');
  const a = add(m, 'p1', 'Alpha').topicId;
  const b = add(m, 'p2', 'Beta').topicId;
  m.phase = null; m.lastPhase = 'voting';
  assert.equal(rules.nextTopic(m, {}).ok, true);
  const current = m.currentTopicId;
  assert.equal(rules.endMeeting(m).ok, true);
  const t = m.topics.find((x) => x.id === current);
  assert.equal(t.column, 'done');
  assert.equal(t.partly, true);
  assert.equal(m.topics.find((x) => x.id !== current).partly, undefined);
  assert.equal(rules.meetingStateForClient(m).topics.find((x) => x.id === current).partly, true);
  // Moving it on purpose clears the mark
  rules.reopenMeeting(m);
  assert.equal(rules.moveTopic(m, current, 'todo').ok, true);
  assert.equal(t.partly, false);
  void a; void b;
});

test('merging folds one waiting topic into another: votes add up per person, notes join, the host picks the title', () => {
  const m = meeting('create');
  const a = add(m, 'p1', 'Flaky CI').topicId;
  const b = add(m, 'p2', 'flaky ci!!').topicId;
  m.phase = 'voting';
  m.phaseEndsAt = Date.now() + 60_000;
  rules.castVote(m, 'p1', a); rules.castVote(m, 'p1', b); rules.castVote(m, 'p2', b);
  rules.setNotes(m, a, 'from A'); rules.setNotes(m, b, 'from B');
  const result = rules.mergeTopics(m, { sourceId: b, targetId: a, title: 'Flaky CI builds' });
  assert.deepEqual(result, { ok: true, voters: ['p1', 'p2'], topicId: a });
  assert.equal(m.topics.length, 1);
  const merged = m.topics[0];
  assert.equal(merged.title, 'Flaky CI builds');
  assert.equal(merged.votes, 3);
  assert.equal(merged.notes, 'from A\nfrom B');
  assert.equal(m.votesByParticipant.get('p1').get(a), 2);
  assert.equal(m.votesByParticipant.get('p2').get(a), 1);
  assert.equal(rules.votesUsed(m, 'p1'), 2); // nobody gains or loses votes
  // Refused: the same topic, a topic no longer waiting, a missing one
  const c = (m.phase = 'create', add(m, 'p3', 'Other').topicId);
  assert.deepEqual(rules.mergeTopics(m, { sourceId: a, targetId: a }), { ok: false, error: 'same_topic' });
  m.topics.find((t) => t.id === c).column = 'done';
  assert.deepEqual(rules.mergeTopics(m, { sourceId: c, targetId: a }), { ok: false, error: 'topic_closed' });
  assert.deepEqual(rules.mergeTopics(m, { sourceId: 'nope', targetId: a }), { ok: false, error: 'unknown_topic' });
});

test('similar topic titles: same words ignoring case, spacing, punctuation and accents, or nearly the same words', () => {
  assert.equal(rules.similarTitles('Flaky CI builds', '  flaky   ci builds!! '), true);
  assert.equal(rules.similarTitles('Café rota', 'cafe ROTA'), true);
  assert.equal(rules.similarTitles('Should standup move to 10am', 'should the standup move to 10am'), true);
  assert.equal(rules.similarTitles('Pairing rota', 'Retro format'), false);
  assert.equal(rules.similarTitles('Move standup to 9am please', 'Move standup to 10am please'), false); // numbers matter
  assert.equal(rules.similarTitles('CI', 'CD'), false);
  // Numbers with a point or colon are one number, and order matters
  assert.equal(rules.similarTitles('Topic 1.2', 'Topic 2.1'), false);
  assert.equal(rules.similarTitles('Upgrade the API to 1.2', 'Upgrade the API to 2.1'), false);
  assert.equal(rules.similarTitles('Move standup from 9 to 10', 'Move standup from 10 to 9'), false);
  assert.equal(rules.similarTitles('Standup at 9:30', 'standup at 9.30'), true);
  assert.equal(rules.similarTitles('Upgrade the API to 1.2', 'upgrade the api to 1.2!'), true);
});

test('new meetings hide vote totals until voting ends unless told otherwise', () => {
  const m = rules.newMeeting({ id: 'HIDE', adminTokenHash: 'x', config: { createMin: 5, votingMin: 3, discussMin: 5, maxVotes: 3 } });
  assert.equal(m.hideVotes, true);
  assert.equal(rules.newMeeting({ id: 'SHOW', adminTokenHash: 'x', config: { createMin: 5, votingMin: 3, discussMin: 5, maxVotes: 3, hideVotes: false } }).hideVotes, false);
});

test('a meeting can have a name: optional, tidied, capped, and clearable', () => {
  const { m } = meetingWithTopics([0]);
  assert.equal(rules.meetingStateForClient(m).name, '');
  assert.equal(rules.setOptions(m, { name: '  Team\n  retro  ' }).ok, true);
  assert.equal(rules.meetingStateForClient(m).name, 'Team retro');
  assert.equal(rules.setOptions(m, { name: 'x'.repeat(200) }).ok, true);
  assert.equal(m.name.length, rules.NAME_MAX);
  assert.deepEqual(rules.setOptions(m, { name: 42 }), { ok: false, error: 'invalid_option' });
  assert.deepEqual(rules.setOptions(m, { name: '\u200b\u200b' }), { ok: false, error: 'invalid_option' });
  // A bad value changes nothing, not even the other option sent with it
  assert.deepEqual(rules.setOptions(m, { name: 42, hideVotes: true }), { ok: false, error: 'invalid_option' });
  assert.equal(m.hideVotes, false);
  assert.equal(rules.setOptions(m, { name: '' }).ok, true);
  assert.equal(m.name, '');
});

test('undoing a step whose topic was deleted since leaves no clock running for nothing', () => {
  const { m, ids } = meetingWithTopics([0, 0]);
  rules.startPhase(m, { phase: 'discuss', topicId: ids[0] });
  m.undo = rules.snapshotStep(m, 'Next topic');
  rules.nextTopic(m);
  rules.deleteTopic(m, ids[0]);
  assert.equal(rules.undoStep(m).ok, true);
  assert.equal(m.currentTopicId, null);
  assert.equal(m.phase, null);
  assert.equal(m.phaseEndsAt, null);
});
