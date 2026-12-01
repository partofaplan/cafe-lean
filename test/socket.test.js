const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, nextEvent, stateWhere, votesWhere, noEvent, sleep } = require('./helpers');

const topicCount = (n) => (s) => s.topics.length === n;
const inPhase = (phase) => (s) => s.phase === phase;

// Creates a meeting with an admin and one participant connected.
async function setup(app, code) {
  const m = await app.createMeeting(code);
  const admin = await app.joinAdmin(m);
  const p = await app.joinParticipant(m.meetingId);
  const auth = { meetingId: m.meetingId, adminToken: m.adminToken };
  const startPhase = async (phase, extra = {}) => {
    admin.emit('start_phase', { ...auth, phase, ...extra });
    await stateWhere(p, inPhase(phase));
    return stateWhere(admin, inPhase(phase));
  };
  const addTopic = async (title) => {
    const before = (p.lastState?.topics.length) || 0;
    p.emit('submit_topic', { meetingId: m.meetingId, title, authorId: 'x' });
    await stateWhere(admin, topicCount(before + 1));
    const state = await stateWhere(p, topicCount(before + 1));
    return state.topics.find((t) => t.title === title.slice(0, 200));
  };
  return { m, admin, p, auth, startPhase, addTopic };
}

test('meeting flow over sockets', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());

  await t.test('joining an unknown meeting reports an error', async () => {
    const s = app.connect();
    const err = nextEvent(s, 'error_msg');
    s.emit('join', { meetingId: 'NOPE99', role: 'participant' });
    assert.equal(await err, 'Meeting not found');
  });

  await t.test('topics can only be submitted during the create phase', async () => {
    const { m, p, startPhase, addTopic } = await setup(app, 'TOPICS1');
    await startPhase('create');
    const first = await addTopic('First topic');
    assert.equal(first.column, 'todo');
    assert.equal(first.votes, 0);
    const long = await addTopic('y'.repeat(300));
    assert.equal(long.title.length, 200);

    await startPhase('voting');
    const quiet = noEvent(p, 'state');
    p.emit('submit_topic', { meetingId: m.meetingId, title: 'Too late', authorId: 'x' });
    assert.equal(await quiet, true);
  });

  await t.test('votes are limited per participant and can be taken back', async () => {
    const { m, p, startPhase, addTopic } = await setup(app, 'VOTES1');
    await startPhase('create');
    const a = (await addTopic('A')).id;
    const b = (await addTopic('B')).id;
    const vote = (topicId) => p.emit('vote', { meetingId: m.meetingId, topicId });
    const total = (n) => (v) => Object.values(v.topicCounts).reduce((x, y) => x + y, 0) === n;

    // No voting before the voting phase
    let quiet = noEvent(p, 'your_votes');
    vote(a);
    assert.equal(await quiet, true);

    await startPhase('voting');
    vote(a); await votesWhere(p, total(1));
    vote(a); await votesWhere(p, total(2));
    vote(b); await votesWhere(p, total(3));
    // Fourth vote is over the default limit of 3
    quiet = noEvent(p, 'your_votes');
    vote(b);
    assert.equal(await quiet, true);

    p.emit('unvote', { meetingId: m.meetingId, topicId: a });
    const mine = await votesWhere(p, total(2));
    assert.deepEqual(mine.topicCounts, { [a]: 1, [b]: 1 });
    const state = await stateWhere(p, (s) => s.totals.votesCast === 2);
    assert.equal(state.topics.find((x) => x.id === a).votes, 1);
    assert.equal(mine.max, 3);
  });

  await t.test('a returning participant gets their votes back', async () => {
    const m = await app.createMeeting('RETURN1');
    const admin = await app.joinAdmin(m);
    const auth = { meetingId: m.meetingId, adminToken: m.adminToken };
    const cookie = await app.participantCookie(m.meetingId);
    const first = app.connect({ extraHeaders: { cookie } });
    first.emit('join', { meetingId: m.meetingId, role: 'participant' });
    await stateWhere(first, () => true);
    admin.emit('start_phase', { ...auth, phase: 'create' });
    await stateWhere(first, inPhase('create'));
    first.emit('submit_topic', { meetingId: m.meetingId, title: 'A', authorId: 'x' });
    const topicId = (await stateWhere(first, topicCount(1))).topics[0].id;
    admin.emit('start_phase', { ...auth, phase: 'voting' });
    await stateWhere(first, inPhase('voting'));
    first.emit('vote', { meetingId: m.meetingId, topicId });
    await votesWhere(first, (v) => v.topicCounts[topicId] === 1);
    first.close();

    const second = app.connect({ extraHeaders: { cookie } });
    second.emit('join', { meetingId: m.meetingId, role: 'participant' });
    const mine = await votesWhere(second, () => true);
    assert.deepEqual(mine.topicCounts, { [topicId]: 1 });
  });

  await t.test('only the admin token can move, delete, configure or run phases', async () => {
    const { m, admin, p, auth, startPhase, addTopic } = await setup(app, 'ADMIN1');
    const bad = { meetingId: m.meetingId, adminToken: 'WRONG' };
    await startPhase('create');
    const topicId = (await addTopic('A')).id;

    for (const [event, payload] of [
      ['move_topic', { ...bad, topicId, column: 'doing' }],
      ['delete_topic', { ...bad, topicId }],
      ['set_durations', { ...bad, create: 9 }],
      ['set_vote_limit', { ...bad, maxVotes: 9 }],
      ['start_phase', { ...bad, phase: 'voting' }],
      ['add_minute', bad],
      ['pause_phase', bad],
      ['end_phase', bad],
    ]) {
      const quiet = noEvent(admin, 'state', 100);
      p.emit(event, payload);
      assert.equal(await quiet, true, `${event} should be ignored without the token`);
    }

    admin.emit('move_topic', { ...auth, topicId, column: 'doing' });
    let s = await stateWhere(admin, (x) => x.topics[0].column === 'doing');
    assert.equal(s.currentTopicId, topicId);
    admin.emit('set_durations', { ...auth, create: 9, voting: 0, discuss: 500 });
    s = await stateWhere(admin, (x) => x.durations.create === 9);
    assert.deepEqual(s.durations, { create: 9, voting: 1, discuss: 60 });
    admin.emit('set_vote_limit', { ...auth, maxVotes: 50 });
    s = await stateWhere(admin, (x) => x.config.maxVotesPerParticipant !== 3);
    assert.equal(s.config.maxVotesPerParticipant, 10);
    admin.emit('delete_topic', { ...auth, topicId });
    s = await stateWhere(admin, topicCount(0));
    assert.equal(s.currentTopicId, null);
  });

  await t.test('phase timer can be paused, resumed, extended and ended', async () => {
    const { admin, auth, startPhase } = await setup(app, 'PHASE1');
    let s = await startPhase('create', { minutes: 2 });
    assert.ok(s.phaseEndsAt - s.now > 110_000 && s.phaseEndsAt - s.now <= 120_000);

    admin.emit('pause_phase', auth);
    s = await stateWhere(admin, (x) => x.phasePaused);
    assert.equal(s.phaseEndsAt, null);
    assert.ok(s.phaseRemainingMs > 110_000);

    admin.emit('add_minute', auth);
    s = await stateWhere(admin, (x) => x.phaseRemainingMs > 170_000);
    assert.equal(s.phasePaused, true);

    admin.emit('resume_phase', auth);
    s = await stateWhere(admin, (x) => !x.phasePaused);
    assert.ok(s.phaseEndsAt - s.now > 170_000);

    admin.emit('end_phase', auth);
    s = await stateWhere(admin, inPhase(null));
    assert.equal(s.phaseEndsAt, null);
  });

  await t.test('discuss phase needs a topic', async () => {
    const { admin, auth, startPhase, addTopic } = await setup(app, 'DISCUSS1');
    const quiet = noEvent(admin, 'state', 150);
    admin.emit('start_phase', { ...auth, phase: 'discuss' });
    assert.equal(await quiet, true);

    await startPhase('create');
    const topic = await addTopic('A');
    const s = await startPhase('discuss', { topicId: topic.id });
    assert.equal(s.currentTopicId, topic.id);
  });
});

test('meetings survive a restart', async (t) => {
  const first = await startApp({ keepDataDir: true });
  const { m, admin, p, auth, startPhase, addTopic } = await setup(first, 'KEEP1');
  await startPhase('create');
  const topic = await addTopic('Persist me');
  await startPhase('voting');
  p.emit('vote', { meetingId: m.meetingId, topicId: topic.id });
  await votesWhere(p, (v) => v.topicCounts[topic.id] === 1);
  admin.emit('set_vote_limit', { ...auth, maxVotes: 5 });
  await stateWhere(admin, (x) => x.config.maxVotesPerParticipant === 5);
  await first.stop();

  const second = await startApp({ dataDir: first.dataDir });
  t.after(() => second.stop());
  const viewer = await second.joinViewer('KEEP1');
  const s = viewer.lastState;
  assert.equal(s.topics[0].title, 'Persist me');
  assert.equal(s.topics[0].votes, 1);
  assert.equal(s.phase, 'voting');
  assert.equal(s.config.maxVotesPerParticipant, 5);

  // The original admin token still works after the restart
  const admin2 = await second.joinAdmin(m);
  admin2.emit('end_phase', auth);
  await stateWhere(admin2, inPhase(null));
});
