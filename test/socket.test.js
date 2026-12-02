const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, nextEvent, call, stateWhere, votesWhere, noEvent, sleep } = require('./helpers');

const topicCount = (n) => (s) => s.topics.length === n;
const inPhase = (phase) => (s) => s.phase === phase;

// Creates a meeting with an admin and one participant connected.
async function setup(app, code) {
  const m = await app.createMeeting(code);
  const admin = await app.joinAdmin(m);
  const p = await app.joinParticipant(m.meetingId);
  const auth = { meetingId: m.meetingId };
  const startPhase = async (phase, extra = {}) => {
    admin.emit('start_phase', { ...auth, phase, ...extra });
    await stateWhere(p, inPhase(phase));
    return stateWhere(admin, inPhase(phase));
  };
  const addTopic = async (title) => {
    const before = (p.lastState?.topics.length) || 0;
    p.emit('submit_topic', { meetingId: m.meetingId, title });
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
    assert.deepEqual(await call(s, 'join', { meetingId: 'NOPE99', role: 'participant' }), { ok: false, error: 'not_found' });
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
    assert.deepEqual(await call(p, 'submit_topic', { meetingId: m.meetingId, title: 'Too late' }), { ok: false, error: 'not_create_phase' });
    assert.equal(p.lastState.topics.length, 2);
  });

  await t.test('votes are limited per participant and can be taken back', async () => {
    const { m, p, startPhase, addTopic } = await setup(app, 'VOTES1');
    await startPhase('create');
    const a = (await addTopic('A')).id;
    const b = (await addTopic('B')).id;
    const vote = (topicId) => p.emit('vote', { meetingId: m.meetingId, topicId });
    const total = (n) => (v) => Object.values(v.topicCounts).reduce((x, y) => x + y, 0) === n;

    // No voting before the voting phase
    assert.deepEqual(await call(p, 'vote', { topicId: a }), { ok: false, error: 'voting_closed' });

    await startPhase('voting');
    vote(a); await votesWhere(p, total(1));
    vote(a); await votesWhere(p, total(2));
    vote(b); await votesWhere(p, total(3));
    // Fourth vote is over the default limit of 3
    assert.deepEqual(await call(p, 'vote', { topicId: b }), { ok: false, error: 'no_votes_left' });

    p.emit('unvote', { meetingId: m.meetingId, topicId: a });
    const mine = await votesWhere(p, total(2));
    assert.deepEqual(mine.topicCounts, { [a]: 1, [b]: 1 });
    const state = await stateWhere(p, (s) => s.totals.votesCast === 2);
    assert.equal(state.topics.find((x) => x.id === a).votes, 1);
    assert.equal(mine.max, 3);
  });

  await t.test('a returning participant gets their votes back', async () => {
    const { m, startPhase, addTopic } = await setup(app, 'RETURN1');
    const cookie = await app.participantCookie(m.meetingId);
    const first = await app.joinWithCookie(m.meetingId, cookie);
    await startPhase('create');
    const topicId = (await addTopic('A')).id;
    await startPhase('voting');
    assert.deepEqual(await call(first, 'vote', { topicId }), { ok: true });
    first.close();

    const second = await app.joinWithCookie(m.meetingId, cookie);
    const mine = await votesWhere(second, () => true);
    assert.deepEqual(mine.topicCounts, { [topicId]: 1 });
  });

  await t.test('only the facilitator can move, delete, configure or run phases', async () => {
    const { m, admin, p, startPhase, addTopic } = await setup(app, 'ADMIN1');
    const viewer = await app.joinViewer(m.meetingId);
    const wrongToken = app.connect();
    assert.deepEqual(await call(wrongToken, 'join', { meetingId: m.meetingId, role: 'admin', adminToken: 'WRONG' }), { ok: true, role: 'viewer' });
    await startPhase('create');
    // Written by someone else, so the participant under test has no claim on it
    const author = await app.joinParticipant(m.meetingId);
    const { topicId } = await call(author, 'submit_topic', { title: 'A' });
    await stateWhere(admin, topicCount(1));
    assert.deepEqual(await call(p, 'delete_topic', { topicId }), { ok: false, error: 'not_yours' });
    assert.deepEqual(await call(p, 'edit_topic', { topicId, title: 'Hijacked' }), { ok: false, error: 'not_yours' });

    for (const socket of [p, viewer, wrongToken]) {
      for (const [event, payload] of [
        ['move_topic', { topicId, column: 'doing' }],
        ['set_notes', { topicId, notes: 'x' }],
        ['set_durations', { create: 9 }],
        ['set_vote_limit', { maxVotes: 9 }],
        ['start_phase', { phase: 'voting' }],
        ['add_minute', {}],
        ['pause_phase', {}],
        ['resume_phase', {}],
        ['end_phase', {}],
      ]) {
        // Passing the real token in the payload must not help: authority comes from the join.
        assert.deepEqual(await call(socket, event, { ...payload, adminToken: m.adminToken }), { ok: false, error: 'not_authorized' }, event);
      }
    }
    for (const socket of [viewer, wrongToken]) {
      assert.deepEqual(await call(socket, 'delete_topic', { topicId }), { ok: false, error: 'not_authorized' });
      assert.deepEqual(await call(socket, 'edit_topic', { topicId, title: 'x' }), { ok: false, error: 'not_authorized' });
    }
    assert.equal(admin.lastState.phase, 'create');
    assert.equal(admin.lastState.topics[0].column, 'todo');
    assert.equal(admin.lastState.topics[0].title, 'A');
    assert.equal(admin.lastState.topics[0].notes, '');

    assert.deepEqual(await call(admin, 'move_topic', { topicId, column: 'doing' }), { ok: true });
    let s = await stateWhere(admin, (x) => x.topics[0].column === 'doing');
    assert.equal(s.currentTopicId, topicId);
    await call(admin, 'set_durations', { create: 9, voting: 0, discuss: 500 });
    s = await stateWhere(admin, (x) => x.durations.create === 9);
    assert.deepEqual(s.durations, { create: 9, voting: 1, discuss: 60 });
    await call(admin, 'set_vote_limit', { maxVotes: 50 });
    s = await stateWhere(admin, (x) => x.config.maxVotesPerParticipant !== 3);
    assert.equal(s.config.maxVotesPerParticipant, 10);
    await call(admin, 'delete_topic', { topicId });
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
    assert.deepEqual(await call(admin, 'start_phase', { phase: 'discuss' }), { ok: false, error: 'no_topic' });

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
  admin.emit('set_options', { ...auth, name: 'Team retro' });
  await stateWhere(admin, (x) => x.name === 'Team retro');
  await first.stop();

  const second = await startApp({ dataDir: first.dataDir });
  t.after(() => second.stop());
  const viewer = await second.joinViewer('KEEP1');
  const s = viewer.lastState;
  assert.equal(s.topics[0].title, 'Persist me');
  assert.equal(s.topics[0].votes, 1);
  assert.equal(s.phase, 'voting');
  assert.equal(s.config.maxVotesPerParticipant, 5);
  assert.equal(s.name, 'Team retro');

  // The original admin token still works after the restart
  const admin2 = await second.joinAdmin(m);
  admin2.emit('end_phase', auth);
  await stateWhere(admin2, inPhase(null));
});

