const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { ConfigConflict, RunStore } = require('../.test-build/backend/database/run-store.js');
const { equalOrganizerKey } = require('../.test-build/backend/organizer-auth.js');
const {
  extractParticipantToken,
  findTeamByCode,
  signParticipantToken,
  verifyParticipantToken,
} = require('../.test-build/backend/round1/round1.auth.js');
const {
  assertProductionCredentials,
  loadRound1Config,
  normalizeAnswer,
  validateRound1Config,
} = require('../.test-build/backend/round1/round1.config.js');
const { SlidingWindowLimiter } = require('../.test-build/backend/round1/round1.rate-limit.js');
const { SAMPLE_CLUES, SAMPLE_TEAMS } = require('../.test-build/backend/round1/sample-round1-config.js');
const { buildZipArchive, crc32 } = require('../.test-build/backend/round1/zip.js');

test('normalizeAnswer trims, collapses internal whitespace, and lowercases', () => {
  assert.equal(normalizeAnswer('  MeRiDiAn   7 \t\n '), 'meridian 7');
  assert.equal(normalizeAnswer('IVORY-PROTOCOL'), 'ivory-protocol');
});

test('findTeamByCode matches unique preconfigured codes and rejects blanks or unknowns', () => {
  assert.equal(findTeamByCode(SAMPLE_TEAMS, '  PHX-901  ')?.id, 'T01');
  assert.equal(findTeamByCode(SAMPLE_TEAMS, 'WRONG-000'), null);
  assert.equal(findTeamByCode(SAMPLE_TEAMS, '   '), null);
});

test('participant session tokens verify, reject tampering, and reject expiry', () => {
  const secret = 'test-session-secret-123456';
  const token = signParticipantToken('T01', secret, 10_000, 5_000);
  const verified = verifyParticipantToken(token, secret, 12_000);
  assert.equal(verified?.teamId, 'T01');

  assert.equal(verifyParticipantToken(token, secret, 15_000), null);
  assert.equal(verifyParticipantToken(`${token}x`, secret, 12_000), null);
  assert.equal(verifyParticipantToken(token, 'different-secret-123456', 12_000), null);

  assert.equal(
    extractParticipantToken({ headers: { authorization: `Bearer ${token}` } }),
    token
  );
  assert.equal(
    extractParticipantToken({ headers: { cookie: `other=1; cr_participant_session=${encodeURIComponent(token)}` } }),
    token
  );
});

test('sample config provides 15 staging teams and 5 clues, and production mode enforces explicit credentials and config', () => {
  assert.equal(SAMPLE_TEAMS.length, 15);
  assert.equal(SAMPLE_CLUES.length, 5);
  assert.throws(() => assertProductionCredentials(false, {}), /ORGANIZER_KEY/);
  assert.throws(
    () => assertProductionCredentials(false, { ORGANIZER_KEY: 'local-demo-only', SESSION_SECRET: '0123456789abcdef' }),
    /local-demo-only/
  );
  assert.throws(
    () => assertProductionCredentials(false, { ORGANIZER_KEY: 'prod-org-key', SESSION_SECRET: 'short' }),
    /SESSION_SECRET/
  );
  assert.throws(() => loadRound1Config({ demo: false, env: {} }), /explicit team configuration/);

  const prodCreds = assertProductionCredentials(false, {
    ORGANIZER_KEY: 'prod-org-key',
    SESSION_SECRET: 'prod-session-secret-0123456789',
  });
  assert.equal(prodCreds.organizerKey, 'prod-org-key');
});

test('validateRound1Config rejects duplicate codes and path traversal in resource filePath', () => {
  assert.throws(
    () =>
      validateRound1Config({
        teams: [
          { id: 'T01', name: 'A', code: 'DUP' },
          { id: 'T02', name: 'B', code: 'DUP' },
        ],
        clues: SAMPLE_CLUES,
      }),
    /Duplicate team code/
  );

  assert.throws(
    () =>
      validateRound1Config({
        teams: SAMPLE_TEAMS,
        resourcesBaseDir: tmpdir(),
        clues: [
          {
            index: 0,
            id: 'c1',
            title: 'T',
            prompt: 'P',
            acceptedAnswers: ['ans'],
            resources: [{ id: 'r1', filename: 'x.txt', mimeType: 'text/plain', filePath: '../secret.txt' }],
          },
        ],
      }),
    /escapes configured resources directory/
  );
});

