const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildLeaderboard } = require('../.test-build/backend/leaderboard/rank.js');
const iso = ms => new Date(ms).toISOString();
const run = (teamId, start, end, solved) => ({teamId, teamName: teamId, startedAt: start === null ? null : iso(start), completedAt: end === null ? null : iso(end), solvedClues: solved, totalClues: 3});

test('ranks by duration, not absolute finish timestamp', () => {
  const result = buildLeaderboard([run('Early', 0, 9000, 3), run('Late', 10000, 14000, 3)], 15000);
  assert.deepEqual(result.completed.map(r => [r.teamId, r.rank, r.elapsedMs]), [['Late',1,4000],['Early',2,9000]]);
});
test('unfinished teams are never ranked, timer is server-derived', () => {
  const result = buildLeaderboard([run('Active', 2000, null, 1), run('Waiting', null, null, 0)], 5000);
  assert.equal(result.inProgress[0].elapsedMs,3000);
  assert.equal(result.inProgress[0].rank,null);
  assert.equal(result.notStarted[0].elapsedMs,null);
  assert.equal(result.notStarted[0].rank,null);
});
test('exact duration ties share rank', () => {
  const result = buildLeaderboard([run('B', 0, 2000, 3), run('A', 100, 2100, 3), run('C', 0, 3000, 3)], 4000);
  assert.deepEqual(result.completed.map(r => r.rank),[1,1,3]);
});
test('completion time remains frozen in later snapshots', () => {
  const team = run('A', 1000, 5000, 3);
  assert.equal(buildLeaderboard([team],6000).completed[0].elapsedMs,4000);
  assert.equal(buildLeaderboard([team],30000).completed[0].elapsedMs,4000);
});
test('inconsistent completion is rejected', () => {
  assert.throws(() => buildLeaderboard([run('A',0,1000,2)], 2000));
  assert.throws(() => buildLeaderboard([run('B',0,null,3)], 2000));
  assert.throws(() => buildLeaderboard([run('C',1000,500,3)], 2000));
});
test('50 teams and no input mutation', () => {
  const teams = Array.from({length:50}, (_,i) => run(String(i),0,5000-i,3));
  const original = JSON.stringify(teams);
  const result = buildLeaderboard(teams,6000);
  assert.equal(result.completed.length,50);
  assert.equal(result.completed[0].teamId,'49');
  assert.equal(JSON.stringify(teams),original);
});