// ---- Regression tests for functional bugs ----

test('a timer that was running when the server stopped still fires after restart', async (t) => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-lean-timer-'));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    TIMER1: { id: 'TIMER1', adminToken: 'tok', topics: [], votesByParticipant: [], phase: 'create', phaseEndsAt: Date.now() + 2500, phasePaused: false, createdAt: Date.now() },
  }));
  const app = await startApp({ dataDir: dir });
  t.after(() => app.stop());
  const viewer = await app.joinViewer('TIMER1');
  assert.equal(viewer.lastState.phasePaused, false);
  const expired = await nextEvent(viewer, 'phase_expired', 6000);
  assert.equal(expired.phase, 'create');
  const s = await stateWhere(viewer, (x) => x.phasePaused);
  assert.equal(s.phaseRemainingMs, 0);
});

test('an empty or corrupt state file does not stop the server from starting', async (t) => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  for (const content of ['', '   ', '{broken', 'null', '[]']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-lean-empty-'));
    fs.writeFileSync(path.join(dir, 'state.json'), content);
    const app = await startApp({ dataDir: dir });
    assert.equal(app.meetings.size, 0);
    const m = await app.createMeeting('AFTER1');
    assert.equal(m.meetingId, 'AFTER1');
    await app.stop();
    assert.ok(fs.readFileSync(path.join(dir, 'state.json'), 'utf8').includes('AFTER1'));
  }
});

test('state is written atomically and flushed on shutdown', async () => {
  const fs = require('fs'); const path = require('path');
  const app = await startApp({ keepDataDir: true, limits: { maxTopicsPerParticipant: 50 } });
  const { m, startPhase, addTopic } = await setup(app, 'ATOMIC1');
  await startPhase('create');
  for (let i = 0; i < 20; i += 1) await addTopic(`Topic ${i}`);
  await app.stop(); // no explicit wait: close() must flush pending writes
  const saved = JSON.parse(fs.readFileSync(path.join(app.dataDir, 'state.json'), 'utf8'));
  assert.equal(saved[m.meetingId].topics.length, 20);
  assert.deepEqual(fs.readdirSync(app.dataDir).filter((f) => f.includes('.tmp')), []);
});

test('voting rules', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());

  await t.test('votes cannot be removed once voting has closed', async () => {
    const { p, admin, startPhase, addTopic } = await setup(app, 'UNVOTE1');
    await startPhase('create');
    const topic = await addTopic('A');
    await startPhase('voting');
    assert.deepEqual(await call(p, 'vote', { topicId: topic.id }), { ok: true });
    await startPhase('discuss', { topicId: topic.id });
    assert.deepEqual(await call(p, 'unvote', { topicId: topic.id }), { ok: false, error: 'voting_closed' });
    await call(admin, 'end_phase', {});
    assert.deepEqual(await call(p, 'unvote', { topicId: topic.id }), { ok: false, error: 'voting_closed' });
    assert.equal(admin.lastState.topics[0].votes, 1);
  });

  await t.test('only topics still waiting to be discussed can receive votes', async () => {
    const { p, admin, startPhase, addTopic } = await setup(app, 'CLOSED1');
    await startPhase('create');
    const done = await addTopic('Already discussed');
    const open = await addTopic('Open');
    await call(admin, 'move_topic', { topicId: done.id, column: 'done' });
    await startPhase('voting');
    assert.deepEqual(await call(p, 'vote', { topicId: done.id }), { ok: false, error: 'topic_closed' });
    assert.deepEqual(await call(p, 'vote', { topicId: open.id }), { ok: true });
  });

  await t.test('topics can be added only while topics are being collected', async () => {
    const { p, admin, startPhase } = await setup(app, 'STRICT1');
    assert.deepEqual(await call(p, 'submit_topic', { title: 'Too early' }), { ok: false, error: 'not_create_phase' });
    await startPhase('create');
    assert.equal((await call(p, 'submit_topic', { title: 'On time' })).ok, true);
    await call(admin, 'end_phase', {});
    assert.deepEqual(await call(p, 'submit_topic', { title: 'Too late' }), { ok: false, error: 'not_create_phase' });
  });
});

test('timer details', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());

  await t.test('state carries the full length of the running timer, including added minutes', async () => {
    const { admin, startPhase } = await setup(app, 'TOTAL1');
    let s = await startPhase('create', { minutes: 2 });
    assert.equal(s.phaseTotalMs, 120_000);
    await call(admin, 'add_minute', {});
    s = await stateWhere(admin, (x) => x.phaseTotalMs === 180_000);
    await call(admin, 'pause_phase', {});
    await call(admin, 'add_minute', {});
    s = await stateWhere(admin, (x) => x.phaseTotalMs === 240_000);
    await call(admin, 'end_phase', {});
    s = await stateWhere(admin, (x) => x.phase === null);
    assert.equal(s.phaseTotalMs, null);
  });

  await t.test('the discussion ends when its topic is finished or removed', async () => {
    const { admin, startPhase, addTopic } = await setup(app, 'FINISH1');
    await startPhase('create');
    const a = await addTopic('A');
    const b = await addTopic('B');
    await startPhase('discuss', { topicId: a.id });
    await call(admin, 'move_topic', { topicId: a.id, column: 'done' });
    let s = await stateWhere(admin, (x) => x.topics.find((y) => y.id === a.id).column === 'done');
    assert.equal(s.phase, null);
    assert.equal(s.currentTopicId, null);

    await startPhase('discuss', { topicId: b.id });
    await call(admin, 'delete_topic', { topicId: b.id });
    s = await stateWhere(admin, (x) => x.topics.length === 1);
    assert.equal(s.phase, null);
  });

  await t.test('starting a discussion moves the topic into Discussing', async () => {
    const { startPhase, addTopic } = await setup(app, 'MOVE1');
    await startPhase('create');
    const a = await addTopic('A');
    const s = await startPhase('discuss', { topicId: a.id });
    assert.equal(s.topics[0].column, 'doing');
  });
});