test('RunStore persists round open/closed state across SQLite reopen', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crisis-round-state-'));
  const dbPath = join(dir, 'runs.sqlite');
  let store = new RunStore(dbPath, () => 5_000);
  t.after(() => {
    try {
      store.close();
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  assert.deepEqual(store.getRoundState(), { open: false, updatedAt: null });
  const opened = store.setRoundOpen(true);
  assert.equal(opened.open, true);
  assert.equal(opened.updatedAt, new Date(5_000).toISOString());
  store.close();

  store = new RunStore(dbPath, () => 9_000);
  assert.deepEqual(store.getRoundState(), opened);
  const closed = store.setRoundOpen(false);
  assert.equal(closed.open, false);
  assert.equal(closed.updatedAt, new Date(9_000).toISOString());
});

test('extractParticipantToken handles malformed cookie encoding safely without throwing', () => {
  assert.equal(
    extractParticipantToken({ headers: { cookie: 'cr_participant_session=%ZZ%invalid' } }),
    null
  );
});

test('SlidingWindowLimiter isolates keys and resets after window expiry', () => {
  let now = 10_000;
  const limiter = new SlidingWindowLimiter(3, 5_000, () => now);
  assert.equal(limiter.consume('T01').allowed, true);
  assert.equal(limiter.consume('T01').allowed, true);
  assert.equal(limiter.consume('T01').allowed, true);
  const blocked = limiter.consume('T01');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);

  // Separate team key is unaffected.
  assert.equal(limiter.consume('T02').allowed, true);

  // Advances past window.
  now = 16_000;
  assert.equal(limiter.consume('T01').allowed, true);
});

test('buildZipArchive writes valid PKZIP entries with sanitized unique names and CRC32', () => {
  const payloadA = Buffer.from('first-file-content', 'utf8');
  const payloadB = Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff]);
  const zip = buildZipArchive([
    { filename: '../nested/note.txt', data: payloadA },
    { filename: 'dir\\note.txt', data: payloadB },
  ]);

  // Local header starts at 0 with PK\x03\x04
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  // EOCD is the last 22 bytes with PK\x05\x06 and entry count = 2
  const eocdOffset = zip.length - 22;
  assert.equal(zip.readUInt32LE(eocdOffset), 0x06054b50);
  assert.equal(zip.readUInt16LE(eocdOffset + 10), 2);

  // Entry 1 CRC32 and filename
  const name1Len = zip.readUInt16LE(26);
  assert.equal(zip.subarray(30, 30 + name1Len).toString('utf8'), 'note.txt');
  assert.equal(zip.readUInt32LE(14), crc32(payloadA));
  assert.equal(zip.subarray(30 + name1Len, 30 + name1Len + payloadA.length).equals(payloadA), true);

  // Entry 2 deduplicated filename
  assert.equal(zip.includes(Buffer.from('note-2.txt', 'utf8')), true);
  assert.equal(zip.includes(payloadB), true);
});

test('validateRound1Config rejects missing resource files and non-file paths', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crisis-cfg-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'subdir'));
  writeFileSync(join(dir, 'valid.txt'), 'ok', 'utf8');

  assert.throws(
    () =>
      validateRound1Config({
        teams: SAMPLE_TEAMS,
        resourcesBaseDir: dir,
        clues: [
          {
            index: 0,
            id: 'c1',
            title: 'T',
            prompt: 'P',
            acceptedAnswers: ['ans'],
            resources: [{ id: 'r1', filename: 'missing.txt', mimeType: 'text/plain', filePath: 'missing.txt' }],
          },
        ],
      }),
    /does not exist/
  );

  assert.throws(
    () =>
      validateRound1Config({
        teams: SAMPLE_TEAMS,
        resourcesBaseDir: dir,
        clues: [
          {
            index: 0,
            id: 'c1',
            title: 'T',
            prompt: 'P',
            acceptedAnswers: ['ans'],
            resources: [{ id: 'r1', filename: 'subdir', mimeType: 'text/plain', filePath: 'subdir' }],
          },
        ],
      }),
    /not a regular file/
  );

  const valid = validateRound1Config({
    teams: SAMPLE_TEAMS,
    resourcesBaseDir: dir,
    clues: [
      {
        index: 0,
        id: 'c1',
        title: 'T',
        prompt: 'P',
        acceptedAnswers: ['ans'],
        resources: [{ id: 'r1', filename: 'valid.txt', mimeType: 'text/plain', filePath: 'valid.txt' }],
      },
    ],
  });
  assert.equal(valid.clues[0].resources[0].filePath, join(dir, 'valid.txt'));
});

