const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildLeaderboard } = require('../.test-build/backend/leaderboard/rank.js');
const { buildLeaderboardCsv } = require('../.test-build/backend/leaderboard/csv.js');

test('buildLeaderboardCsv serializes completed, in-progress, and not-started teams in order', () => {
  const snapshot = buildLeaderboard(
    [
      {
        teamId: 'T03',
        teamName: 'Waiting',
        solvedClues: 0,
        totalClues: 5,
        startedAt: null,
        completedAt: null,
      },
      {
        teamId: 'T02',
        teamName: 'Active',
        solvedClues: 2,
        totalClues: 5,
        startedAt: '2026-12-15T10:00:00.000Z',
        completedAt: null,
      },
      {
        teamId: 'T01',
        teamName: 'Winner',
        solvedClues: 5,
        totalClues: 5,
        startedAt: '2026-12-15T10:00:00.000Z',
        completedAt: '2026-12-15T10:02:03.456Z',
      },
    ],
    Date.parse('2026-12-15T10:03:00.000Z')
  );

  const csv = buildLeaderboardCsv(snapshot);
  const lines = csv.trimEnd().split('\r\n');
  assert.equal(lines.length, 4);
  assert.equal(
    lines[0],
    'Rank,Team ID,Team Name,Status,Clues Solved,Total Clues,Elapsed Time,Elapsed Ms,Started At,Completed At'
  );
  assert.equal(
    lines[1],
    '1,T01,Winner,completed,5,5,00:02:03.456,123456,2026-12-15T10:00:00.000Z,2026-12-15T10:02:03.456Z'
  );
  assert.equal(
    lines[2],
    ',T02,Active,in_progress,2,5,00:03:00.000,180000,2026-12-15T10:00:00.000Z,'
  );
  assert.equal(lines[3], ',T03,Waiting,not_started,0,5,,,,');
});

test('buildLeaderboardCsv escapes quotes/commas and neutralizes spreadsheet formulas', () => {
  const snapshot = buildLeaderboard(
    [
      {
        teamId: 'T01',
        teamName: '=CMD("calc"), "Alpha"',
        solvedClues: 0,
        totalClues: 3,
        startedAt: null,
        completedAt: null,
      },
    ],
    1_000
  );

  const lines = buildLeaderboardCsv(snapshot).trimEnd().split('\r\n');
  assert.equal(lines[1], `,T01,"'=CMD(""calc""), ""Alpha""",not_started,0,3,,,,`);
});
