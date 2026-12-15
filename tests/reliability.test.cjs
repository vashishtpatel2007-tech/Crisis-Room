const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { RunStore, RunConflict } = require('../.test-build/backend/database/run-store.js');
const { buildLeaderboard } = require('../.test-build/backend/leaderboard/rank.js');

function tempEnv(t) {
  const dir = mkdtempSync(join(tmpdir(), 'crisis-iic82-rel-'));
  const stores = [];
  t.after(() => {
    for (const store of stores) {
      try {
        store.close();
      } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const dbPath = join(dir, 'runs.sqlite');
  return {
    dbPath,
    open(clock) {
      const store = new RunStore(dbPath, clock);
      stores.push(store);
      return store;
    },
  };
}

test('50 teams with staggered starts and distinct durations rank accurately via RunStore', (t) => {
  const env = tempEnv(t);
  let now = 10_000;
  const store = env.open(() => now);

  const teams = Array.from({ length: 50 }, (_, i) => ({
    id: `T${String(i + 1).padStart(2, '0')}`,
    name: `Team ${String(i + 1).padStart(2, '0')}`,
    totalClues: 3,
  }));
  store.seed(teams);

  // Start teams in reverse order with different start times, and assign distinct
  // durations so finish timestamp order differs from true duration rank.
  const expected = [];
  for (let i = 0; i < 50; i++) {
    const teamId = teams[i].id;
    const startAt = 20_000 + (49 - i) * 1_000;
    const duration = 5_000 + i * 250; // T01 fastest (5000ms), T50 slowest (17250ms)
    now = startAt;
    store.start(teamId);
    now = startAt + Math.floor(duration / 3);
    store.advance(teamId, 0);
    now = startAt + Math.floor((duration * 2) / 3);
    store.advance(teamId, 1);
    now = startAt + duration;
    store.advance(teamId, 2);
    expected.push({ teamId, duration, rank: i + 1 });
  }

  const snapshot = buildLeaderboard(store.readRuns(), 500_000);
  assert.equal(snapshot.completed.length, 50);
  assert.equal(snapshot.inProgress.length, 0);
  assert.equal(snapshot.notStarted.length, 0);
  assert.deepEqual(
    snapshot.completed.map((row) => ({ teamId: row.teamId, duration: row.elapsedMs, rank: row.rank })),
    expected
  );
});

test('concurrent duplicate clue submissions across connections allow only one advance', async (t) => {
  const env = tempEnv(t);
  let now = 1_000;
  const storeA = env.open(() => now);
  const storeB = env.open(() => now);

  storeA.seed([{ id: 'A', name: 'Alpha', totalClues: 3 }]);
  storeA.start('A');
  now = 2_000;

  const attempts = await Promise.allSettled([
    Promise.resolve().then(() => storeA.advance('A', 0)),
    Promise.resolve().then(() => storeB.advance('A', 0)),
  ]);

  const fulfilled = attempts.filter((r) => r.status === 'fulfilled');
  const rejected = attempts.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason instanceof RunConflict);
  assert.equal(storeA.get('A').solvedClues, 1);
});

test('repeated start requests preserve startedAt across progress and completion', (t) => {
  const env = tempEnv(t);
  let now = 1_000;
  const store = env.open(() => now);

  store.seed([{ id: 'A', name: 'Alpha', totalClues: 2 }]);
  const initial = store.start('A');
  assert.equal(initial.startedAt, new Date(1_000).toISOString());

  now = 2_500;
  assert.equal(store.start('A').startedAt, initial.startedAt);

  now = 3_000;
  store.advance('A', 0);
  now = 4_500;
  const afterProgress = store.start('A');
  assert.equal(afterProgress.startedAt, initial.startedAt);
  assert.equal(afterProgress.solvedClues, 1);

  now = 6_000;
  const completed = store.advance('A', 1);
  now = 9_000;
  const afterComplete = store.start('A');
  assert.deepEqual(afterComplete, completed);
});

test('completed runs remain immutable against start and advance attempts', (t) => {
  const env = tempEnv(t);
  let now = 1_000;
  const store = env.open(() => now);

  store.seed([{ id: 'A', name: 'Alpha', totalClues: 2 }]);
  store.start('A');
  now = 2_000;
  store.advance('A', 0);
  now = 5_000;
  const completed = store.advance('A', 1);

  now = 10_000;
  assert.deepEqual(store.start('A'), completed);
  for (const stale of [0, 1, 2]) {
    assert.throws(() => store.advance('A', stale), RunConflict);
  }

  const persisted = store.get('A');
  assert.deepEqual(persisted, completed);
  const snapshot = buildLeaderboard(store.readRuns(), 99_000);
  assert.equal(snapshot.completed[0].elapsedMs, 4_000);
});

test('SQLite persistence preserves completed, in-progress, and not-started runs across reopen', (t) => {
  const env = tempEnv(t);
  let now = 1_000;
  let store = env.open(() => now);
  const teams = [
    { id: 'T1', name: 'Finished', totalClues: 2 },
    { id: 'T2', name: 'Active', totalClues: 3 },
    { id: 'T3', name: 'Waiting', totalClues: 2 },
  ];
  store.seed(teams);
  store.start('T1');
  now = 2_000;
  store.start('T2');
  store.advance('T1', 0);
  now = 3_500;
  store.advance('T1', 1);
  store.advance('T2', 0);
  const beforeCloseRuns = store.readRuns();
  const beforeCloseSnapshot = buildLeaderboard(beforeCloseRuns, 5_000);
  store.close();

  now = 8_000;
  store = env.open(() => now);
  store.seed(teams);

  assert.deepEqual(store.readRuns(), beforeCloseRuns);
  assert.deepEqual(buildLeaderboard(store.readRuns(), 5_000), beforeCloseSnapshot);

  // Active team can continue from persisted progress with original startedAt preserved.
  const continued = store.advance('T2', 1);
  assert.equal(continued.startedAt, new Date(2_000).toISOString());
  assert.equal(continued.solvedClues, 2);
});
