const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } = require('node:fs');
const net = require('node:net');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { io } = require('socket.io-client');
const { setTimeout: sleep } = require('node:timers/promises');

const ORGANIZER_KEY = 'smoke-test-key';
const AUTH_HEADERS = {
  Authorization: `Bearer ${ORGANIZER_KEY}`,
  'Content-Type': 'application/json',
};

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function nextSnapshot(socket, predicate, timeoutMs = 15_000, label = 'leaderboard snapshot') {
  return new Promise((resolve, reject) => {
    function cleanup() {
      clearTimeout(timer);
      socket.off('leaderboard:update', listen);
    }
    function listen(snapshot) {
      if (predicate(snapshot)) {
        cleanup();
        resolve(snapshot);
      }
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`));
    }, timeoutMs);
    socket.on('leaderboard:update', listen);
  });
}

async function startServer(dbPath, options = {}) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const args = options.demo === false ? ['dist/server/backend/main.js'] : ['dist/server/backend/main.js', '--demo'];
  const child = spawn(process.execPath, args, {
    env: {
      ...process.env,
      PORT: String(port),
      RUN_DB: dbPath,
      ORGANIZER_KEY,
      ...(options.env || {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (d) => { logs += d; });
  child.stderr.on('data', (d) => { logs += d; });

  const deadline = Date.now() + 25_000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/leaderboard`, {
        headers: AUTH_HEADERS,
        signal: AbortSignal.timeout(1000),
      });
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {}
    if (child.exitCode !== null) break;
    await sleep(100);
  }
  assert.ok(ready, `API failed to start: ${logs}`);
  return { child, url };
}

async function stopServer(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await Promise.race([
    exited,
    sleep(5000).then(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }),
  ]);
}

function fetchWithTimeout(url, init = {}, timeoutMs = 10_000) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

async function assertUnauthorizedSocketRejected(url, authOption) {
  const socket = io(`${url}/leaderboard`, {
    auth: authOption,
    autoConnect: false,
    reconnection: false,
  });
  const received = [];
  socket.on('leaderboard:update', (s) => received.push(s));
  const disconnected = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Unauthorized socket was not disconnected')), 5000);
    socket.once('disconnect', (reason) => {
      clearTimeout(timer);
      resolve(reason);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      resolve(err.message);
    });
  });
  socket.connect();
  await disconnected;
  await sleep(150);
  assert.equal(socket.connected, false);
  assert.equal(received.length, 0);
  socket.disconnect();
}