test('facilitator flow over sockets', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());

  await t.test('next_topic and end_meeting are facilitator-only and drive the whole meeting', async () => {
    const { p, admin, startPhase, addTopic } = await setup(app, 'FLOW1');
    await startPhase('create');
    const a = await addTopic('A');
    const b = await addTopic('B');
    await startPhase('voting');
    await call(p, 'vote', { topicId: b.id });

    assert.deepEqual(await call(p, 'next_topic', {}), { ok: false, error: 'not_authorized' });
    assert.deepEqual(await call(p, 'end_meeting', {}), { ok: false, error: 'not_authorized' });

    assert.deepEqual(await call(admin, 'next_topic', {}), { ok: true, topicId: b.id });
    let s = await stateWhere(p, (x) => x.phase === 'discuss');
    assert.equal(s.currentTopicId, b.id);
    assert.deepEqual(await call(admin, 'next_topic', {}), { ok: true, topicId: a.id });
    assert.deepEqual(await call(admin, 'next_topic', {}), { ok: true, topicId: null });
    s = await stateWhere(p, (x) => x.phase === null);
    assert.deepEqual(s.topics.map((x) => x.column), ['done', 'done']);
    assert.equal(s.ended, false);

    assert.deepEqual(await call(admin, 'end_meeting', {}), { ok: true });
    s = await stateWhere(p, (x) => x.ended === true);
    assert.equal(s.phase, null);
  });

  await t.test('the facilitator can add topics outside the create phase; viewers cannot', async () => {
    const { m, admin, p } = await setup(app, 'FLOW2');
    const viewer = await app.joinViewer(m.meetingId);
    assert.equal((await call(admin, 'submit_topic', { title: 'Late idea' })).ok, true);
    assert.deepEqual(await call(viewer, 'submit_topic', { title: 'Nope' }), { ok: false, error: 'not_participant' });
    assert.deepEqual(await call(p, 'submit_topic', { title: 'Nope' }), { ok: false, error: 'not_create_phase' });
    const s = await stateWhere(admin, (x) => x.topics.length === 1);
    assert.equal(s.topics[0].title, 'Late idea');
  });

  await t.test('next_topic schedules the server timer and end_meeting cancels it', async () => {
    const { m, admin, startPhase, addTopic } = await setup(app, 'FLOW3');
    await startPhase('create');
    await addTopic('A');
    await addTopic('B');
    await call(admin, 'end_phase', {});
    assert.equal(app.hasTimer('FLOW3'), false);
    await call(admin, 'next_topic', {});
    assert.equal(app.hasTimer('FLOW3'), true, 'next_topic must schedule the discussion timer');
    // Shorten it and check it really fires
    const meeting = app.meetings.get('FLOW3');
    await call(admin, 'pause_phase', {});
    assert.equal(app.hasTimer('FLOW3'), false);
    meeting.phaseRemainingMs = 150;
    await call(admin, 'resume_phase', {});
    const expired = await nextEvent(admin, 'phase_expired', 3000);
    assert.equal(expired.phase, 'discuss');

    // Ending the meeting cancels a timer that is about to fire
    await call(admin, 'next_topic', {});
    await call(admin, 'pause_phase', {});
    meeting.phaseRemainingMs = 120;
    await call(admin, 'resume_phase', {});
    await call(admin, 'end_meeting', {});
    assert.equal(app.hasTimer('FLOW3'), false, 'end_meeting must cancel the timer');
    assert.equal(await noEvent(admin, 'phase_expired', 400), true);
    assert.equal(meeting.phase, null);
  });

  await t.test('two facilitator devices pressing Next at once advance one topic, not two', async () => {
    const { m, admin, startPhase, addTopic } = await setup(app, 'FLOW4');
    const second = await app.joinAdmin(m);
    await startPhase('create');
    const a = await addTopic('A'); const b = await addTopic('B'); await addTopic('C');
    await call(admin, 'next_topic', { from: null });
    await stateWhere(second, (x) => x.currentTopicId === a.id);
    const results = await Promise.all([call(admin, 'next_topic', { from: a.id }), call(second, 'next_topic', { from: a.id })]);
    assert.deepEqual(results.map((r) => r.ok).sort(), [false, true]);
    assert.equal(results.find((r) => !r.ok).error, 'stale');
    const s = await stateWhere(admin, (x) => x.currentTopicId === b.id);
    assert.deepEqual(s.topics.map((x) => x.column), ['done', 'doing', 'todo']);
  });

  await t.test('an ended meeting stays ended across a restart, and can be reopened by the facilitator only', async () => {
    const first = await startApp({ keepDataDir: true });
    const { m, admin, p } = await setup(first, 'FLOW5');
    await call(admin, 'end_meeting', {});
    await first.stop();
    const second = await startApp({ dataDir: first.dataDir });
    t.after(() => second.stop());
    const viewer = await second.joinViewer('FLOW5');
    assert.equal(viewer.lastState.ended, true);
    assert.deepEqual(await call(viewer, 'reopen_meeting', {}), { ok: false, error: 'not_authorized' });
    const admin2 = await second.joinAdmin(m);
    assert.deepEqual(await call(admin2, 'reopen_meeting', {}), { ok: true });
    const s = await stateWhere(viewer, (x) => !x.ended);
    assert.equal(s.phase, null);
    void p;
  });
});

