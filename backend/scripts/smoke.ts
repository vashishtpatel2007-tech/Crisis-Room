const API_URL = process.env.API_URL || 'http://localhost:3000/api';

interface Session {
  accessToken: string;
  refreshToken: string;
  profile?: { role: 'TEAM' | 'ORGANIZER'; team_id?: string; display_name?: string };
}

async function post<T>(path: string, body: unknown, token?: string): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${API_URL}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`${res.status} ${res.statusText}: ${txt}`);
  }
  return res.json();
}

async function get<T>(path: string, token?: string): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${API_URL}${path}`, { headers });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`${res.status} ${res.statusText}: ${txt}`);
  }
  return res.json();
}

function uuid(): string {
  return crypto.randomUUID();
}

async function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function poll<T>(fn: () => Promise<T>, condition: (v: T) => boolean, timeoutMs: number, intervalMs: number, label: string): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const result = await fn();
    if (condition(result)) return result;
    await sleep(intervalMs);
  }
  throw new Error(`Timeout polling ${label} after ${timeoutMs}ms`);
}

function pass(step: string) { console.log(`✅ PASS: ${step}`); }
function fail(step: string, err: unknown) { console.log(`❌ FAIL: ${step} — ${err instanceof Error ? err.message : String(err)}`); }

function asArray(v: unknown): any[] {
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object') return [v];
  return [];
}

function hasAnswerScores(team: any): boolean {
  return asArray(team?.questions).some((q: any) =>
    asArray(q?.answers).some((a: any) => asArray(a?.answer_scores).length > 0),
  );
}

function answerEvaluationFailure(team: any): string | null {
  for (const question of asArray(team?.questions)) {
    for (const answer of asArray(question?.answers)) {
      if (answer?.evaluation_status === 'FAILED') {
        return answer.evaluation_error || 'Scoring worker marked this answer as failed';
      }
    }
  }
  return null;
}

async function main() {
  const orgEmail = process.env.ORG_EMAIL || 'organizer@example.com';
  const orgPassword = process.env.ORG_PASSWORD || 'securepassword123';
  const runId = Date.now();

  let orgToken = '';
  let team1Token = '';
  let team1Id = '';
  let team2Id = '';
  let domainId = '';
  let questionId = '';
  let currentStep = 'init';

  try {
    // 1. Organizer login
    currentStep = '1. Organizer login';
    console.log('\n=== STEP 1: Organizer login ===');
    const orgLogin = await post<Session>('/auth/session', { loginId: orgEmail, password: orgPassword });
    orgToken = orgLogin.accessToken;
    pass(currentStep);

    // 2. Create domain (unique name so smoke is re-runnable)
    currentStep = '2. Create domain';
    console.log('\n=== STEP 2: Create domain ===');
    const domain = await post<{ id: string }>('/admin/domains', { name: `Smoke Test Domain ${runId}` }, orgToken);
    domainId = domain.id;
    pass(currentStep);

    // 3. Create 2 teams
    currentStep = '3. Create 2 teams';
    console.log('\n=== STEP 3: Create 2 teams ===');
    const team1Email = `team1-${runId}@smoke.test`;
    const team2Email = `team2-${runId}@smoke.test`;
    const teamPassword = 'password123';
    const team1 = await post<{ teamId: string; loginId: string }>('/admin/teams', {
      name: `Team Alpha ${runId}`,
      domainId,
      email: team1Email,
      password: teamPassword,
    }, orgToken);
    team1Id = team1.teamId;
    const team2 = await post<{ teamId: string; loginId: string }>('/admin/teams', {
      name: `Team Bravo ${runId}`,
      domainId,
      email: team2Email,
      password: teamPassword,
    }, orgToken);
    team2Id = team2.teamId;
    pass(currentStep);

    // 4. Round start
    currentStep = '4. Round start';
    console.log('\n=== STEP 4: Round start ===');
    await post('/admin/round/start', {}, orgToken);
    pass(currentStep);

    // 5. Create question scope "All teams"
    // organizer_create_question returns { created, scope, recipients: [{teamId, questionId, status}] }
    currentStep = '5. Create question scope "All teams"';
    console.log('\n=== STEP 5: Create question scope "All teams" ===');
    const questionResp = await post<{ created: number; recipients: Array<{ teamId: string; questionId: string; status: string }> }>('/admin/questions', {
      title: 'Smoke Test Crisis',
      body: 'This is a smoke test crisis question for all teams.',
      scope: 'All teams',
    }, orgToken);
    const recipients = questionResp.recipients ?? [];
    if (!recipients.length) throw new Error('createQuestion returned no recipients');
    questionId = recipients[0].questionId;
    pass(currentStep);

    // 6. Team 1 login
    currentStep = '6. Team 1 login';
    console.log('\n=== STEP 6: Team 1 login ===');
    const team1Login = await post<Session>('/auth/session', { loginId: team1Email, password: teamPassword });
    team1Token = team1Login.accessToken;
    pass(currentStep);

    // 7. GET /team/state has active question (team_current_state: questions[].question.status)
    currentStep = '7. GET /team/state has active question';
    console.log('\n=== STEP 7: GET /team/state has active question ===');
    const state1 = await get<{ questions: Array<{ question: { id: string; status: string } }> }>('/team/state', team1Token);
    const activeQ = (state1.questions ?? []).find(q => q.question.status === 'ACTIVE');
    if (!activeQ) throw new Error('No active question found in team state');
    if (activeQ.question.id !== questionId) throw new Error(`Active question ${activeQ.question.id} != created ${questionId}`);
    pass(currentStep);

    // 8. POST /team/answers (uuid key)
    currentStep = '8. POST /team/answers (uuid key)';
    console.log('\n=== STEP 8: POST /team/answers (uuid key) ===');
    const idemKey = uuid();
    await post('/team/answers', { questionId: activeQ.question.id, body: 'Smoke test answer from Team Alpha', idempotencyKey: idemKey }, team1Token);
    pass(currentStep);

    // 9. Poll /admin/teams/:id until answer_scores exists (240s)
    currentStep = '9. Poll /admin/teams/:id until answer_scores exists';
    console.log('\n=== STEP 9: Poll /admin/teams/:id until answer_scores exists ===');
    await poll(
      async () => {
        const team = await get<any>(`/admin/teams/${team1Id}`, orgToken);
        const failure = answerEvaluationFailure(team);
        if (failure) throw new Error(`Scoring failed before answer_scores were written: ${failure}. Check the configured Grok/LLM credentials and backend logs.`);
        return team;
      },
      team => hasAnswerScores(team),
      240_000,
      2_000,
      'answer_scores',
    );
    pass(currentStep);

    // 10. Round end
    currentStep = '10. Round end';
    console.log('\n=== STEP 10: Round end ===');
    await post('/admin/round/end', {}, orgToken);
    pass(currentStep);

    // 11. Poll team state until results exist (90s)
    currentStep = '11. Poll team state until results exist';
    console.log('\n=== STEP 11: Poll team state until results exist ===');
    await poll(
      () => get<any>('/team/state', team1Token),
      s => !!s.results && s.results.totalXP !== null && s.results.totalXP !== undefined,
      90_000,
      2_000,
      'results',
    );
    pass(currentStep);

    // 12. round3_budget_export has rows (verified via admin overview: round finalized + leaderboard rows)
    currentStep = '12. round3_budget_export has rows';
    console.log('\n=== STEP 12: round3_budget_export has rows ===');
    const overview = await get<any>('/admin/overview', orgToken);
    if (overview.round?.status !== 'ENDED' || overview.round?.finalization_complete !== true) {
      throw new Error(`Round not finalized (status=${overview.round?.status}, finalization_complete=${overview.round?.finalization_complete})`);
    }
    const leaderboard = overview.leaderboard;
    if (!Array.isArray(leaderboard) || leaderboard.length === 0) throw new Error('round3_budget_export / leaderboard has no rows');
    pass(currentStep);

    console.log('\n🎉 ALL STEPS PASSED');
    process.exit(0);
  } catch (e) {
    fail(currentStep, e);
    console.error('\n💥 SMOKE TEST FAILED');
    process.exit(1);
  }
}

main();