test('HTTP and WebSocket reliability: auth, concurrency, immutability, consistency, reconnect and restart persistence', { timeout: 90_000 }, async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), 'crisis-iic82-int-'));
  const dbPath = join(tempDir, 'runs.sqlite');
  let server = await startServer(dbPath);
  t.after(async () => {
    await stopServer(server.child);
    rmSync(tempDir, { recursive: true, force: true });
  });

  // Health check succeeds unauthenticated.
  const healthRes = await fetchWithTimeout(`${server.url}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.equal((await healthRes.json()).status, 'ok');

  // 6. Unauthorized REST access (missing and invalid bearer tokens).
  for (const headers of [{}, { Authorization: 'Bearer wrong-key', 'Content-Type': 'application/json' }]) {
    assert.equal((await fetch(`${server.url}/api/leaderboard`, { headers })).status, 403);
    assert.equal((await fetch(`${server.url}/api/leaderboard/export`, { headers })).status, 403);
    assert.equal((await fetch(`${server.url}/api/demo/runs`, { headers })).status, 403);
    assert.equal(
      (await fetch(`${server.url}/api/demo/event`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ teamId: 'T01', action: 'start' }),
      })).status,
      403
    );
  }

  // 6. Unauthorized WebSocket access (missing and wrong handshake tokens).
  await assertUnauthorizedSocketRejected(server.url, undefined);
  await assertUnauthorizedSocketRejected(server.url, { token: 'wrong-key' });

  const socket = io(`${server.url}/leaderboard`, {
    auth: { token: ORGANIZER_KEY },
    autoConnect: false,
    reconnection: false,
  });
  t.after(() => socket.disconnect());
  const initial = nextSnapshot(socket, (s) => s.notStarted.length === 15);
  socket.connect();
  await initial;

  async function postEvent(body) {
    return fetch(`${server.url}/api/demo/event`, {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify(body),
    });
  }

  async function mustEvent(body) {
    const res = await postEvent(body);
    if (!res.ok) {
      assert.fail(`Event failed (${res.status}): ${await res.text()}`);
    }
    return res.json();
  }

  // 3. Repeated start requests preserve startedAt.
  const startedSnapshot = nextSnapshot(socket, (s) => s.inProgress.some((r) => r.teamId === 'T01'));
  const [_, firstStart] = await Promise.all([startedSnapshot, mustEvent({ teamId: 'T01', action: 'start' })]);
  await sleep(30);
  const secondStart = await mustEvent({ teamId: 'T01', action: 'start' });
  assert.equal(secondStart.startedAt, firstStart.startedAt);

  // 2. Concurrent duplicate submissions for the same clue: only one advances.
  const firstAdvanceSnapshot = nextSnapshot(socket, (s) =>
    s.inProgress.some((r) => r.teamId === 'T01' && r.solvedClues === 1)
  );
  const concurrentResponses = await Promise.all([
    Promise.all(
      Array.from({ length: 5 }, () => postEvent({ teamId: 'T01', action: 'advance', expectedSolved: 0 }))
    ),
    firstAdvanceSnapshot,
  ]);
  const statuses = concurrentResponses[0].map((r) => r.status);
  assert.equal(statuses.filter((s) => s >= 200 && s < 300).length, 1);
  assert.equal(statuses.filter((s) => s === 409).length, 4);

  // Finish T01 (slower run).
  for (let i = 1; i < 4; i++) {
    const changed = nextSnapshot(socket, (s) =>
      s.inProgress.some((r) => r.teamId === 'T01' && r.solvedClues === i + 1)
    );
    await Promise.all([changed, mustEvent({ teamId: 'T01', action: 'advance', expectedSolved: i })]);
  }
  const t01FinishedSnapshot = nextSnapshot(socket, (s) =>
    s.completed.some((r) => r.teamId === 'T01' && r.rank === 1)
  );
  const [, t01Completed] = await Promise.all([
    t01FinishedSnapshot,
    mustEvent({ teamId: 'T01', action: 'advance', expectedSolved: 4 }),
  ]);

  // 4. Completed run remains immutable over HTTP.
  assert.equal((await postEvent({ teamId: 'T01', action: 'advance', expectedSolved: 4 })).status, 409);
  assert.equal((await postEvent({ teamId: 'T01', action: 'advance', expectedSolved: 5 })).status, 409);
  const t01RepeatStart = await mustEvent({ teamId: 'T01', action: 'start' });
  assert.deepEqual(t01RepeatStart, t01Completed);

  // Start T02 later and finish it faster so T02 takes rank 1 ahead of T01; start T03 and advance once.
  await mustEvent({ teamId: 'T02', action: 'start' });
  for (let i = 0; i < 5; i++) {
    await mustEvent({ teamId: 'T02', action: 'advance', expectedSolved: i });
  }
  await mustEvent({ teamId: 'T03', action: 'start' });
  const latestWsPromise = nextSnapshot(socket, (s) =>
    s.completed.length === 2 &&
    s.completed[0].teamId === 'T02' &&
    s.inProgress.some((r) => r.teamId === 'T03' && r.solvedClues === 1)
  );
  await mustEvent({ teamId: 'T03', action: 'advance', expectedSolved: 0 });
  const wsSnapshot = await latestWsPromise;

  // 8. REST and WebSocket ranking consistency.
  const restSnapshot = await (await fetch(`${server.url}/api/leaderboard`, { headers: AUTH_HEADERS })).json();
  assert.deepEqual(wsSnapshot.completed, restSnapshot.completed);
  assert.deepEqual(wsSnapshot.notStarted, restSnapshot.notStarted);
  assert.equal(wsSnapshot.inProgress.length, restSnapshot.inProgress.length);
  for (let i = 0; i < wsSnapshot.inProgress.length; i++) {
    const wsRow = wsSnapshot.inProgress[i];
    const restRow = restSnapshot.inProgress[i];
    assert.equal(restRow.teamId, wsRow.teamId);
    assert.equal(restRow.teamName, wsRow.teamName);
    assert.equal(restRow.solvedClues, wsRow.solvedClues);
    assert.equal(restRow.totalClues, wsRow.totalClues);
    assert.equal(restRow.status, wsRow.status);
    assert.equal(restRow.rank, null);
    assert.ok(restRow.elapsedMs >= wsRow.elapsedMs);
  }
  assert.deepEqual(
    restSnapshot.completed.map((r) => [r.teamId, r.rank]),
    [['T02', 1], ['T01', 2]]
  );

  // 7. Reconnection recovers latest standings committed while disconnected.
  socket.disconnect();
  await mustEvent({ teamId: 'T03', action: 'advance', expectedSolved: 1 });
  const rejoined = nextSnapshot(socket, (s) =>
    s.completed.length === 2 && s.inProgress.some((r) => r.teamId === 'T03' && r.solvedClues === 2)
  );
  socket.connect();
  const reconnectedSnapshot = await rejoined;
  assert.deepEqual(reconnectedSnapshot.completed, restSnapshot.completed);

  // 5. Persistence after closing and reopening SQLite across a full API restart.
  socket.disconnect();
  await stopServer(server.child);
  server = await startServer(dbPath);

  const restartedRest = await (await fetch(`${server.url}/api/leaderboard`, { headers: AUTH_HEADERS })).json();
  assert.deepEqual(restartedRest.completed, restSnapshot.completed);
  assert.equal(restartedRest.inProgress.length, 1);
  assert.equal(restartedRest.inProgress[0].teamId, 'T03');
  assert.equal(restartedRest.inProgress[0].solvedClues, 2);
  assert.equal(restartedRest.notStarted.length, 12);

  const restartedSocket = io(`${server.url}/leaderboard`, {
    auth: { token: ORGANIZER_KEY },
    autoConnect: false,
    reconnection: false,
  });
  t.after(() => restartedSocket.disconnect());
  const restartedWsPromise = nextSnapshot(restartedSocket, (s) =>
    s.completed.length === 2 && s.inProgress.some((r) => r.teamId === 'T03' && r.solvedClues === 2)
  );
  restartedSocket.connect();
  const restartedWs = await restartedWsPromise;
  assert.deepEqual(restartedWs.completed, restartedRest.completed);
  assert.deepEqual(restartedWs.notStarted, restartedRest.notStarted);

  // Authenticated CSV export reflects persisted standings and serves CSV headers.
  const exportRes = await fetch(`${server.url}/api/leaderboard/export`, { headers: AUTH_HEADERS });
  assert.equal(exportRes.status, 200);
  assert.match(exportRes.headers.get('content-type') || '', /^text\/csv/i);
  assert.match(exportRes.headers.get('content-disposition') || '', /crisis-room-standings\.csv/);
  const csvLines = (await exportRes.text()).trimEnd().split('\r\n');
  assert.equal(csvLines.length, 16);
  assert.equal(
    csvLines[0],
    'Rank,Team ID,Team Name,Status,Clues Solved,Total Clues,Elapsed Time,Elapsed Ms,Started At,Completed At'
  );
  assert.match(csvLines[1], /^1,T02,Nexus,completed,5,5,/);
  assert.match(csvLines[2], /^2,T01,Phoenix,completed,5,5,/);
  assert.match(csvLines[3], /^,T03,Apex,in_progress,2,5,/);

  // /admin and /leaderboard HTML routes resolve cleanly from built static assets.
  assert.equal((await fetch(`${server.url}/admin`)).status, 200);
  assert.equal((await fetch(`${server.url}/leaderboard`)).status, 200);
});

test('Round 1 clue engine: login, gating, normalization, retries, mixed-media downloads, WS broadcast and production mode', { timeout: 90_000 }, async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), 'crisis-iic82-r1-'));
  const dbPath = join(tempDir, 'runs.sqlite');
  let server = await startServer(dbPath, {
    env: { SESSION_SECRET: 'integration-session-secret-0123456789' },
  });
  t.after(async () => {
    await stopServer(server.child);
    rmSync(tempDir, { recursive: true, force: true });
  });

  // 1. Organizer controls round open/close; unauthorized access rejected.
  assert.equal((await fetch(`${server.url}/api/round1/admin/round`)).status, 403);
  assert.equal(
    (await fetch(`${server.url}/api/round1/admin/round`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ open: true }),
    })).status,
    403
  );
  const initialRound = await (await fetch(`${server.url}/api/round1/admin/round`, { headers: AUTH_HEADERS })).json();
  assert.equal(initialRound.open, false);

  // 2. Team login with preconfigured code; wrong code rejected; token required on participant routes.
  assert.equal(
    (await fetch(`${server.url}/api/round1/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamCode: 'WRONG-CODE' }),
    })).status,
    401
  );
  assert.equal((await fetch(`${server.url}/api/round1/clue`)).status, 401);

  // Demo mode exposes 15 staging teams without codes and allows passwordless participant/admin entry.
  const demoModeRes = await fetch(`${server.url}/api/round1/mode`);
  assert.equal(demoModeRes.status, 200);
  const demoModeBody = await demoModeRes.json();
  assert.equal(demoModeBody.demo, true);
  assert.equal(demoModeBody.teams.length, 15);
  assert.equal(demoModeBody.teams[0].code, undefined);

  const demoSessionRes = await fetch(`${server.url}/api/demo/session`, { method: 'POST' });
  assert.equal(demoSessionRes.status, 200);
  assert.equal((await demoSessionRes.json()).token, ORGANIZER_KEY);

  const demoTeamSelectLogin = await fetch(`${server.url}/api/round1/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ teamId: 'T09' }),
  });
  assert.equal(demoTeamSelectLogin.status, 200);
  const demoTeamSelectBody = await demoTeamSelectLogin.json();
  assert.equal(demoTeamSelectBody.team.teamId, 'T09');
  assert.equal(demoTeamSelectBody.team.teamName, 'Harbor');

  const loginRes = await fetch(`${server.url}/api/round1/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ teamCode: 'PHX-901' }),
  });
  assert.equal(loginRes.status, 200);
  assert.match(loginRes.headers.get('set-cookie') || '', /cr_participant_session=/);
  const loginBody = await loginRes.json();
  assert.equal(loginBody.team.teamId, 'T01');
  assert.equal(loginBody.roundOpen, false);
  const team1Headers = {
    Authorization: `Bearer ${loginBody.token}`,
    'Content-Type': 'application/json',
  };

  // 3. While round is closed, clue serving, answer submission, and resource downloads are blocked and timer stays null.
  assert.equal((await fetch(`${server.url}/api/round1/clue`, { headers: team1Headers })).status, 403);
  assert.equal(
    (await fetch(`${server.url}/api/round1/clues/clue-1/resources/ledger-excerpt`, { headers: team1Headers })).status,
    403
  );
  assert.equal(
    (await fetch(`${server.url}/api/round1/clues/clue-1/resources.zip`, { headers: team1Headers })).status,
    403
  );
  assert.equal((await fetch(`${server.url}/api/round1/clues/clue-1/resources.zip`)).status, 401);
  const statusClosed = await (await fetch(`${server.url}/api/round1/status`, { headers: team1Headers })).json();
  assert.equal(statusClosed.startedAt, null);

  // Open round and connect organizer leaderboard WebSocket.
  const openRes = await fetch(`${server.url}/api/round1/admin/round`, {
    method: 'POST',
    headers: AUTH_HEADERS,
    body: JSON.stringify({ open: true }),
  });
  assert.equal(openRes.status, 200);
  assert.equal((await openRes.json()).open, true);

  const ws = io(`${server.url}/leaderboard`, {
    auth: { token: ORGANIZER_KEY },
    autoConnect: false,
    reconnection: false,
  });
  t.after(() => ws.disconnect());
  const wsInit = nextSnapshot(ws, (s) => s.notStarted.length === 15);
  ws.connect();
  await wsInit;

  // 4. Future clue resource is blocked; serving first clue starts clock and hides answers/future clues.
  assert.equal(
    (await fetch(`${server.url}/api/round1/clues/clue-2/resources/sensor-dump`, { headers: team1Headers })).status,
    403
  );
  const wsStarted = nextSnapshot(ws, (s) => s.inProgress.some((r) => r.teamId === 'T01'));
  const clue1Res = await fetch(`${server.url}/api/round1/clue`, { headers: team1Headers });
  assert.equal(clue1Res.status, 200);
  const clue1Payload = await clue1Res.json();
  await wsStarted;

  assert.equal(clue1Payload.status, 'in_progress');
  assert.equal(clue1Payload.clue.id, 'clue-1');
  assert.equal(clue1Payload.clue.resourcesZipUrl, '/api/round1/clues/clue-1/resources.zip');
  assert.equal(clue1Payload.clue.acceptedAnswers, undefined);
  assert.ok(clue1Payload.startedAt);

  // Future clue ZIP is blocked; active clue ZIP returns PKZIP containing clue 1 resources.
  assert.equal(
    (await fetch(`${server.url}/api/round1/clues/clue-2/resources.zip`, { headers: team1Headers })).status,
    403
  );
  const zip1Res = await fetch(`${server.url}${clue1Payload.clue.resourcesZipUrl}`, { headers: team1Headers });
  assert.equal(zip1Res.status, 200);
  assert.match(zip1Res.headers.get('content-type') || '', /^application\/zip/);
  assert.match(zip1Res.headers.get('content-disposition') || '', /clue-1-resources\.zip/);
  const zip1Buf = Buffer.from(await zip1Res.arrayBuffer());
  assert.equal(zip1Buf.readUInt32LE(0), 0x04034b50);
  assert.equal(zip1Buf.includes(Buffer.from('ledger-excerpt.txt', 'utf8')), true);

  // Reloading clue 1 preserves startedAt.
  const clue1Reload = await (await fetch(`${server.url}/api/round1/clue`, { headers: team1Headers })).json();
  assert.equal(clue1Reload.startedAt, clue1Payload.startedAt);

  // Missing clueId or expectedSolved is rejected with 400 Bad Request.
  assert.equal(
    (await fetch(`${server.url}/api/round1/answer`, {
      method: 'POST',
      headers: team1Headers,
      body: JSON.stringify({ answer: 'meridian-7' }),
    })).status,
    400
  );
  assert.equal(
    (await fetch(`${server.url}/api/round1/answer`, {
      method: 'POST',
      headers: team1Headers,
      body: JSON.stringify({ clueId: 'clue-1', answer: 'meridian-7' }),
    })).status,
    400
  );
  assert.equal(
    (await fetch(`${server.url}/api/round1/answer`, {
      method: 'POST',
      headers: team1Headers,
      body: JSON.stringify({ expectedSolved: 0, answer: 'meridian-7' }),
    })).status,
    400
  );

  // 5. Wrong answer allows retry without penalty or progress mutation.
  const wrongRes = await fetch(`${server.url}/api/round1/answer`, {
    method: 'POST',
    headers: team1Headers,
    body: JSON.stringify({ clueId: 'clue-1', expectedSolved: 0, answer: 'not-right' }),
  });
  assert.equal(wrongRes.status, 200);
  assert.deepEqual(await wrongRes.json(), {
    correct: false,
    solvedClues: 0,
    totalClues: 5,
    completed: false,
    message: 'Incorrect answer. Try again.',
  });

  // 6. Normalized correct answer advances atomically and broadcasts update; stale/duplicate rejected.
  const wsClue1Solved = nextSnapshot(ws, (s) =>
    s.inProgress.some((r) => r.teamId === 'T01' && r.solvedClues === 1)
  );
  const solve1Res = await fetch(`${server.url}/api/round1/answer`, {
    method: 'POST',
    headers: team1Headers,
    body: JSON.stringify({ clueId: 'clue-1', expectedSolved: 0, answer: '  MeRiDiAn   7  ' }),
  });
  assert.equal(solve1Res.status, 200);
  assert.equal((await solve1Res.json()).solvedClues, 1);
  await wsClue1Solved;

  assert.equal(
    (await fetch(`${server.url}/api/round1/answer`, {
      method: 'POST',
      headers: team1Headers,
      body: JSON.stringify({ clueId: 'clue-1', expectedSolved: 0, answer: 'meridian-7' }),
    })).status,
    409
  );
  // Past clue ZIP is no longer accessible once team advances past clue 1.
  assert.equal(
    (await fetch(`${server.url}/api/round1/clues/clue-1/resources.zip`, { headers: team1Headers })).status,
    403
  );

  // Concurrent duplicate submission for clue 2: only one succeeds.
  const wsClue2Solved = nextSnapshot(ws, (s) =>
    s.inProgress.some((r) => r.teamId === 'T01' && r.solvedClues === 2)
  );
  const [concurrentAnswers] = await Promise.all([
    Promise.all(
      Array.from({ length: 3 }, () =>
        fetch(`${server.url}/api/round1/answer`, {
          method: 'POST',
          headers: team1Headers,
          body: JSON.stringify({ clueId: 'clue-2', expectedSolved: 1, answer: ' 404-DELTA ' }),
        })
      )
    ),
    wsClue2Solved,
  ]);
  const concurrentStatuses = concurrentAnswers.map((r) => r.status);
  assert.equal(concurrentStatuses.filter((s) => s === 200).length, 1);
  assert.equal(concurrentStatuses.filter((s) => s === 409).length, 2);

  // 7. Mixed-media protected downloads (SVG on clue 3, audio/wav on clue 5 after unlocking).
  const svgRes = await fetch(`${server.url}/api/round1/clues/clue-3/resources/sector-map`, {
    headers: { Cookie: `cr_participant_session=${encodeURIComponent(loginBody.token)}` },
  });
  assert.equal(svgRes.status, 200);
  assert.match(svgRes.headers.get('content-type') || '', /^image\/svg\+xml/);
  assert.match(await svgRes.text(), /NORTH WING/);

  // Solve clues 3, 4, and 5 to complete the run.
  for (const step of [
    { clueId: 'clue-3', expectedSolved: 2, answer: 'North Wing' },
    { clueId: 'clue-4', expectedSolved: 3, answer: 'COBALT' },
  ]) {
    const r = await fetch(`${server.url}/api/round1/answer`, {
      method: 'POST',
      headers: team1Headers,
      body: JSON.stringify(step),
    });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).correct, true);
  }

  const wavRes = await fetch(`${server.url}/api/round1/clues/clue-5/resources/signal-wav`, {
    headers: team1Headers,
  });
  assert.equal(wavRes.status, 200);
  assert.match(wavRes.headers.get('content-type') || '', /^audio\/wav/);
  const wavBuf = Buffer.from(await wavRes.arrayBuffer());
  assert.equal(wavBuf.subarray(0, 4).toString('ascii'), 'RIFF');

  const wsFinished = nextSnapshot(ws, (s) => s.completed.some((r) => r.teamId === 'T01' && r.rank === 1));
  const finalRes = await fetch(`${server.url}/api/round1/answer`, {
    method: 'POST',
    headers: team1Headers,
    body: JSON.stringify({ clueId: 'clue-5', expectedSolved: 4, answer: 'ivory protocol' }),
  });
  assert.equal(finalRes.status, 200);
  const finalPayload = await finalRes.json();
  assert.equal(finalPayload.completed, true);
  assert.ok(finalPayload.completedAt);
  await wsFinished;

  const afterFinishClue = await (await fetch(`${server.url}/api/round1/clue`, { headers: team1Headers })).json();
  assert.equal(afterFinishClue.status, 'completed');
  assert.equal(afterFinishClue.clue, null);

  // Closing the round blocks another team from accessing clues.
  const t02Login = await (
    await fetch(`${server.url}/api/round1/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamCode: 'NXS-902' }),
    })
  ).json();
  await fetch(`${server.url}/api/round1/admin/round`, {
    method: 'POST',
    headers: AUTH_HEADERS,
    body: JSON.stringify({ open: false }),
  });
  assert.equal(
    (await fetch(`${server.url}/api/round1/clue`, {
      headers: { Authorization: `Bearer ${t02Login.token}` },
    })).status,
    403
  );

  // 8. Production mode disables demo endpoints and uses explicit config + filePath resources.
  ws.disconnect();
  await stopServer(server.child);

  const prodDbPath = join(tempDir, 'prod.sqlite');
  const prodAssetPath = join(tempDir, 'briefing.txt');
  writeFileSync(prodAssetPath, 'PROD ASSET BRIEFING', 'utf8');
  const prodVideoBytes = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  writeFileSync(join(tempDir, 'briefing-clip.mp4'), prodVideoBytes);
  const prodConfigPath = join(tempDir, 'round1.prod.json');
  writeFileSync(
    prodConfigPath,
    JSON.stringify({
      teams: [{ id: 'P01', name: 'ProdAlpha', code: 'PROD-ALPHA-777' }],
      clues: [
        {
          index: 0,
          id: 'prod-c1',
          title: 'Production Clue',
          prompt: 'Enter the secret word.',
          acceptedAnswers: ['obsidian'],
          resources: [
            { id: 'brief', filename: 'briefing.txt', mimeType: 'text/plain; charset=utf-8', filePath: 'briefing.txt' },
            { id: 'clip', filename: 'briefing-clip.mp4', mimeType: 'video/mp4', filePath: 'briefing-clip.mp4' },
          ],
        },
      ],
    }),
    'utf8'
  );

  server = await startServer(prodDbPath, {
    demo: false,
    env: {
      NODE_ENV: 'production',
      SESSION_SECRET: 'production-session-secret-0123456789',
      ROUND1_CONFIG_PATH: prodConfigPath,
    },
  });

  // Health check works unauthenticated in production too.
  const prodHealth = await fetchWithTimeout(`${server.url}/api/health`);
  assert.equal(prodHealth.status, 200);
  assert.equal((await prodHealth.json()).status, 'ok');

  // Demo API endpoints and passwordless access are disabled in production.
  assert.equal((await fetch(`${server.url}/api/demo/runs`, { headers: AUTH_HEADERS })).status, 404);
  assert.equal(
    (await fetch(`${server.url}/api/demo/event`, {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({ teamId: 'P01', action: 'start' }),
    })).status,
    404
  );
  assert.equal((await fetch(`${server.url}/api/demo/session`, { method: 'POST' })).status, 404);
  const prodModeRes = await fetch(`${server.url}/api/round1/mode`);
  assert.equal(prodModeRes.status, 200);
  assert.deepEqual(await prodModeRes.json(), { demo: false, teams: [] });
  assert.equal(
    (await fetch(`${server.url}/api/round1/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamId: 'P01' }),
    })).status,
    401
  );
  // Sample team codes are not active in production.
  assert.equal(
    (await fetch(`${server.url}/api/round1/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamCode: 'PHX-901' }),
    })).status,
    401
  );

  await fetch(`${server.url}/api/round1/admin/round`, {
    method: 'POST',
    headers: AUTH_HEADERS,
    body: JSON.stringify({ open: true }),
  });
  const prodLoginRes = await fetch(`${server.url}/api/round1/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ teamCode: 'PROD-ALPHA-777' }),
  });
  assert.equal(prodLoginRes.status, 200);
  const setCookie = prodLoginRes.headers.get('set-cookie') || '';
  assert.match(setCookie, /\bHttpOnly\b/i);
  assert.match(setCookie, /\bSameSite=Lax\b/i);
  assert.match(setCookie, /\bPath=\/api\/round1\b/i);
  assert.match(setCookie, /\bMax-Age=43200\b/i);
  assert.match(setCookie, /\bSecure\b/i);
  const cookiePair = setCookie.split(';')[0];
  assert.match(cookiePair, /^cr_participant_session=/);
  const cookieHeaders = { Cookie: cookiePair, 'Content-Type': 'application/json' };

  // Malformed session cookie returns 401 cleanly (not 500).
  assert.equal(
    (await fetch(`${server.url}/api/round1/status`, {
      headers: { Cookie: 'cr_participant_session=%ZZ%bad' },
    })).status,
    401
  );

  // Logout clears participant session cookie server-side.
  const logoutRes = await fetch(`${server.url}/api/round1/logout`, {
    method: 'POST',
    headers: cookieHeaders,
  });
  assert.equal(logoutRes.status, 200);
  const logoutCookie = logoutRes.headers.get('set-cookie') || '';
  assert.match(logoutCookie, /^cr_participant_session=;/);
  assert.match(logoutCookie, /\bMax-Age=0\b/i);
  assert.match(logoutCookie, /\bHttpOnly\b/i);
  assert.match(logoutCookie, /\bPath=\/api\/round1\b/i);
  assert.match(logoutCookie, /\bSecure\b/i);

  // Demo SPA route is not served in production.
  assert.equal((await fetch(`${server.url}/demo`)).status, 404);

  // Session restoration via HttpOnly cookie alone (no Authorization header).
  const restoredStatus = await (await fetch(`${server.url}/api/round1/status`, { headers: cookieHeaders })).json();
  assert.equal(restoredStatus.teamId, 'P01');
  assert.equal(restoredStatus.roundOpen, true);

  const prodClue = await (await fetch(`${server.url}/api/round1/clue`, { headers: cookieHeaders })).json();
  assert.equal(prodClue.clue.id, 'prod-c1');

  const prodFile = await fetch(`${server.url}/api/round1/clues/prod-c1/resources/brief`, { headers: cookieHeaders });
  assert.equal(prodFile.status, 200);
  assert.equal(await prodFile.text(), 'PROD ASSET BRIEFING');

  // Verify video/mp4 individual download + HTTP 206 byte range streaming + multi-file ZIP archive.
  const videoDownload = await fetch(`${server.url}/api/round1/clues/prod-c1/resources/clip?download=1`, {
    headers: cookieHeaders,
  });
  assert.equal(videoDownload.status, 200);
  assert.match(videoDownload.headers.get('content-type') || '', /^video\/mp4/);
  assert.match(videoDownload.headers.get('content-disposition') || '', /^attachment;.*briefing-clip\.mp4/);
  assert.equal(Buffer.from(await videoDownload.arrayBuffer()).equals(prodVideoBytes), true);

  const videoRange = await fetch(`${server.url}/api/round1/clues/prod-c1/resources/clip`, {
    headers: { ...cookieHeaders, Range: 'bytes=0-7' },
  });
  assert.equal(videoRange.status, 206);
  assert.equal(videoRange.headers.get('content-range'), `bytes 0-7/${prodVideoBytes.length}`);
  assert.equal(Buffer.from(await videoRange.arrayBuffer()).equals(prodVideoBytes.subarray(0, 8)), true);

  const prodZip = await fetch(`${server.url}${prodClue.clue.resourcesZipUrl}`, { headers: cookieHeaders });
  assert.equal(prodZip.status, 200);
  const prodZipBuf = Buffer.from(await prodZip.arrayBuffer());
  assert.equal(prodZipBuf.includes(Buffer.from('briefing.txt', 'utf8')), true);
  assert.equal(prodZipBuf.includes(Buffer.from('briefing-clip.mp4', 'utf8')), true);
  assert.equal(prodZipBuf.includes(prodVideoBytes), true);

  const prodSolve = await (
    await fetch(`${server.url}/api/round1/answer`, {
      method: 'POST',
      headers: cookieHeaders,
      body: JSON.stringify({ clueId: 'prod-c1', expectedSolved: 0, answer: 'OBSIDIAN' }),
    })
  ).json();
  assert.equal(prodSolve.completed, true);

  // Completed run cannot re-download ZIP.
  assert.equal(
    (await fetch(`${server.url}${prodClue.clue.resourcesZipUrl}`, { headers: cookieHeaders })).status,
    403
  );

  // Verify all production SPA routes resolve cleanly.
  for (const spaRoute of ['/', '/waiting', '/hunt', '/completed', '/leaderboard', '/admin']) {
    const res = await fetch(`${server.url}${spaRoute}`);
    assert.equal(res.status, 200, `Expected 200 for production SPA route ${spaRoute}`);
  }

  // Verify answers and team codes do not appear in built frontend bundle.
  const assetsDir = join(process.cwd(), 'dist', 'web', 'assets');
  const bundleText = readdirSync(assetsDir)
    .map((f) => readFileSync(join(assetsDir, f), 'utf8'))
    .join('\n');
  for (const secret of ['PHX-901', 'NXS-902', 'meridian-7', '404-delta', 'ivory-protocol']) {
    assert.equal(bundleText.includes(secret), false, `Frontend bundle must not include ${secret}`);
  }
});