test('continue vote and hidden counts over sockets', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());

  await t.test('only participants answer, each once, and the facilitator sees the tally', async () => {
    const { m, p, admin, startPhase, addTopic } = await setup(app, 'CONT1');
    const viewer = await app.joinViewer(m.meetingId);
    const cookie = await app.participantCookie(m.meetingId);
    const p2 = await app.joinWithCookie(m.meetingId, cookie);
    await startPhase('create');
    const topic = await addTopic('A');
    await startPhase('discuss', { topicId: topic.id });
    assert.deepEqual(await call(p, 'continue_vote', { choice: 'up' }), { ok: false, error: 'no_continue_vote' });

    // Let the timer run out the way the server does it
    const meeting = app.meetings.get('CONT1');
    require('../src/meetings').expirePhase(meeting);
    assert.deepEqual(await call(admin, 'continue_vote', { choice: 'up' }), { ok: false, error: 'not_participant' });
    assert.deepEqual(await call(viewer, 'continue_vote', { choice: 'up' }), { ok: false, error: 'not_participant' });
    assert.deepEqual(await call(p, 'continue_vote', { choice: 'up' }), { ok: true });
    assert.deepEqual(await call(p2, 'continue_vote', { choice: 'down' }), { ok: true });
    assert.deepEqual(await call(p2, 'continue_vote', { choice: 'neutral' }), { ok: true });
    const s = await stateWhere(admin, (x) => x.continueVote && x.continueVote.neutral === 1);
    assert.deepEqual(s.continueVote, { up: 1, neutral: 1, down: 0 });
    await votesWhere(p2, (v) => v.continueChoice === 'neutral');

    // A second tab of the same browser shares the answer rather than adding one
    const p2tab = await app.joinWithCookie(m.meetingId, cookie);
    assert.equal(p2tab.lastVotes.continueChoice, 'neutral');
    await call(p2tab, 'continue_vote', { choice: 'down' });
    assert.deepEqual((await stateWhere(admin, (x) => x.continueVote && x.continueVote.down === 1)).continueVote, { up: 1, neutral: 0, down: 1 });

    await call(admin, 'add_minute', {});
    assert.equal((await stateWhere(admin, (x) => !x.phasePaused)).continueVote, null);
  });

  await t.test('the server asks the question itself when the discussion timer fires', async () => {
    const { m, admin, startPhase, addTopic } = await setup(app, 'CONT2');
    await startPhase('create');
    const topic = await addTopic('A');
    await startPhase('discuss', { topicId: topic.id });
    app.meetings.get(m.meetingId).phaseEndsAt = Date.now() + 150;
    await call(admin, 'pause_phase', {});
    await call(admin, 'resume_phase', {}); // reschedules the server timer for the shortened end
    const s = await stateWhere(admin, (x) => x.phasePaused && x.phaseRemainingMs === 0, 3000);
    assert.deepEqual(s.continueVote, { up: 0, neutral: 0, down: 0 });
  });

  await t.test('with hidden counts, no role receives per-topic numbers during voting', async () => {
    const { m, p, admin, startPhase, addTopic } = await setup(app, 'HIDE1');
    const viewer = await app.joinViewer(m.meetingId);
    assert.deepEqual(await call(p, 'set_options', { hideVotes: true }), { ok: false, error: 'not_authorized' });
    assert.deepEqual(await call(admin, 'set_options', { hideVotes: true }), { ok: true });
    await startPhase('create');
    const topic = await addTopic('Secret favourite');
    await startPhase('voting');
    await call(p, 'vote', { topicId: topic.id });
    for (const socket of [admin, p, viewer]) {
      const s = await stateWhere(socket, (x) => x.totals.votesCast === 1);
      assert.equal(s.votesHidden, true);
      assert.equal(s.topics[0].votes, null);
    }
    assert.deepEqual(p.lastVotes.topicCounts, { [topic.id]: 1 });
    await call(admin, 'next_topic', {});
    const revealed = await stateWhere(viewer, (x) => x.phase === 'discuss');
    assert.equal(revealed.topics[0].votes, 1);
    // The setting survives a save and reload
    app.flush();
    const saved = JSON.parse(require('fs').readFileSync(require('path').join(app.dataDir, 'state.json'), 'utf8'));
    assert.equal(saved.HIDE1.hideVotes, true);
  });
});

test('review fixes for the continue vote and hidden totals', async (t) => {
  await t.test("every tab of one browser sees that browser's votes and answer", async () => {
    const app = await startApp({ limits: { minPhaseMs: 150 } });
    t.after(() => app.stop());
    const { m, admin, startPhase } = await setup(app, 'TABS1');
    const cookie = await app.participantCookie(m.meetingId);
    const tab1 = await app.joinWithCookie(m.meetingId, cookie);
    const tab2 = await app.joinWithCookie(m.meetingId, cookie);
    await startPhase('create');
    const { topicId } = await call(tab1, 'submit_topic', { title: 'A' });
    await startPhase('voting');
    await call(tab1, 'vote', { topicId });
    await votesWhere(tab2, (v) => v.topicCounts[topicId] === 1);

    // The facilitator deletes the topic: both tabs get the vote back
    await call(admin, 'delete_topic', { topicId });
    await votesWhere(tab1, (v) => Object.keys(v.topicCounts).length === 0);
    await votesWhere(tab2, (v) => Object.keys(v.topicCounts).length === 0);

    const again = (await call(tab1, 'submit_topic', { title: 'B' })).topicId;
    assert.equal(again, undefined, 'collecting is over');
    await call(admin, 'submit_topic', { title: 'B' });
    const b = (await stateWhere(admin, (x) => x.topics.length === 1)).topics[0].id;
    await call(admin, 'start_phase', { phase: 'discuss', topicId: b, minutes: 0.001 });
    await stateWhere(tab1, (x) => !!x.continueVote, 3000);
    await call(tab2, 'continue_vote', { choice: 'neutral' });
    await votesWhere(tab1, (v) => v.continueChoice === 'neutral');
  });

  await t.test('after a restart an expired discussion asks again and hidden totals are still hidden', async () => {
    const first = await startApp({ keepDataDir: true, limits: { minPhaseMs: 100 } });
    const { m, p, admin, startPhase, addTopic } = await setup(first, 'RESTORE9');
    await call(admin, 'set_options', { hideVotes: true });
    await startPhase('create');
    const a = await addTopic('A'); await addTopic('B');
    await startPhase('voting');
    await call(p, 'vote', { topicId: a.id });
    await first.stop();

    const second = await startApp({ dataDir: first.dataDir, keepDataDir: true, limits: { minPhaseMs: 100 } });
    let viewer = await second.joinViewer('RESTORE9');
    assert.equal(viewer.lastState.config.hideVotes, true);
    assert.equal(viewer.lastState.votesHidden, true);
    assert.deepEqual(viewer.lastState.topics.map((x) => x.votes), [null, null]);
    const admin2 = await second.joinAdmin(m);
    await call(admin2, 'next_topic', {});
    assert.equal((await stateWhere(viewer, (x) => x.phase === 'discuss')).votesHidden, false);
    // Let the discussion run out, then restart while it is waiting on the room
    await call(admin2, 'start_phase', { phase: 'discuss', topicId: a.id, minutes: 0.001 });
    await stateWhere(viewer, (x) => !!x.continueVote, 3000);
    await second.stop();

    const third = await startApp({ dataDir: first.dataDir });
    t.after(() => third.stop());
    viewer = await third.joinViewer('RESTORE9');
    assert.deepEqual(viewer.lastState.continueVote, { up: 0, neutral: 0, down: 0 });
    assert.equal(viewer.lastState.votesHidden, false);
  });
});

