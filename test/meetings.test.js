const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeVoteRecordValue,
  votesRecordToPlainObject,
  newMeeting,
  meetingStateForClient,
} = require('../src/meetings');

const config = { createMin: 5, votingMin: 3, discussMin: 5, maxVotes: 3 };

test('normalizeVoteRecordValue handles empty and legacy shapes', () => {
  assert.deepEqual(normalizeVoteRecordValue(null), { total: 0, topics: new Map() });
  assert.deepEqual(normalizeVoteRecordValue(new Set(['a', 'b'])), { total: 2, topics: new Map([['a', 1], ['b', 1]]) });
  assert.deepEqual(normalizeVoteRecordValue(['a', 'a']), { total: 2, topics: new Map([['a', 2]]) });
  assert.deepEqual(
    normalizeVoteRecordValue({ total: 99, topics: [['a', 2], ['b', 0], [3, 1]] }),
    { total: 2, topics: new Map([['a', 2]]) },
  );
  assert.deepEqual(normalizeVoteRecordValue({ topics: { a: 1, b: '2' } }), { total: 3, topics: new Map([['a', 1], ['b', 2]]) });
});

test('votesRecordToPlainObject returns topic counts', () => {
  assert.deepEqual(votesRecordToPlainObject({ total: 3, topics: new Map([['a', 2], ['b', 1]]) }), { a: 2, b: 1 });
  assert.deepEqual(votesRecordToPlainObject(null), {});
});

test('newMeeting starts with defaults from config and no phase', () => {
  const m = newMeeting({ id: 'ABCD', adminToken: 'secret', config });
  assert.equal(m.phase, null);
  assert.deepEqual(m.durations, { create: 5, voting: 3, discuss: 5 });
  assert.equal(m.maxVotesPerParticipant, 3);
});

test('client state never includes the admin token or voter identities', () => {
  const m = newMeeting({ id: 'ABCD', adminToken: 'secret-token', config });
  m.topics.push({ id: 't1', title: 'Hello', authorId: 'p1', votes: 1, voters: new Map([['p1', 1]]), column: 'todo', createdAt: 1 });
  m.votesByParticipant.set('p1', { total: 1, topics: new Map([['t1', 1]]) });
  const json = JSON.stringify(meetingStateForClient(m, config));
  assert.ok(!json.includes('secret-token'));
  assert.ok(!json.includes('p1'));
  assert.equal(JSON.parse(json).totals.votesCast, 1);
});