test('15 concurrent participant teams complete 5 clues with live WS standings, DB consistency and rate limiting', { timeout: 60_000 }, async (t) => {
  const { RunStore } = require('../.test-build/backend/database/run-store.js');
  const { buildLeaderboard } = require('../.test-build/backend/leaderboard/rank.js');
  const { SAMPLE_CLUES } = require('../.test-build/backend/round1/sample-round1-config.js');

  const t0 = Date.now();
  const logStep = (msg) => console.log(`[15-team +${Date.now() - t0}ms] ${msg}`);

  const tempDir = mkdtempSync(join(tmpdir(), 'crisis-iic82-15teams-'));
  const dbPath = join(tempDir, 'runs.sqlite');
  const configPath = join(tempDir, 'round1.15.json');

  const teams = Array.from({ length: 15 }, (_, idx) => ({
    id: `C${String(idx + 1).padStart(2, '0')}`,
    name: `CampusTeam ${String(idx + 1).padStart(2, '0')}`,
    code: `CAMPUS-${String(idx + 1).padStart(2, '0')}`,
  }));
  writeFileSync(configPath, JSON.stringify({ teams, clues: SAMPLE_CLUES }), 'utf8');

  logStep('starting production server');
  const server = await startServer(dbPath, {
    demo: false,
    env: {
      NODE_ENV: 'production',
      SESSION_SECRET: 'concurrent-prod-session-secret-0123456789',
      ROUND1_CONFIG_PATH: configPath,
    },
  });
  logStep(`server ready at ${server.url}`);
  // Connect two organizer WebSocket clients simultaneously.
  const wsA = io(`${server.url}/leaderboard`, {
    auth: { token: ORGANIZER_KEY },
    autoConnect: false,
    reconnection: false,
  });
  const wsB = io(`${server.url}/leaderboard`, {
    auth: { token: ORGANIZER_KEY },
    autoConnect: false,
    reconnection: false,
  });

  t.after(async () => {
    logStep('cleaning up sockets, server and temp dir');
    wsA.disconnect();
    wsB.disconnect();
    await stopServer(server.child);
    rmSync(tempDir, { recursive: true, force: true });
    logStep('cleanup complete');
  });

  const wsAInit = nextSnapshot(wsA, (s) => s.notStarted.length === 15, 10_000, 'wsA initial snapshot');
  const wsBInit = nextSnapshot(wsB, (s) => s.notStarted.length === 15, 10_000, 'wsB initial snapshot');
  wsA.connect();
  wsB.connect();
  await Promise.all([wsAInit, wsBInit]);
  logStep('both organizer WS clients received initial 15-team snapshot');

  // Open the round as organizer.
  const openRes = await fetchWithTimeout(`${server.url}/api/round1/admin/round`, {
    method: 'POST',
    headers: AUTH_HEADERS,
    body: JSON.stringify({ open: true }),
  });
  assert.equal(openRes.status, 200);
  logStep('round opened');

  // All 15 teams sharing localhost/campus IP log in concurrently.
  const sessions = await Promise.all(
    teams.map(async (team) => {
      const res = await fetchWithTimeout(`${server.url}/api/round1/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teamCode: team.code }),
      });
      assert.equal(res.status, 200, `Expected login success for ${team.id}`);
      const body = await res.json();
      return {
        team,
        headers: { Authorization: `Bearer ${body.token}`, 'Content-Type': 'application/json' },
      };
    })
  );
  logStep('all 15 teams logged in concurrently');

  const answers = ['meridian-7', '404-delta', 'north wing', 'cobalt', 'ivory-protocol'];
  const wsAFinalPromise = nextSnapshot(wsA, (s) => s.completed.length === 15, 25_000, 'wsA final 15 completed');
  const wsBFinalPromise = nextSnapshot(wsB, (s) => s.completed.length === 15, 25_000, 'wsB final 15 completed');

  let duplicateRejections = 0;
  await Promise.all(
    sessions.map(async ({ headers }, idx) => {
      // Stagger starts slightly so teams have varying durations.
      await sleep((idx % 5) * 20);
      const clue0 = await fetchWithTimeout(`${server.url}/api/round1/clue`, { headers });
      assert.equal(clue0.status, 200);

      // Future clue resource blocked while on clue 0.
      const futureRes = await fetchWithTimeout(`${server.url}/api/round1/clues/clue-2/resources/sensor-dump`, { headers });
      assert.equal(futureRes.status, 403);

      // Wrong answer allowed without penalty.
      const wrong = await fetchWithTimeout(`${server.url}/api/round1/answer`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clueId: 'clue-1', expectedSolved: 0, answer: 'wrong' }),
      });
      assert.equal(wrong.status, 200);
      assert.equal((await wrong.json()).correct, false);

      for (let clueIdx = 0; clueIdx < 5; clueIdx++) {
        const clueId = SAMPLE_CLUES[clueIdx].id;
        if (clueIdx === 1) {
          // Concurrent duplicate submissions on clue 2: only 1 succeeds, 2 reject with 409.
          const dupResults = await Promise.all(
            Array.from({ length: 3 }, () =>
              fetchWithTimeout(`${server.url}/api/round1/answer`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ clueId, expectedSolved: clueIdx, answer: answers[clueIdx] }),
              })
            )
          );
          const statuses = dupResults.map((r) => r.status);
          assert.equal(statuses.filter((s) => s === 200).length, 1);
          const conflicts = statuses.filter((s) => s === 409).length;
          assert.equal(conflicts, 2);
          duplicateRejections += conflicts;
        } else {
          const res = await fetchWithTimeout(`${server.url}/api/round1/answer`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ clueId, expectedSolved: clueIdx, answer: answers[clueIdx] }),
          });
          assert.equal(res.status, 200);
          assert.equal((await res.json()).correct, true);
        }
        if (clueIdx < 4) {
          await sleep(10 + (idx % 3) * 10);
        }
      }

      // Duplicate submission after completion rejected with 409.
      const afterDone = await fetchWithTimeout(`${server.url}/api/round1/answer`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clueId: 'clue-5', expectedSolved: 4, answer: answers[4] }),
      });
      assert.equal(afterDone.status, 409);
      duplicateRejections += 1;
    })
  );
  logStep(`all 15 teams finished 5 clues (duplicateRejections=${duplicateRejections})`);

  assert.equal(duplicateRejections, 15 * 3);

  const [wsAFinal, wsBFinal] = await Promise.all([wsAFinalPromise, wsBFinalPromise]);
  logStep('both organizer WS clients received final 15-completed snapshot');
  const restFinal = await (await fetchWithTimeout(`${server.url}/api/leaderboard`, { headers: AUTH_HEADERS })).json();

  assert.equal(restFinal.completed.length, 15);
  assert.equal(restFinal.inProgress.length, 0);
  assert.equal(restFinal.notStarted.length, 0);
  assert.deepEqual(wsAFinal.completed, restFinal.completed);
  assert.deepEqual(wsBFinal.completed, restFinal.completed);

  // Verify non-decreasing durations and valid tie-aware ranks.
  for (let i = 0; i < restFinal.completed.length; i++) {
    const row = restFinal.completed[i];
    assert.equal(row.solvedClues, 5);
    assert.ok(row.elapsedMs !== null && row.elapsedMs >= 0);
    if (i > 0) {
      const prev = restFinal.completed[i - 1];
      assert.ok(row.elapsedMs >= prev.elapsedMs);
      assert.equal(row.rank, row.elapsedMs === prev.elapsedMs ? prev.rank : i + 1);
    } else {
      assert.equal(row.rank, 1);
    }
  }

  // Verify per-team answer rate limiting triggers 429 for spamming team without blocking other teams.
  let team0RateLimited = false;
  for (let i = 0; i < 12; i++) {
    const r = await fetchWithTimeout(`${server.url}/api/round1/answer`, {
      method: 'POST',
      headers: sessions[0].headers,
      body: JSON.stringify({ clueId: 'clue-5', expectedSolved: 4, answer: 'spam' }),
    });
    if (r.status === 429) {
      team0RateLimited = true;
      break;
    }
    assert.equal(r.status, 409);
  }
  assert.equal(team0RateLimited, true);
  // Another team on the same IP is unaffected by team 0's answer rate limit.
  const team1AfterSpam = await fetchWithTimeout(`${server.url}/api/round1/answer`, {
    method: 'POST',
    headers: sessions[1].headers,
    body: JSON.stringify({ clueId: 'clue-5', expectedSolved: 4, answer: 'still-409-not-429' }),
  });
  assert.equal(team1AfterSpam.status, 409);
  logStep('per-team answer rate limit verified');

  // Verify failed-login rate limiting triggers 429 after repeated bad attempts.
  let rateLimitedLogin = false;
  for (let i = 0; i < 30; i++) {
    const r = await fetchWithTimeout(`${server.url}/api/round1/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamCode: 'BAD-CODE' }),
    });
    if (r.status === 429) {
      rateLimitedLogin = true;
      break;
    }
    assert.equal(r.status, 401);
  }
  assert.equal(rateLimitedLogin, true);
  logStep('failed-login rate limit verified');

  // Verify database consistency directly against SQLite after stopping server.
  wsA.disconnect();
  wsB.disconnect();
  await stopServer(server.child);
  logStep('server stopped cleanly; verifying SQLite');

  const verifyStore = new RunStore(dbPath);
  try {
    const dbRuns = verifyStore.readRuns();
    assert.equal(dbRuns.length, 15);
    const dbSnapshot = buildLeaderboard(dbRuns);
    assert.deepEqual(dbSnapshot.completed, restFinal.completed);
    const dbClues = verifyStore.readClues();
    assert.equal(dbClues.length, 5);
    assert.equal(dbClues[0].id, 'clue-1');
    assert.equal(dbClues[0].order, 0);
  } finally {
    verifyStore.close();
  }
  logStep('SQLite verification complete');

  // Verify server refuses to start if config conflicts with an already-started DB.
  const conflictingConfigPath = join(tempDir, 'round1.conflict.json');
  writeFileSync(
    conflictingConfigPath,
    JSON.stringify({
      teams,
      clues: SAMPLE_CLUES.slice(0, 4),
    }),
    'utf8'
  );
  const conflictChild = spawn(process.execPath, ['dist/server/backend/main.js'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(await freePort()),
      RUN_DB: dbPath,
      ORGANIZER_KEY,
      SESSION_SECRET: 'concurrent-prod-session-secret-0123456789',
      ROUND1_CONFIG_PATH: conflictingConfigPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let conflictLogs = '';
  conflictChild.stderr.on('data', (d) => { conflictLogs += d; });
  const conflictExit = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      conflictChild.kill('SIGKILL');
      resolve(-1);
    }, 10_000);
    conflictChild.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  assert.notEqual(conflictExit, 0);
  assert.match(conflictLogs, /Conflicting/);
  logStep('conflicting config startup rejection verified');
});