test('own topics, notes and the summary page', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());

  await t.test('a participant is told which topics are theirs and can reword or withdraw them', async () => {
    const { m, p, admin, startPhase } = await setup(app, 'OWN1');
    const other = await app.joinParticipant(m.meetingId);
    await startPhase('create');
    const { topicId } = await call(p, 'submit_topic', { title: 'Mine' });
    const theirs = (await call(other, 'submit_topic', { title: 'Theirs' })).topicId;
    await votesWhere(p, (v) => v.myTopicIds.length === 1);
    assert.deepEqual(p.lastVotes.myTopicIds, [topicId]);
    assert.deepEqual(other.lastVotes.myTopicIds, [theirs]);
    // Nobody else learns who wrote what
    assert.ok(!JSON.stringify(admin.lastState).includes('myTopicIds'));
    assert.ok(!('authorId' in admin.lastState.topics[0]));

    assert.deepEqual(await call(p, 'edit_topic', { topicId, title: 'Mine, reworded' }), { ok: true });
    assert.deepEqual(await call(p, 'edit_topic', { topicId: theirs, title: 'Hijack' }), { ok: false, error: 'not_yours' });
    assert.deepEqual(await call(p, 'delete_topic', { topicId: theirs }), { ok: false, error: 'not_yours' });
    assert.deepEqual(await call(p, 'delete_topic', { topicId }), { ok: true });
    const s = await stateWhere(admin, (x) => x.topics.length === 1);
    assert.equal(s.topics[0].title, 'Theirs');
    await votesWhere(p, (v) => v.myTopicIds.length === 0);

    await startPhase('voting');
    assert.deepEqual(await call(other, 'edit_topic', { topicId: theirs, title: 'Late edit' }), { ok: false, error: 'not_create_phase' });
    assert.deepEqual(await call(other, 'delete_topic', { topicId: theirs }), { ok: false, error: 'not_create_phase' });
    // The facilitator still can
    assert.deepEqual(await call(admin, 'edit_topic', { topicId: theirs, title: 'Tidied' }), { ok: true });
  });

  await t.test('facilitator notes reach everyone and survive a restart', async () => {
    const first = await startApp({ keepDataDir: true });
    const { m, p, admin, startPhase, addTopic } = await setup(first, 'NOTES1');
    await startPhase('create');
    const topic = await addTopic('Retro format');
    assert.deepEqual(await call(admin, 'set_notes', { topicId: topic.id, notes: 'Try 4Ls next time\n- Sam owns it' }), { ok: true });
    const seen = await stateWhere(p, (x) => x.topics[0].notes !== '');
    assert.equal(seen.topics[0].notes, 'Try 4Ls next time\n- Sam owns it');
    await call(admin, 'start_phase', { phase: 'discuss', topicId: topic.id });
    await sleep(120);
    await call(admin, 'next_topic', {});
    const spent = (await stateWhere(admin, (x) => x.topics[0].column === 'done')).topics[0].discussedMs;
    assert.ok(spent >= 100 && spent < 5000, `discussedMs ${spent}`);
    await first.stop();

    const second = await startApp({ dataDir: first.dataDir });
    t.after(() => second.stop());
    const viewer = await second.joinViewer('NOTES1');
    assert.equal(viewer.lastState.topics[0].notes, 'Try 4Ls next time\n- Sam owns it');
    assert.equal(viewer.lastState.topics[0].discussedMs, spent);
    assert.equal(viewer.lastState.createdAt, first.meetings.get('NOTES1').createdAt);
  });

  await t.test('the summary page exists for real meetings only', async () => {
    await app.createMeeting('SUMM1');
    assert.equal((await app.api('GET', '/summary/summ1')).status, 200);
    const missing = await app.api('GET', '/summary/NOPE99');
    assert.equal(missing.status, 302);
    assert.equal(missing.headers.get('location'), '/?missing=NOPE99');
  });
});

test('time accounting survives restarts in every timer state', async (t) => {
  const dirFor = () => require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'cafe-lean-spent-'));
  const write = (dir, meeting) => require('fs').writeFileSync(require('path').join(dir, 'state.json'), JSON.stringify({ SPENT1: meeting }));
  const base = (extra) => ({
    id: 'SPENT1', adminTokenHash: require('../src/security').hashToken('tok'), createdAt: Date.now() - 600_000,
    topics: [{ id: 'topic00001', title: 'A', votes: 0, column: 'doing', createdAt: 1, discussedMs: 5000 }],
    votesByParticipant: [], phase: 'discuss', currentTopicId: 'topic00001', ...extra,
  });
  const spentAfter = async (dir) => {
    const app = await startApp({ dataDir: dir });
    t.after(() => app.stop());
    const admin = await app.joinAdmin({ meetingId: 'SPENT1', adminToken: 'tok' });
    const before = admin.lastState;
    await call(admin, 'end_phase', {});
    const after = await stateWhere(admin, (x) => x.phase === null);
    return { before, spent: after.topics[0].discussedMs };
  };

  await t.test('timer ran out while the server was down: only time up to the end is counted', async () => {
    const dir = dirFor();
    const now = Date.now();
    // Discussion started 150 s ago with 60 s on the clock; the server was down when it ended
    write(dir, base({ phaseEndsAt: now - 90_000, phasePaused: false, discussingSince: now - 150_000 }));
    const { before, spent } = await spentAfter(dir);
    assert.equal(before.phasePaused, true);
    assert.equal(before.discussingSince, null);
    assert.equal(spent, 5000 + 60_000);
  });

  await t.test('paused across the restart: nothing is added', async () => {
    const dir = dirFor();
    write(dir, base({ phasePaused: true, phaseRemainingMs: 30_000, phaseEndsAt: null, discussingSince: Date.now() - 500_000 }));
    const { before, spent } = await spentAfter(dir);
    assert.equal(before.discussingSince, null);
    assert.equal(spent, 5000);
  });

  await t.test('still running after the restart: the time while down counts, and absurd saved values are capped', async () => {
    const dir = dirFor();
    const now = Date.now();
    const m = base({ phaseEndsAt: now + 120_000, phasePaused: false, discussingSince: now - 40_000 });
    m.topics[0].discussedMs = 1e300;
    write(dir, m);
    const { before, spent } = await spentAfter(dir);
    assert.ok(before.discussingSince > 0);
    const day = 24 * 60 * 60 * 1000;
    assert.ok(spent >= day + 40_000 && spent < day + 45_000, `spent ${spent}`);
  });
});

