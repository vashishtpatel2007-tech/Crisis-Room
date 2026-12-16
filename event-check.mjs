// Read-only checks. Never fetch answers, credentials, or team submissions.
import { createClient } from '@supabase/supabase-js';
import { io } from 'socket.io-client';

const env = process.env;
const origin = new URL('http://127.0.0.1');
origin.port = env.EVENT_PORT || '8000';
const report = (ok, label) => {
  console.log(ok ? 'PASS' : 'CHECK', label);
  if (!ok) process.exitCode = 1;
};

async function get(path, expected = 200) {
  const r = await fetch(new URL(path, origin), { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (r.status !== expected) throw Error();
  return expected === 200 ? r.json() : null;
}

async function check(label, test) {
  try { report(await test(), label); }
  catch { report(false, label + ' (request failed)'); }
}

await check('Event API and shared progress', async () => {
  const health = await get('/api/round2/health');
  const progress = await get('/api/round2/event/progress');
  return health.configured && progress.huntStatus && typeof progress.roundThreeReady === 'boolean';
});
await check('Unauthenticated visitors cannot access organizer controls or current clues', async () => {
  for (const path of ['round2/admin/overview', 'round2/hunt/setup', 'round2/hunt/current', 'round2/hunt/resource/1', 'admin/bids']) {
    await get('/api/' + path, 401);
  }
  return true;
});
await check('Projector WebSocket connection through the shared server', async () => {
  const socket = io(origin.origin + '/event-display', {
    path: '/round2/socket.io', transports: ['websocket'], reconnection: false, autoConnect: false,
  });
  try {
    return await new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), 6000);
      const done = value => { clearTimeout(timer); resolve(value); };
      socket.once('connect', () => done(true));
      socket.once('connect_error', () => done(false));
      socket.connect();
    });
  } finally { socket.disconnect(); }
});
await check('Round 3 state and results respond', async () => {
  const state = await get('/api/round/state');
  const results = await get('/api/results');
  return typeof state.started === 'boolean' && Array.isArray(results.teams) &&
    (state.published || (!results.teams.length && !state.teams.length && !state.pitch));
});
report(!!(env.ROUND3_DATABASE_URL && env.ROUND3_ADMIN_TOKEN), 'Hosted wallet settings in this shell');
const aiMode = (env.LLM_PROVIDER || 'auto').trim().toLowerCase();
const genericAi = ['auto', 'generic'].includes(aiMode) && !!(env.LLM_API_KEY?.trim() && env.LLM_MODEL?.trim());
const grokAi = ['auto', 'grok'].includes(aiMode) && [1, 2, 3, 4].some(slot => env[`GROK_API_KEY_${slot}`]?.trim());
report(genericAi || grokAi, 'AI provider credentials in this shell (provider call still needs rehearsal)');

async function checkSetup() {
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(10000) }) },
  });
  const read = async query => {
    const { data, error } = await query;
    if (error || !data) throw Error();
    return data;
  };
  const [profiles, members, teams, domains, contexts, clues] = await Promise.all([
    read(db.from('profiles').select('id,role,team_id')),
    read(db.from('team_members').select('team_id,user_id')),
    read(db.from('teams').select('id,domain_id').is('archived_at', null)),
    read(db.from('domains').select('id').is('archived_at', null)),
    read(db.from('business_contexts').select('team_id,background,updates,case_studies')),
    read(db.from('hunt_clues').select('position,resource_key,resource_url').order('position')),
  ]);
  report(profiles.some(p => p.role === 'ORGANIZER'), 'Organizer profile');
  report(teams.length >= 2, 'At least two active teams for investing (' + teams.length + ' found)');
  const coverage = (label, predicate) => {
    const n = teams.filter(predicate).length;
    report(n > 0 && n === teams.length, label + ' (' + n + '/' + teams.length + ')');
  };
  coverage('Team profiles with matching memberships', t => profiles.some(p => p.role === 'TEAM' &&
    p.team_id === t.id && members.some(m => m.team_id === t.id && m.user_id === p.id)));
  coverage('Active domain assignments', t => domains.some(d => d.id === t.domain_id));
  const hasText = items => Array.isArray(items) && items.some(v => typeof v === 'string' && v.trim());
  coverage('Business background, updates and cases', t => contexts.some(c => c.team_id === t.id &&
    c.background?.trim() && hasText(c.updates) && hasText(c.case_studies)));
  report(clues.length > 0 && clues.every((c, i) => c.position === i + 1 && (c.resource_key || c.resource_url)),
    'Sequential clues with resources (' + clues.length + ' found)');
  const bucket = 'crisis-round1-resources';
  const info = await read(db.storage.getBucket(bucket));
  report(info.public === false, 'Private Round 1 bucket');
  for (const clue of clues) {
    if (clue.resource_key) await check('Stored bundle for clue ' + clue.position,
      async () => await read(db.storage.from(bucket).exists(clue.resource_key)));
    else if (clue.resource_url) console.log('MANUAL Verify external download for clue', clue.position);
  }
}
try { await checkSetup(); }
catch { report(false, 'Supabase setup lookup failed. Check server environment and migrations.'); }