test('Phase 2 archiveFilePath delivery: pre-built ZIP streaming, unauthorized/future rejection, missing archive 404, duplicates, retries and completion', { timeout: 60_000 }, async (t) => {
  const { buildZipArchive } = require('../.test-build/backend/round1/zip.js');
  const tempDir = mkdtempSync(join(tmpdir(), 'crisis-phase2-arch-'));
  const archivesDir = join(tempDir, 'archives');
  mkdirSync(archivesDir);

  const clue1ZipPath = join(archivesDir, 'clue1-pack.zip');
  const clue2ZipPath = join(archivesDir, 'clue2-pack.zip');
  const clue1ZipBytes = buildZipArchive([
    { filename: 'clue1-brief.txt', data: Buffer.from('CODENAME: AURORA', 'utf8') },
    { filename: 'clue1-data.json', data: Buffer.from('{"sector":"west"}', 'utf8') },
  ]);
  const clue2ZipBytes = buildZipArchive([
    { filename: 'clue2-brief.txt', data: Buffer.from('FINAL KEY: ZENITH', 'utf8') },
  ]);
  writeFileSync(clue1ZipPath, clue1ZipBytes);
  writeFileSync(clue2ZipPath, clue2ZipBytes);

  const configPath = join(tempDir, 'round1.archives.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      teams: [{ id: 'A01', name: 'Archivist', code: 'ARC-101' }],
      clues: [
        {
          index: 0,
          id: 'arch-1',
          title: 'Archive Stage 1',
          prompt: 'Download and inspect the stage 1 archive.',
          acceptedAnswers: ['aurora'],
          archiveFilePath: 'archives/clue1-pack.zip',
          resources: [],
        },
        {
          index: 1,
          id: 'arch-2',
          title: 'Archive Stage 2',
          prompt: 'Download and inspect the stage 2 archive.',
          acceptedAnswers: ['zenith'],
          archiveFilePath: 'archives/clue2-pack.zip',
          resources: [],
        },
      ],
    }),
    'utf8'
  );

  const dbPath = join(tempDir, 'runs.sqlite');
  const server = await startServer(dbPath, {
    demo: false,
    env: {
      NODE_ENV: 'production',
      SESSION_SECRET: 'phase2-archive-session-secret-0123456789',
      ROUND1_CONFIG_PATH: configPath,
    },
  });
  const ws = io(`${server.url}/leaderboard`, {
    auth: { token: ORGANIZER_KEY },
    autoConnect: false,
    reconnection: false,
  });
  t.after(async () => {
    ws.disconnect();
    await stopServer(server.child);
    rmSync(tempDir, { recursive: true, force: true });
  });

  const wsInit = nextSnapshot(ws, (s) => s.notStarted.length === 1);
  ws.connect();
  await wsInit;

  // Unauthenticated archive request fails with 401.
  assert.equal((await fetch(`${server.url}/api/round1/clues/arch-1/resources.zip`)).status, 401);

  const loginRes = await fetch(`${server.url}/api/round1/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ teamCode: 'ARC-101' }),
  });
  assert.equal(loginRes.status, 200);
  const { token } = await loginRes.json();
  const teamHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  // Closed round archive request fails with 403.
  assert.equal(
    (await fetch(`${server.url}/api/round1/clues/arch-1/resources.zip`, { headers: teamHeaders })).status,
    403
  );

  // Open round.
  assert.equal(
    (await fetch(`${server.url}/api/round1/admin/round`, {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({ open: true }),
    })).status,
    200
  );

  // Future clue archive fails with 403.
  assert.equal(
    (await fetch(`${server.url}/api/round1/clues/arch-2/resources.zip`, { headers: teamHeaders })).status,
    403
  );

  // Fetching clue 1 exposes resourcesZipUrl even when resources is empty, and starts timer.
  const clue1Res = await fetch(`${server.url}/api/round1/clue`, { headers: teamHeaders });
  assert.equal(clue1Res.status, 200);
  const clue1Body = await clue1Res.json();
  assert.equal(clue1Body.clue.id, 'arch-1');
  assert.equal(clue1Body.clue.resources.length, 0);
  assert.equal(clue1Body.clue.resourcesZipUrl, '/api/round1/clues/arch-1/resources.zip');

  // Streamed pre-built archive matches exact original bytes (not wrapped inside another ZIP).
  const zip1Res = await fetch(`${server.url}${clue1Body.clue.resourcesZipUrl}`, { headers: teamHeaders });
  assert.equal(zip1Res.status, 200);
  assert.match(zip1Res.headers.get('content-type') || '', /^application\/zip/);
  assert.match(zip1Res.headers.get('content-disposition') || '', /clue1-pack\.zip/);
  const downloaded1 = Buffer.from(await zip1Res.arrayBuffer());
  assert.equal(downloaded1.equals(clue1ZipBytes), true);

  // Incorrect answer returns correct:false without advancing.
  const badRes = await fetch(`${server.url}/api/round1/answer`, {
    method: 'POST',
    headers: teamHeaders,
    body: JSON.stringify({ clueId: 'arch-1', expectedSolved: 0, answer: 'wrong' }),
  });
  assert.equal(badRes.status, 200);
  assert.equal((await badRes.json()).correct, false);

  // Duplicate concurrent submissions: 1 succeeds, 2 reject with 409.
  const dupResponses = await Promise.all(
    Array.from({ length: 3 }, () =>
      fetch(`${server.url}/api/round1/answer`, {
        method: 'POST',
        headers: teamHeaders,
        body: JSON.stringify({ clueId: 'arch-1', expectedSolved: 0, answer: 'AURORA' }),
      })
    )
  );
  const dupStatuses = dupResponses.map((r) => r.status);
  assert.equal(dupStatuses.filter((s) => s === 200).length, 1);
  assert.equal(dupStatuses.filter((s) => s === 409).length, 2);

  // Past clue archive is now blocked (403).
  assert.equal(
    (await fetch(`${server.url}/api/round1/clues/arch-1/resources.zip`, { headers: teamHeaders })).status,
    403
  );

  // Simulate missing archive file on disk at runtime -> 404 Not Found.
  unlinkSync(clue2ZipPath);
  const missingArchiveRes = await fetch(`${server.url}/api/round1/clues/arch-2/resources.zip`, {
    headers: teamHeaders,
  });
  assert.equal(missingArchiveRes.status, 404);

  // Restore archive file -> 200 OK with exact bytes.
  writeFileSync(clue2ZipPath, clue2ZipBytes);
  const zip2Res = await fetch(`${server.url}/api/round1/clues/arch-2/resources.zip`, {
    headers: teamHeaders,
  });
  assert.equal(zip2Res.status, 200);
  assert.equal(Buffer.from(await zip2Res.arrayBuffer()).equals(clue2ZipBytes), true);

  // Final completion advances and broadcasts WS rank 1.
  const wsComplete = nextSnapshot(ws, (s) => s.completed.some((r) => r.teamId === 'A01' && r.rank === 1));
  const finishRes = await fetch(`${server.url}/api/round1/answer`, {
    method: 'POST',
    headers: teamHeaders,
    body: JSON.stringify({ clueId: 'arch-2', expectedSolved: 1, answer: 'zenith' }),
  });
  assert.equal(finishRes.status, 200);
  const finishBody = await finishRes.json();
  assert.equal(finishBody.completed, true);
  assert.ok(finishBody.completedAt);
  await wsComplete;

  // Completed run cannot re-download archive (403).
  assert.equal(
    (await fetch(`${server.url}/api/round1/clues/arch-2/resources.zip`, { headers: teamHeaders })).status,
    403
  );
});