test('who is here', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());

  await t.test('names appear only once three people have joined, and each person is told their own', async () => {
    const { m, admin, p } = await setup(app, 'FACES1');
    // The participant always knows what they are called
    const mine = (await votesWhere(p, (v) => !!v.you)).you;
    assert.match(mine.name, /^[A-Z][a-z]+ [A-Z][A-Za-z ]+$/);
    assert.ok(Number.isInteger(mine.hue) && mine.hue >= 0 && mine.hue < 8);
    // One or two people: a count, no names (a name beside "a topic just appeared" would say who wrote it)
    assert.deepEqual((await stateWhere(admin, (s) => s.totals.participants === 1)).people, []);
    const q = await app.joinParticipant(m.meetingId);
    assert.deepEqual((await stateWhere(admin, (s) => s.totals.participants === 2)).people, []);
    const r = await app.joinParticipant(m.meetingId);
    const three = await stateWhere(admin, (s) => s.people.length === 3);
    assert.deepEqual(Object.keys(three.people[0]).sort(), ['hue', 'name']);
    assert.ok(three.people.some((person) => person.name === mine.name && person.hue === mine.hue));
    // Leaving does not take a name off the list: it shows who has joined, not who is connected
    // this second, so nobody can read presence at the moment something happened
    q.close();
    const afterLeave = await stateWhere(admin, (s) => s.totals.participants === 2);
    assert.deepEqual(afterLeave.people, three.people);
    r.close();
  });

  await t.test('the order of the list has nothing to do with the order of arrival', async () => {
    const orders = new Set();
    for (const code of ['ORDER1', 'ORDER2', 'ORDER3', 'ORDER4', 'ORDER5', 'ORDER6']) {
      const m = await app.createMeeting(code);
      const admin = await app.joinAdmin(m);
      const names = [];
      for (let i = 0; i < 3; i += 1) {
        const p = await app.joinParticipant(m.meetingId);
        names.push((await votesWhere(p, (v) => !!v.you)).you.name);
      }
      const listed = (await stateWhere(admin, (s) => s.people.length === 3)).people.map((person) => person.name);
      assert.deepEqual(listed.slice().sort(), names.slice().sort());
      orders.add(listed.map((name) => names.indexOf(name)).join(''));
    }
    // Six meetings all listed in arrival order would be a 1-in-46656 fluke
    assert.ok(orders.size > 1 || !orders.has('012'), `orders seen: ${Array.from(orders)}`);
  });

  await t.test('the same browser keeps its name when it comes back, and gets another one in another meeting', async () => {
    const m = await app.createMeeting('SAMEME');
    const cookie = await app.participantCookie(m.meetingId);
    const first = await app.joinWithCookie(m.meetingId, cookie);
    const name = (await votesWhere(first, (v) => !!v.you)).you;
    first.close();
    const again = await app.joinWithCookie(m.meetingId, cookie);
    assert.deepEqual((await votesWhere(again, (v) => !!v.you)).you, name);
    // 1600 names: the chance of the same one twice in another meeting is small enough to assert on a few
    const others = [];
    for (const code of ['OTHER1', 'OTHER2', 'OTHER3']) {
      const other = await app.createMeeting(code);
      const socket = await app.joinWithCookie(other.meetingId, cookie);
      others.push((await votesWhere(socket, (v) => !!v.you)).you.name);
    }
    assert.ok(others.some((otherName) => otherName !== name.name));
  });

  await t.test('a nickname cannot be worked out from the participant id without the server secret', () => {
    const { nicknameFor } = require('../src/nicknames');
    const names = new Set(['secret-one', 'secret-two', 'secret-three', 'secret-four', 'secret-five'].map((secret) => nicknameFor('participant-1', secret).name));
    assert.ok(names.size > 1);
  });
});

test('reactions', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());
  const discussing = async (code) => {
    const ctx = await setup(app, code);
    await ctx.startPhase('create');
    const topic = await ctx.addTopic('Something to react to');
    await ctx.startPhase('discuss', { topicId: topic.id });
    return ctx;
  };

  await t.test('they reach the whole room as one small message', async () => {
    const { m, admin, p } = await discussing('REACT1');
    const viewer = app.connect();
    await call(viewer, 'join', { meetingId: m.meetingId, role: 'viewer' });
    const seen = nextEvent(viewer, 'reactions');
    assert.deepEqual(await call(p, 'react', { meetingId: m.meetingId, emoji: 'clap' }), { ok: true });
    assert.deepEqual(await call(admin, 'react', { meetingId: m.meetingId, emoji: 'heart' }), { ok: true });
    assert.deepEqual(await seen, { clap: 1, heart: 1 });
  });

  await t.test('only known emoji, only from people taking part, only while a topic is discussed', async () => {
    const { m, admin, p, startPhase } = await setup(app, 'REACT2');
    assert.deepEqual(await call(p, 'react', { meetingId: m.meetingId, emoji: 'up' }), { ok: false, error: 'not_discussing' });
    await startPhase('create');
    const title = 'Topic';
    p.emit('submit_topic', { meetingId: m.meetingId, title });
    const topic = (await stateWhere(admin, (s) => s.topics.length === 1)).topics[0];
    await startPhase('discuss', { topicId: topic.id });
    assert.deepEqual(await call(p, 'react', { meetingId: m.meetingId, emoji: '<img>' }), { ok: false, error: 'invalid_reaction' });
    assert.deepEqual(await call(p, 'react', { meetingId: m.meetingId }), { ok: false, error: 'invalid_reaction' });
    const viewer = app.connect();
    await call(viewer, 'join', { meetingId: m.meetingId, role: 'viewer' });
    assert.deepEqual(await call(viewer, 'react', { meetingId: m.meetingId, emoji: 'up' }), { ok: false, error: 'not_participant' });
    await call(admin, 'end_meeting', { meetingId: m.meetingId });
    assert.deepEqual(await call(p, 'react', { meetingId: m.meetingId, emoji: 'up' }), { ok: false, error: 'not_discussing' });
  });

  await t.test('the pace is per person, however many tabs they open, and the room has a ceiling', async () => {
    const { m, p } = await discussing('REACT3');
    assert.deepEqual(await call(p, 'react', { meetingId: m.meetingId, emoji: 'up' }), { ok: true });
    assert.deepEqual(await call(p, 'react', { meetingId: m.meetingId, emoji: 'up' }), { ok: false, error: 'slow_down' });
    // The same browser in a second tab shares the allowance
    const cookie = await app.participantCookie(m.meetingId);
    const tabA = await app.joinWithCookie(m.meetingId, cookie);
    const tabB = await app.joinWithCookie(m.meetingId, cookie);
    assert.deepEqual(await call(tabA, 'react', { meetingId: m.meetingId, emoji: 'up' }), { ok: true });
    assert.deepEqual(await call(tabB, 'react', { meetingId: m.meetingId, emoji: 'up' }), { ok: false, error: 'slow_down' });
    // Forty people tapping in the same instant still arrive as one message of at most 24 emoji
    await sleep(350);
    const viewer = app.connect();
    await call(viewer, 'join', { meetingId: m.meetingId, role: 'viewer' });
    const batch = nextEvent(viewer, 'reactions');
    const crowd = await Promise.all(Array.from({ length: 40 }, () => app.joinParticipant(m.meetingId)));
    await Promise.all(crowd.map((socket) => call(socket, 'react', { meetingId: m.meetingId, emoji: 'clap' })));
    const counts = await batch;
    assert.ok(counts.clap > 0 && counts.clap <= 24, `clap count was ${counts.clap}`);
  });

  await t.test('the host can switch them off for the meeting', async () => {
    const { m, admin, p } = await discussing('REACT4');
    assert.equal(admin.lastState.config.reactions, true);
    assert.deepEqual(await call(p, 'set_reactions', { meetingId: m.meetingId, on: false }), { ok: false, error: 'not_authorized' });
    assert.deepEqual(await call(admin, 'set_reactions', { meetingId: m.meetingId, on: 'no' }), { ok: false, error: 'invalid_option' });
    assert.deepEqual(await call(admin, 'set_reactions', { meetingId: m.meetingId, on: false }), { ok: true });
    await stateWhere(p, (s) => s.config.reactions === false);
    assert.deepEqual(await call(p, 'react', { meetingId: m.meetingId, emoji: 'up' }), { ok: false, error: 'reactions_off' });
    assert.deepEqual(await call(admin, 'set_reactions', { meetingId: m.meetingId, on: true }), { ok: true });
    assert.deepEqual(await call(p, 'react', { meetingId: m.meetingId, emoji: 'up' }), { ok: true });
  });
});