test('RunStore seeds clues table, allows pre-start updates, and rejects conflicts after a run starts', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crisis-clues-seed-'));
  const dbPath = join(dir, 'runs.sqlite');
  const resDir = join(dir, 'resources');
  mkdirSync(resDir);
  const file1 = join(resDir, 'clue1.txt');
  const file2 = join(resDir, 'clue2.txt');
  writeFileSync(file1, 'one', 'utf8');
  writeFileSync(file2, 'two', 'utf8');

  let store = new RunStore(dbPath, () => 10_000);
  t.after(() => {
    try {
      store.close();
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  const initialClues = [
    {
      index: 0,
      id: 'c1',
      title: 'Initial Clue',
      prompt: 'First prompt',
      acceptedAnswers: ['alpha'],
      resources: [{ id: 'r1', filename: 'clue1.txt', mimeType: 'text/plain', filePath: file1 }],
    },
  ];
  store.seedCompetition([{ id: 'T01', name: 'Team One', totalClues: 1 }], initialClues, dir);

  // Pre-start updates are permitted before any team starts.
  const updatedClues = [
    {
      index: 0,
      id: 'c1',
      title: 'Updated Clue',
      prompt: 'Updated prompt',
      acceptedAnswers: ['alpha', 'beta'],
      resources: [{ id: 'r1', filename: 'clue1.txt', mimeType: 'text/plain', filePath: file1 }],
    },
    {
      index: 1,
      id: 'c2',
      title: 'Second Clue',
      prompt: 'Second prompt',
      acceptedAnswers: ['gamma'],
      resources: [{ id: 'r2', filename: 'clue2.txt', mimeType: 'text/plain', filePath: file2 }],
    },
  ];
  store.seedCompetition(
    [
      { id: 'T01', name: 'Team One Renamed', totalClues: 2 },
      { id: 'T02', name: 'Team Two', totalClues: 2 },
    ],
    updatedClues,
    dir
  );

  const stored = store.readClues();
  assert.equal(stored.length, 2);
  assert.deepEqual(stored[0], {
    id: 'c1',
    order: 0,
    title: 'Updated Clue',
    questionText: 'Updated prompt',
    acceptedAnswers: ['alpha', 'beta'],
    resourceFilePath: 'resources/clue1.txt',
    archiveFilePath: null,
    resources: [{ id: 'r1', filename: 'clue1.txt', mimeType: 'text/plain', filePath: 'resources/clue1.txt' }],
  });
  assert.deepEqual(store.getClueByOrder(1), {
    id: 'c2',
    order: 1,
    title: 'Second Clue',
    questionText: 'Second prompt',
    acceptedAnswers: ['gamma'],
    resourceFilePath: 'resources/clue2.txt',
    archiveFilePath: null,
    resources: [{ id: 'r2', filename: 'clue2.txt', mimeType: 'text/plain', filePath: 'resources/clue2.txt' }],
  });
  assert.equal(store.getClueById('c1')?.title, 'Updated Clue');
  assert.equal(store.getClueById('missing'), null);
  assert.equal(store.get('T01').totalClues, 2);

  // Start a run; identical re-seeding succeeds across reopen.
  store.start('T01');
  store.close();
  store = new RunStore(dbPath, () => 20_000);
  store.seedCompetition(
    [
      { id: 'T01', name: 'Team One Renamed', totalClues: 2 },
      { id: 'T02', name: 'Team Two', totalClues: 2 },
    ],
    updatedClues,
    dir
  );

  // Conflicting clue edits, count changes, or missing started teams are rejected.
  assert.throws(
    () =>
      store.seedCompetition(
        [
          { id: 'T01', name: 'Team One Renamed', totalClues: 2 },
          { id: 'T02', name: 'Team Two', totalClues: 2 },
        ],
        [
          { ...updatedClues[0], acceptedAnswers: ['tampered'] },
          updatedClues[1],
        ],
        dir
      ),
    ConfigConflict
  );
  assert.throws(
    () =>
      store.seedCompetition(
        [{ id: 'T01', name: 'Team One Renamed', totalClues: 1 }],
        [updatedClues[0]],
        dir
      ),
    ConfigConflict
  );
  assert.throws(
    () =>
      store.seedCompetition(
        [{ id: 'T02', name: 'Team Two', totalClues: 2 }],
        updatedClues,
        dir
      ),
    ConfigConflict
  );
});

test('equalOrganizerKey validates keys in fixed-length constant time', () => {
  assert.equal(equalOrganizerKey('secret-key-123', 'secret-key-123'), true);
  assert.equal(equalOrganizerKey('secret-key-124', 'secret-key-123'), false);
  assert.equal(equalOrganizerKey('short', 'secret-key-123'), false);
  assert.equal(equalOrganizerKey('', 'secret-key-123'), false);
  assert.equal(equalOrganizerKey(null, 'secret-key-123'), false);
});

test('validateRound1Config validates archiveFilePath existence, path containment, and SQLite seeding', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crisis-archive-cfg-'));
  const dbPath = join(dir, 'runs.sqlite');
  mkdirSync(join(dir, 'archives'));
  const zip1 = join(dir, 'archives', 'clue-1.zip');
  const zip2 = join(dir, 'archives', 'clue-2.zip');
  const archiveBytes1 = buildZipArchive([{ filename: 'evidence.txt', data: Buffer.from('clue1', 'utf8') }]);
  const archiveBytes2 = buildZipArchive([{ filename: 'evidence2.txt', data: Buffer.from('clue2', 'utf8') }]);
  writeFileSync(zip1, archiveBytes1);
  writeFileSync(zip2, archiveBytes2);

  const store = new RunStore(dbPath, () => 1_000);
  t.after(() => {
    try {
      store.close();
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  // Missing archive file fails.
  assert.throws(
    () =>
      validateRound1Config({
        teams: SAMPLE_TEAMS,
        resourcesBaseDir: dir,
        clues: [
          {
            index: 0,
            id: 'a1',
            title: 'Archive Clue',
            prompt: 'Inspect pack',
            acceptedAnswers: ['alpha'],
            archiveFilePath: 'archives/missing.zip',
            resources: [],
          },
        ],
      }),
    /does not exist/
  );

  // Path traversal fails.
  assert.throws(
    () =>
      validateRound1Config({
        teams: SAMPLE_TEAMS,
        resourcesBaseDir: dir,
        clues: [
          {
            index: 0,
            id: 'a1',
            title: 'Archive Clue',
            prompt: 'Inspect pack',
            acceptedAnswers: ['alpha'],
            archiveFilePath: '../escape.zip',
            resources: [],
          },
        ],
      }),
    /escapes configured resources directory/
  );

  // Directory instead of file fails.
  assert.throws(
    () =>
      validateRound1Config({
        teams: SAMPLE_TEAMS,
        resourcesBaseDir: dir,
        clues: [
          {
            index: 0,
            id: 'a1',
            title: 'Archive Clue',
            prompt: 'Inspect pack',
            acceptedAnswers: ['alpha'],
            archiveFilePath: 'archives',
            resources: [],
          },
        ],
      }),
    /not a regular file/
  );

  // Valid archiveFilePath succeeds and seeds SQLite clues table.
  const valid = validateRound1Config({
    teams: [{ id: 'T01', name: 'Alpha', code: 'ALP-1' }],
    resourcesBaseDir: dir,
    clues: [
      {
        index: 0,
        id: 'a1',
        title: 'Archive Clue 1',
        prompt: 'Inspect pack 1',
        acceptedAnswers: ['alpha'],
        archiveFilePath: 'archives/clue-1.zip',
        resources: [],
      },
    ],
  });
  store.seedCompetition(
    [{ id: 'T01', name: 'Alpha', totalClues: 1 }],
    valid.clues,
    valid.resourcesBaseDir
  );
  assert.deepEqual(store.getClueById('a1'), {
    id: 'a1',
    order: 0,
    title: 'Archive Clue 1',
    questionText: 'Inspect pack 1',
    acceptedAnswers: ['alpha'],
    resourceFilePath: 'archives/clue-1.zip',
    archiveFilePath: 'archives/clue-1.zip',
    resources: [],
  });

  // Changing archiveFilePath after a run starts throws ConfigConflict.
  store.start('T01');
  assert.throws(
    () =>
      store.seedCompetition(
        [{ id: 'T01', name: 'Alpha', totalClues: 1 }],
        [{ ...valid.clues[0], archiveFilePath: zip2 }],
        dir
      ),
    ConfigConflict
  );
});
