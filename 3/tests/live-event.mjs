// Exercise both production servers with isolated local data and real WebSocket clients.
import { io } from 'socket.io-client';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

async function port() {
  const s = createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const number = s.address().port;
  await new Promise(resolve => s.close(resolve));
  return String(number);
}
const apiPort = await port();
const webPort = await port();
const origin = 'http://127.0.0.1:' + webPort;
const temp = await mkdtemp(join(tmpdir(), 'crisis-room-live-'));
const admin = 'test-only-organizer';
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, EVENT_PORT: webPort, BACKEND_PORT: apiPort,
  ROUND2_API_ORIGIN: 'http://127.0.0.1:' + apiPort,
  SUPABASE_URL: '', SUPABASE_ANON_KEY: '', SUPABASE_SERVICE_ROLE_KEY: '',
  ROUND3_ADMIN_TOKEN: admin, ROUND3_DB_PATH: join(temp, 'local.sqlite3'),
};
const children = [];
const clients = [];
const teams = Array.from({length: 15}, (_, i) => ({
  teamId: 't' + i, name: 'Team ' + i, token: 't' + i + 's'.repeat(36), round2Xp: 14 - i,
}));
async function post(path, data, expected, token = admin) {
  const res = await fetch(origin + path, { method: 'POST', signal: AbortSignal.timeout(4000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  assert.equal(res.status, expected, path);
  return res.json();
}
try {
  children.push(spawn(process.env.ROUND3_PYTHON || '.venv/bin/python',
    ['-m', 'uvicorn', '3.round3.api:create_app', '--factory', '--port', webPort, '--timeout-graceful-shutdown', '1'],
    {env, stdio: 'ignore'}));
  children.push(spawn(process.execPath, ['2/backend/dist/main.js'], {env, stdio: 'ignore'}));
  for (let i = 0; i < 100; i++) {
    const result = await fetch(origin + '/api/round2/health').catch(() => null);
    if (result?.ok) {
      assert.equal((await result.json()).configured, false);
      break;
    }
    assert.ok(i < 99, 'Start failed. Build the Nest backend first.');
    await sleep(100);
  }
  const connected = teams.map(() => {
    const client = io(origin + '/event-display', { path: '/round2/socket.io', transports: ['websocket'],
      forceNew: true, reconnection: false, timeout: 4000 });
    clients.push(client);
    return new Promise((resolve, reject) => client.once('connect', resolve).once('connect_error', reject));
  });
  await Promise.all(connected);
  const ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Gateway unavailable')), 5000);
    clients[0].once('round3:changed', () => { clearTimeout(timeout); resolve(); });
  });
  const wallets = await post('/api/round/start', {teams}, 201);
  assert.equal(wallets.teams[0].startingBudget, 200);
  assert.equal(wallets.teams.at(-1).startingBudget, 100);
  await ready;
  await post('/api/admin/pitch', {teamId: 't1'}, 200);
  const bid = {targetTeamId: 't1', pitchVersion: 1, amount: 61};
  await post('/api/bids', bid, 422, teams[0].token);
  const updates = clients.map((client, i) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Missing live total on screen ' + i)), 2000);
    client.on('round3:changed', async (...payload) => {
      try {
        assert.deepEqual(payload, []);
        const result = await fetch(origin + '/api/round/state', {headers: {Authorization: 'Bearer ' + teams[i].token}});
        const state = await result.json();
        assert.deepEqual(state.teams, []);
        if (state.pitch?.totalInvestment === 60) { clearTimeout(timer); resolve(); }
      } catch (err) { reject(err); }
    });
  }));
  const start = performance.now();
  await post('/api/bids', {...bid, amount: 60}, 201, teams[0].token);
  await Promise.all(updates);
  console.log('All 15 WebSocket clients received the accepted bid in', Math.round(performance.now() - start), 'ms');
} finally {
  clients.forEach(client => client.disconnect());
  await Promise.all(children.map(async child => {
    if (child.exitCode !== null || !child.pid) return;
    const closed = once(child, 'close');
    child.kill();
    await closed;
  }));
  await rm(temp, {recursive:true, force:true});
}