test('people can use their own name instead of the nickname', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());
  const { m, admin, p } = await setup(app, 'NAMES1');
  await app.joinParticipant(m.meetingId);
  await app.joinParticipant(m.meetingId);
  const nickname = (await votesWhere(p, (v) => !!v.you)).you.name;
  const has = (name) => (s) => s.people.some((person) => person.name === name);

  assert.deepEqual(await call(p, 'set_name', { meetingId: m.meetingId, name: '  Dana‮   Okafor \n' }), { ok: true, name: 'Dana Okafor' });
  const named = await stateWhere(admin, has('Dana Okafor'));
  assert.equal(named.people.find((person) => person.name === 'Dana Okafor').custom, true);
  assert.equal((await votesWhere(p, (v) => v.you.name === 'Dana Okafor')).you.custom, true);
  // Long names are cut, markup is just text, nonsense and invisible names are refused
  assert.equal((await call(p, 'set_name', { meetingId: m.meetingId, name: 'x'.repeat(100) })).name.length, 24);
  assert.equal((await call(p, 'set_name', { meetingId: m.meetingId, name: '<b>Sam</b>' })).name, '<b>Sam</b>');
  assert.deepEqual(await call(p, 'set_name', { meetingId: m.meetingId, name: 42 }), { ok: false, error: 'invalid_name' });
  assert.deepEqual(await call(p, 'set_name', { meetingId: m.meetingId, name: '​ ‏' }), { ok: false, error: 'invalid_name' });
  assert.deepEqual(await call(p, 'set_name', { meetingId: m.meetingId, name: 'ㅤ⠀' }), { ok: false, error: 'invalid_name' });
  // Clearing it brings the nickname back
  assert.deepEqual(await call(p, 'set_name', { meetingId: m.meetingId, name: '' }), { ok: true, name: nickname });
  const back = await stateWhere(admin, (s) => has(nickname)(s) && !s.people.some((person) => person.custom));
  assert.equal(back.people.length, 3);
  // Only people taking part have a name to set
  assert.deepEqual(await call(admin, 'set_name', { meetingId: m.meetingId, name: 'Boss' }), { ok: false, error: 'not_participant' });
  // Names are not written to disk
  await call(p, 'set_name', { meetingId: m.meetingId, name: 'Secret Name' });
  app.flush();
  assert.equal(require('fs').readFileSync(require('path').join(app.dataDir, 'state.json'), 'utf8').includes('Secret Name'), false);
});

test('the host has a ballot too', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());
  const joinHost = async (m, cookie) => {
    const socket = app.connect(cookie ? { extraHeaders: { cookie } } : {});
    assert.deepEqual(await call(socket, 'join', { meetingId: m.meetingId, role: 'admin', adminToken: m.adminToken }), { ok: true, role: 'admin' });
    return socket;
  };

  await t.test('the host votes within the same limit as everyone, and is not counted as a participant', async () => {
    const { m, admin, p, startPhase, addTopic } = await setup(app, 'HOSTV1');
    const host = await joinHost(m);
    const ballot = await votesWhere(host, (v) => v.max === 3);
    assert.deepEqual(ballot.topicCounts, {});
    await startPhase('create');
    const a = (await addTopic('A')).id;
    const b = (await addTopic('B')).id;
    await startPhase('voting');
    assert.deepEqual(await call(host, 'vote', { meetingId: m.meetingId, topicId: a }), { ok: true });
    assert.deepEqual(await call(host, 'vote', { meetingId: m.meetingId, topicId: a }), { ok: true });
    assert.deepEqual(await call(host, 'vote', { meetingId: m.meetingId, topicId: b }), { ok: true });
    assert.deepEqual(await call(host, 'vote', { meetingId: m.meetingId, topicId: b }), { ok: false, error: 'no_votes_left' });
    assert.deepEqual((await votesWhere(host, (v) => v.topicCounts[a] === 2 && v.topicCounts[b] === 1)).topicCounts, { [a]: 2, [b]: 1 });
    assert.deepEqual(await call(host, 'unvote', { meetingId: m.meetingId, topicId: a }), { ok: true });
    const state = await stateWhere(admin, (s) => s.totals.votesCast === 2);
    assert.equal(state.totals.voters, 1); // one person has voted: the host
    assert.equal(state.totals.participants, 1); // still only the one participant
    assert.deepEqual(state.people, []);
    // The participant's own ballot is untouched
    assert.deepEqual(await call(p, 'vote', { meetingId: m.meetingId, topicId: b }), { ok: true });
    assert.equal((await stateWhere(admin, (s) => s.totals.voters === 2)).totals.votesCast, 3);
    // The host leaving does not take a participant off the count
    host.close();
    await sleep(150);
    assert.equal(admin.lastState.totals.participants, 1);
  });

  await t.test('the ballot goes with the role: every device the host uses shows and spends the same votes', async () => {
    const { m, admin, startPhase, addTopic } = await setup(app, 'HOSTV2');
    const laptop = await joinHost(m);
    const phone = await joinHost(m, await app.participantCookie(m.meetingId)); // another device, cookie or not
    await startPhase('create');
    const a = (await addTopic('A')).id;
    await startPhase('voting');
    for (const socket of [laptop, phone, laptop]) assert.deepEqual(await call(socket, 'vote', { meetingId: m.meetingId, topicId: a }), { ok: true });
    assert.deepEqual(await call(phone, 'vote', { meetingId: m.meetingId, topicId: a }), { ok: false, error: 'no_votes_left' });
    assert.equal((await stateWhere(admin, (s) => s.totals.votesCast === 3)).totals.voters, 1);
    // Both devices see the same three votes
    assert.equal((await votesWhere(phone, (v) => v.topicCounts[a] === 3)).topicCounts[a], 3);
    assert.equal((await votesWhere(laptop, (v) => v.topicCounts[a] === 3)).topicCounts[a], 3);
  });

  await t.test('a host is still not a participant for names or the time-up question; a wrong key gets no ballot', async () => {
    const { m, startPhase, addTopic } = await setup(app, 'HOSTV3');
    const host = await joinHost(m);
    await startPhase('create');
    const a = (await addTopic('A')).id;
    await startPhase('voting');
    assert.deepEqual(await call(host, 'set_name', { meetingId: m.meetingId, name: 'Boss' }), { ok: false, error: 'not_participant' });
    assert.deepEqual(await call(host, 'continue_vote', { meetingId: m.meetingId, choice: 'up' }), { ok: false, error: 'not_participant' });
    const impostor = app.connect();
    assert.deepEqual(await call(impostor, 'join', { meetingId: m.meetingId, role: 'admin', adminToken: 'wrong' }), { ok: true, role: 'viewer' });
    assert.equal(await noEvent(impostor, 'your_votes'), true);
    assert.deepEqual(await call(impostor, 'vote', { meetingId: m.meetingId, topicId: a }), { ok: false, error: 'not_participant' });
  });

  await t.test('switching roles on one connection never leaves a ballot or a count behind', async () => {
    const { m, admin } = await setup(app, 'HOSTV4');
    const cookie = await app.participantCookie(m.meetingId);
    const socket = app.connect({ extraHeaders: { cookie } });
    assert.equal((await call(socket, 'join', { meetingId: m.meetingId, role: 'participant' })).role, 'participant');
    await stateWhere(admin, (s) => s.totals.participants === 2);
    // The same connection signs in as host: it stops counting as a participant
    assert.equal((await call(socket, 'join', { meetingId: m.meetingId, role: 'admin', adminToken: m.adminToken })).role, 'admin');
    await stateWhere(admin, (s) => s.totals.participants === 1);
    assert.deepEqual(await call(socket, 'set_name', { meetingId: m.meetingId, name: 'X' }), { ok: false, error: 'not_participant' });
    // ...and then only watches: no ballot at all
    assert.equal((await call(socket, 'join', { meetingId: m.meetingId, role: 'viewer' })).role, 'viewer');
    assert.deepEqual(await call(socket, 'vote', { meetingId: m.meetingId, topicId: 'x' }), { ok: false, error: 'not_participant' });
    assert.equal(admin.lastState.totals.participants, 1);
  });

  await t.test('the host page does not hand out identities, and is never rate limited', async () => {
    const m = await app.createMeeting('HOSTV5');
    for (let i = 0; i < 5; i += 1) {
      const res = await app.api('GET', `/admin/${m.meetingId}`);
      assert.equal(res.status, 200);
      assert.deepEqual(res.headers.getSetCookie(), []);
    }
  });
});

test('a new meeting hides vote totals by default; HIDE_VOTES=false turns that off', async (t) => {
  const app = await startApp({ config: { hideVotes: undefined } });
  t.after(() => app.stop());
  const { m, admin, p, startPhase, addTopic } = await setup(app, 'HIDDEN1');
  assert.equal(admin.lastState.config.hideVotes, true);
  await startPhase('create');
  const a = (await addTopic('A')).id;
  await startPhase('voting');
  await call(p, 'vote', { meetingId: m.meetingId, topicId: a });
  const voting = await stateWhere(admin, (s) => s.totals.votesCast === 1);
  assert.equal(voting.topics[0].votes, null);
  assert.equal(voting.votesHidden, true);
  const { configFromEnv } = require('../src/app');
  assert.equal(configFromEnv({}).hideVotes, true);
  assert.equal(configFromEnv({ HIDE_VOTES: 'false' }).hideVotes, false);
});

test('merging topics: host only, and each voter gets their combined votes', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());
  const { admin, p, auth, startPhase, addTopic } = await setup(app, 'MERGE1');
  await startPhase('create');
  const a = await addTopic('Flaky CI builds');
  const b = await addTopic('CI builds are flaky');
  await startPhase('voting');
  p.emit('vote', { ...auth, topicId: a.id });
  p.emit('vote', { ...auth, topicId: b.id });
  await votesWhere(p, (v) => v.topicCounts[a.id] === 1 && v.topicCounts[b.id] === 1);

  assert.deepEqual(await call(p, 'merge_topics', { ...auth, sourceId: b.id, targetId: a.id }), { ok: false, error: 'not_authorized' });
  const res = await call(admin, 'merge_topics', { ...auth, sourceId: b.id, targetId: a.id, title: 'Flaky CI' });
  assert.equal(res.ok, true);
  const votes = await votesWhere(p, (v) => v.topicCounts[a.id] === 2);
  assert.equal(votes.topicCounts[b.id], undefined);
  const state = await stateWhere(admin, topicCount(1));
  assert.equal(state.topics[0].title, 'Flaky CI');
  assert.equal(state.topics[0].votes, 2);
});

test('undo: host only, takes back the last step, and never reveals hidden totals', async (t) => {
  const app = await startApp({ config: { hideVotes: true } });
  t.after(() => app.stop());
  const { admin, p, auth, startPhase, addTopic } = await setup(app, 'UNDO1');
  await startPhase('create');
  const topic = await addTopic('Pairing rota');
  await startPhase('voting');
  assert.equal((await stateWhere(admin, (s) => !!s.undo)).undo.label, 'Start voting');
  p.emit('vote', { ...auth, topicId: topic.id });
  await votesWhere(p, (v) => v.topicCounts[topic.id] === 1);

  // A step the server refuses leaves the previous undo in place
  assert.equal((await call(admin, 'start_phase', { ...auth, phase: 'nonsense' })).ok, false);
  assert.equal(admin.lastState.undo.label, 'Start voting');

  assert.deepEqual(await call(p, 'undo_step', auth), { ok: false, error: 'not_authorized' });
  assert.equal((await call(admin, 'undo_step', auth)).ok, true);
  const back = await stateWhere(p, inPhase('create'));
  assert.equal(back.votesHidden, true);
  assert.equal(back.topics[0].votes, null);
  assert.deepEqual(await call(admin, 'undo_step', auth), { ok: false, error: 'nothing_to_undo' });
});

test('undo brings back a keep-going question with each phone showing its own answer', async (t) => {
  const app = await startApp({ limits: { minPhaseMs: 0 } });
  t.after(() => app.stop());
  const { admin, p, auth, startPhase, addTopic } = await setup(app, 'UNDO2');
  await startPhase('create');
  const one = await addTopic('One');
  await addTopic('Two');
  await startPhase('voting');
  admin.emit('start_phase', { ...auth, phase: 'discuss', topicId: one.id, minutes: 0.001 });
  await stateWhere(p, (s) => !!s.continueVote);
  p.emit('continue_vote', { ...auth, choice: 'up' });
  await votesWhere(p, (v) => v.continueChoice === 'up');
  await call(admin, 'next_topic', auth);
  await stateWhere(p, (s) => !s.continueVote);
  p.lastVotes = null; // only a fresh message after the undo counts
  assert.equal((await call(admin, 'undo_step', auth)).ok, true);
  await stateWhere(p, (s) => !!s.continueVote && s.continueVote.up === 1);
  await votesWhere(p, (v) => v.continueChoice === 'up');
});
