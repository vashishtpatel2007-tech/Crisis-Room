import { expect, test as base, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const adminToken = 'local-e2e-organizer';
const atlasToken = 'atlas-test-token-0123456789abcdefghij';
const beaconToken = 'beacon-test-token-0123456789abcdefghij';
const roster = [
  { teamId: 'atlas', name: 'Atlas', round2Xp: 500, token: atlasToken },
  { teamId: 'beacon', name: 'Beacon', round2Xp: 250, token: beaconToken },
];

const test = base.extend<{ appUrl: string }>({
  appUrl: async ({}, use) => {
    const folder = await mkdtemp(join(tmpdir(), 'crisis-room-e2e-'));
    const child = spawn(process.env.ROUND3_PYTHON ?? join(root, '.venv', 'bin', 'python'), [
      '-m', 'uvicorn', '3.round3.api:create_app', '--factory', '--host', '127.0.0.1', '--port', '0',
      '--timeout-graceful-shutdown', '2',
    ], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        ROUND2_API_ORIGIN: 'http://127.0.0.1:0',
        ROUND3_ADMIN_TOKEN: adminToken,
        ROUND3_CONFIG_PATH: join(root, '3', 'budget.toml'),
        ROUND3_DB_PATH: join(folder, 'round3.sqlite3'),
        PYTHONDONTWRITEBYTECODE: '1',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    let logs = '';
    try {
      const url = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out starting Round 3\n' + logs)), 10_000);
        child.once('error', (err) => { clearTimeout(timer); reject(err); });
        child.once('exit', () => { clearTimeout(timer); reject(new Error('Round 3 exited\n' + logs)); });
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
          logs += chunk;
          const address = logs.match(/Uvicorn running on (http:\/\/127\.0\.0\.1:\d+)/);
          if (address) { clearTimeout(timer); resolve(address[1]); }
        });
      });
      await use(url);
    } finally {
      if (child.exitCode === null) child.kill();
      await closed;
      await rm(folder, { recursive: true, force: true });
    }
  },
});

test.use({ launchOptions: { executablePath: process.env.ROUND3_BROWSER } });
test.setTimeout(60_000);

async function startRound(page: Page, appUrl: string) {
  await page.goto(appUrl + '/#/admin');
  await page.getByText('Standalone Round 3 rehearsal', { exact: true }).click();
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByLabel(/The value of ROUND3_ADMIN_TOKEN/).fill(adminToken);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByLabel(/Paste CSV/).fill(JSON.stringify(roster));
  await page.getByRole('button', { name: 'Replace roster' }).click();
  await page.getByRole('button', { name: 'Start Round 3' }).click();
  await expect(page.getByText('Round started. 2 teams have budgets.', { exact: false })).toBeVisible();
}

async function openPitch(page: Page, teamId: string) {
  await page.getByLabel('Pitching team').selectOption(teamId);
  await page.getByRole('button', { name: 'Open Pitch' }).click();
}

async function logIn(page: Page, appUrl: string, token: string, name: string) {
  await page.goto(appUrl + '/#/invest');
  await page.getByLabel('Team access token').fill(token);
  await page.getByRole('button', { name: 'Enter desk' }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}

test('the public event intro links to every round and the shared leaderboard', async ({ page, appUrl }) => {
  await page.goto(appUrl + '/#/');
  await expect(page.getByRole('heading', { name: 'Crisis Room', exact: true })).toBeVisible();
  const rounds = page.getByRole('region', { name: 'The three rounds' });
  await expect(rounds.getByRole('heading', { name: 'Treasure Hunt' })).toBeVisible();
  await expect(rounds.getByRole('heading', { name: 'Business Crisis' })).toBeVisible();
  await expect(rounds.getByRole('heading', { name: 'Pitch Exchange' })).toBeVisible();
  await rounds.getByRole('link', { name: 'Start', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Operation Blackout' })).toBeVisible();
  await page.getByRole('link', { name: 'Round 2', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Business Crisis' })).toBeVisible();
  await page.getByRole('link', { name: 'Round 3', exact: true }).click();
  await expect(page).toHaveURL(/#\/round-3$/);
  await expect(page.getByRole('heading', { name: 'Pitch Exchange' })).toBeVisible();
  await expect(page.getByLabel('Team access token')).toBeVisible();
  await page.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Leaderboard', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Round 01 ·/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Round 0[23] ·/ })).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveCount(0);
});

test('admin, teams, and projector share one pitch, budget and leaderboard state', async ({ page: admin, browser, appUrl }) => {
  const [atlasSession, beaconSession, projector] = await Promise.all([
    browser.newContext(), browser.newContext(), browser.newContext(),
  ]);
  try {
    const [atlas, beacon, board] = await Promise.all([atlasSession.newPage(), beaconSession.newPage(), projector.newPage()]);
    const pageErrors: string[] = [];
    for (const page of [admin, atlas, beacon, board]) {
      page.on('pageerror', (error) => pageErrors.push(error.message));
    }
    await Promise.all([atlas.goto(appUrl + '/#/invest'), board.goto(appUrl + '/#/board')]);
    await expect(atlas.getByText('Waiting for the admin to start Round 3.')).toBeVisible();
    await atlas.getByLabel('Team access token').fill(atlasToken);
    await expect(atlas.getByRole('button', { name: 'Enter desk' })).toBeDisabled();
    await expect(board.getByText('Leaderboard is hidden', { exact: true })).toBeVisible();
    await startRound(admin, appUrl);
    await atlas.getByRole('button', { name: 'Enter desk' }).click();
    await expect(atlas.getByRole('heading', { name: 'Atlas', exact: true })).toBeVisible();
    await logIn(beacon, appUrl, beaconToken, 'Beacon');
    await expect(atlas.locator('.wallet__big')).toHaveText('200EC');
    await expect(beacon.locator('.wallet__big')).toHaveText('150EC');
    await expect(atlas.getByText('Waiting for the organizer to open a pitch.')).toBeVisible();

    await openPitch(admin, 'beacon');
    await expect(beacon.getByText('Your team is pitching. Other teams can invest now.')).toBeVisible();
    await expect(beacon.getByLabel('Amount in credits')).toBeDisabled();
    await expect(atlas.locator('.target__name')).toHaveText('Beacon');
    await atlas.getByLabel('Amount in credits').fill('61');
    await atlas.getByRole('button', { name: 'Invest 61 in Beacon' }).click();
    await expect(atlas.getByText('Over the 30% cap.', { exact: false })).toBeVisible();
    await expect(atlas.locator('.wallet__big')).toHaveText('200EC');
    await atlas.getByLabel('Amount in credits').fill('60');
    await atlas.getByRole('button', { name: 'Invest 60 in Beacon' }).click();
    await expect(atlas.getByText('Receipt #1 · accepted')).toBeVisible();
    await expect(atlas.locator('.wallet__big')).toHaveText('140EC');
    await expect(beacon.getByText('Raised 60 EC')).toBeVisible();
    await expect(board.getByText('Leaderboard is hidden', { exact: true })).toBeVisible();

    await admin.getByRole('link', { name: 'Open big screen' }).click();
    await admin.getByRole('button', { name: 'Display Leaderboard' }).click();
    await expect(board.locator('.lb li').first()).toContainText('Beacon');
    await expect(board.locator('.lb li').first().locator('.lb__amt')).toHaveText('60');
    await board.getByRole('link', { name: 'Leaderboard', exact: true }).click();
    const pitchStandings = board.getByRole('region', { name: 'Round 03 · Pitch Exchange' });
    await expect(pitchStandings.getByRole('listitem').first()).toContainText('Beacon');
    await expect(pitchStandings.getByRole('listitem').first()).toContainText('60 EC');
    await expect(board.locator('header, footer')).toHaveCount(0);
    await board.goto(appUrl + '/#/board');
    await admin.goto(appUrl + '/#/admin');
    await admin.getByText('Standalone Round 3 rehearsal', { exact: true }).click();
    await admin.getByRole('button', { name: 'Void bid #1' }).click();
    await expect(atlas.locator('.wallet__big')).toHaveText('200EC');
    await expect(beacon.getByText('Raised 0 EC')).toBeVisible();
    await expect(atlas.locator('.history li')).toContainText('Beacon · Voided');
    await expect(board.locator('.lb__amt')).toHaveText(['0', '0']);

    await openPitch(admin, 'atlas');
    await expect(beacon.locator('.target__name')).toHaveText('Atlas');
    await expect(atlas.getByLabel('Amount in credits')).toBeDisabled();
    await admin.getByRole('button', { name: 'Close Bidding' }).click();
    await expect(beacon.getByText('Waiting for the organizer to open a pitch.')).toBeVisible();
    await openPitch(admin, 'atlas');
    await expect(beacon.getByLabel('Amount in credits')).toBeEnabled();
    const finish = admin.getByRole('region', { name: 'Finish Round 3' });
    await finish.getByRole('button', { name: 'End Round 3' }).click();
    await expect(finish.getByRole('status')).toHaveText('Bidding is closed and investment totals are final.');
    await expect(beacon.getByText('Round 3 has ended.')).toBeVisible();
    await expect(beacon.getByLabel('Amount in credits')).toBeDisabled();
    await expect(admin.getByRole('button', { name: 'Open Pitch' })).toHaveCount(0);

    await admin.getByRole('link', { name: 'Open big screen' }).click();
    await admin.getByRole('button', { name: 'Hide Leaderboard' }).click();
    await expect(board.getByText('Leaderboard is hidden', { exact: true })).toBeVisible();
    expect(pageErrors).toEqual([]);
  } finally {
    await Promise.all([atlasSession.close(), beaconSession.close(), projector.close()]);
  }
});

test('the projector receives Round 3 updates while polling is paused', async ({ page, request, appUrl }) => {
  const now = new Date();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  await Promise.all([
    page.waitForResponse(response => response.url() === appUrl + '/api/round/events' && response.ok()),
    page.goto(appUrl + '/#/board'),
  ]);
  await expect(page.getByText('Leaderboard is hidden', { exact: true })).toBeVisible();

  const post = (path: string, body: unknown, token = adminToken) => request.post(appUrl + path, {
    data: body, headers: { Authorization: `Bearer ${token}` },
  });
  expect((await post('/api/round/start', { teams: roster })).status()).toBe(201);
  expect((await post('/api/admin/pitch', { teamId: 'beacon' })).ok()).toBe(true);
  expect((await post('/api/admin/leaderboard', { published: true })).ok()).toBe(true);
  await expect(page.locator('.lb__amt')).toHaveText(['0', '0']);

  expect((await post('/api/bids', { targetTeamId: 'beacon', pitchVersion: 1, amount: 40 }, atlasToken)).status()).toBe(201);
  await expect(page.locator('.lb li').first()).toContainText('Beacon');
  await expect(page.locator('.lb li').first().locator('.lb__amt')).toHaveText('40');

  expect((await post('/api/admin/leaderboard', { published: false })).ok()).toBe(true);
  await expect(page.getByText('Leaderboard is hidden', { exact: true })).toBeVisible();
  await expect(page.locator('.lb li')).toHaveCount(0);
});

test('a lost bid response can be retried after reload without charging twice', async ({ page: admin, browser, appUrl }) => {
  await startRound(admin, appUrl);
  await openPitch(admin, 'beacon');
  const atlas = await browser.newPage();
  try {
    await logIn(atlas, appUrl, atlasToken, 'Atlas');
    await atlas.route('**/api/bids', async (route) => {
      const saved = await route.fetch();
      await route.abort();
      expect(saved.status()).toBe(201);
    }, { times: 1 });
    await atlas.getByLabel('Amount in credits').fill('60');
    await atlas.getByRole('button', { name: 'Invest 60 in Beacon' }).click();
    await expect(atlas.getByRole('button', { name: 'Retry 60 EC bid for Beacon' })).toBeVisible();

    await atlas.reload();
    await atlas.getByRole('button', { name: 'Retry 60 EC bid for Beacon' }).click();
    await expect(atlas.getByText('Receipt #1 · accepted')).toBeVisible();
    await expect(atlas.locator('.wallet__big')).toHaveText('140EC');
    await expect(atlas.getByText('Raised 60 EC')).toBeVisible();
    await expect(atlas.locator('.history li')).toHaveCount(1);
  } finally {
    await atlas.close();
  }
});

test('a fresh sign-in opens Round 2 and follows the team into Round 3', async ({ page, appUrl }) => {
  let huntPosition = 1;
  let answered = false;
  let submissions = 0;
  let renewals = 0;
  let roundTwoEnded = false;
  let signIns = 0;
  const opening = { id: '1f0e3b58-5d3f-4a8a-bf48-1411a5e97ad9', title: 'Supplier pulls out', body: 'How do you protect the launch?', status: 'ACTIVE' };
  await page.route('**/api/round2/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/round2/', '');
    const ok = (json: unknown) => route.fulfill({ json });
    if (path === 'event/progress') return ok({
      huntStatus: huntPosition <= 2 ? 'LIVE' : 'ENDED',
      roundTwoStatus: roundTwoEnded ? 'ENDED' : huntPosition > 2 ? 'LIVE' : 'DRAFT', roundThreeReady: roundTwoEnded,
    });
    if (path === 'auth/session') return ++signIns === 1 ? ok({
      accessToken: 'team-preview', refreshToken: 'initial-refresh', expiresAt: Math.floor(Date.now() / 1000) + 2,
      profile: { role: 'TEAM', team_id: 'atlas' },
    }) : ok({
      accessToken: 'round-two-sign-in', profile: {role:'TEAM', team_id:'atlas'},
    });
    if (path === 'auth/refresh') {
      if (huntPosition > 2) return route.fulfill({status:401,json:{message:'Sign in again for Round 2'}});
      expect(route.request().postDataJSON()).toEqual({ refreshToken: 'initial-refresh' });
      renewals++;
      return ok({
        accessToken: 'renewed-team-preview', refreshToken: 'renewed-refresh', expiresAt: Math.floor(Date.now() / 1000) + 3600,
        profile: { role: 'TEAM', team_id: 'atlas' },
      });
    }
    if (huntPosition > 2 && path === 'team/state' && signIns === 1) {
      return route.fulfill({status:401,json:{message:'Sign in again for Round 2'}});
    }
    if (path === 'hunt/current') return ok(huntPosition > 2 ? { status: 'ENDED' } : {
      status: 'LIVE', position: huntPosition, question: huntPosition === 1 ? 'Find the first answer' : 'Find the second answer',
      hasPrivateResource: huntPosition === 1,
    });
    if (path === 'hunt/resource/1') {
      expect(huntPosition).toBe(1);
      return ok({ url: appUrl + '/clue-resource.txt' });
    }
    if (path === 'hunt/submit') {
      const payload = route.request().postDataJSON();
      expect(payload.position).toBe(huntPosition);
      const correct = payload.answer === 'correct';
      if (correct) huntPosition++;
      return ok({ correct });
    }
    if (path === 'team/state') return ok({
      team: { name: 'Atlas', domain: 'Finance' },
      context: { background: 'Atlas sells to local stores.', updates: ['Supply is tight.'], case_studies: ['Find a backup.'] },
      round: { status: roundTwoEnded ? 'ENDED' : 'LIVE', question_limit: 3 },
      questions: [{ question: { ...opening, status: answered ? 'ANSWERED' : 'ACTIVE' },
        answer: answered ? { body: 'Switch to a backup supplier.', evaluation_status: 'COMPLETE' } : null }],
      results: answered ? { totalXP: 7.75 } : null,
    });
    if (path === 'team/answers') {
      submissions++;
      expect(route.request().postDataJSON()).toMatchObject({ questionId: opening.id, body: 'Switch to a backup supplier.' });
      answered = true;
      return ok({ status: 'PENDING' });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.route('**/api/round/team-from-round2', route => {
    expect(route.request().headers().authorization).toBe('Bearer round-two-sign-in');
    return route.fulfill({ json: { teamToken: 'linked-preview' } });
  });
  await page.route('**/api/budget', route => {
    expect(route.request().headers().authorization).toBe('Bearer linked-preview');
    return route.fulfill({ json: { teamId: 'atlas', name: 'Atlas', startingBudget: 3, remainingBudget: 3, maxBid: 0, bids: [] } });
  });
  await page.goto(appUrl + '/#/round-1');
  await page.getByLabel('Email').fill('atlas@example.invalid');
  await page.getByLabel('Password').fill('test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Q1' })).toBeVisible();
  await page.route('**/clue-resource.txt', route => route.fulfill({
    body: 'Clue material', headers: { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="clue-resource.txt"' },
  }));
  const [resource] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Download Resources' }).click(),
  ]);
  expect(resource.suggestedFilename()).toBe('clue-resource.txt');
  const answer = page.getByLabel('Your answer');
  const submit = page.getByRole('button', { name: 'Submit answer', exact: true });
  await answer.fill('wrong');
  await submit.click();
  await expect(page.getByText('That answer didn’t match. Try again.')).toBeVisible();
  await answer.fill('correct');
  await submit.click();
  await expect(page.getByRole('heading', { name: 'Q2' })).toBeVisible();
  await answer.fill('correct');
  await submit.click();
  await expect(page).toHaveURL(/#\/round-2$/);
  await page.getByLabel('Email').fill('atlas@example.invalid');
  await page.getByLabel('Password').fill('test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Atlas · Finance' })).toBeVisible();
  await expect(page.getByText('Atlas sells to local stores.')).toBeVisible();
  const alert = page.getByRole('complementary', {name:'Crisis notification'});
  await expect(alert.getByText('Supplier pulls out')).toBeVisible();
  await page.waitForTimeout(1100);
  await expect(alert).toBeVisible();
  await alert.getByRole('button',{name:'Open crisis'}).click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByLabel('Your response')).toBeFocused();
  await page.getByLabel('Your response').fill('Switch to a backup supplier.');
  await page.getByRole('button', { name: 'Submit response' }).click();
  await expect(page.getByText('Submitted responses')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Business Growth' })).toBeVisible();
  await expect(page.getByText('7.75')).toBeVisible();
  expect(signIns).toBe(2);
  expect(submissions).toBe(1);
  expect(renewals).toBe(1);
  roundTwoEnded = true;
  await expect(page).toHaveURL(/#\/round-3$/, { timeout: 10000 });
  await expect(page.getByRole('heading', { name: 'Atlas', exact: true })).toBeVisible();
  await expect(page.locator('.wallet__big')).toHaveText('3EC');
});

test('event organizer changes all three rounds from one admin route', async ({ page, appUrl }) => {
  let teamCount = 0;
  let saved = false;
  let round1 = 'DRAFT';
  let round2 = 'DRAFT';
  let financeTriggered = false;
  let pushed = '';
  let showTwo = false;
  let evaluation = {
    id: '55000000-0000-4000-8000-000000000001', team: 'Atlas', question: 'Cash crunch',
    status: 'FAILED', score: null as { creativity: number; accuracy: number; conciseness: number; xp: number } | null,
  };
  let amounts = { baseAmount: 100, bonusPool: 100 };
  let started = false;
  let closed = false;
  let showThree = false;
  let pitch: { teamId: string; name: string; version: number; totalInvestment: number } | null = null;
  const stats = { id: 'atlas', name: 'Atlas', domain: 'Finance', total_xp: 8 };
  const auth = 'Bearer organizer-fixture';
  await page.route('**/api/round2/**', async route => {
    const path = new URL(route.request().url()).pathname.split('/api/round2/')[1];
    if (path === 'auth/session') return route.fulfill({ json: { accessToken: 'organizer-fixture', profile: { role: 'ORGANIZER' } } });
    if (path === 'event/progress') return route.fulfill({ json: { huntStatus: round1, roundTwoStatus: round2, roundThreeReady: started } });
    expect(route.request().headers().authorization).toBe(auth);
    if (path === 'hunt/setup') return route.fulfill({ json: {
      count: teamCount, missingLogin: [], missingDomain: [], missingContext: [], aiConfigured: true,
    } });
    if (path === 'hunt/overview') return route.fulfill({ json: {
      status: round1, published: false, clueCount: 1, round2OpenedAt: round2 === 'DRAFT' ? null : new Date().toISOString(),
      teams: [{ id:'atlas', name:'Atlas', elapsedMs:1000, state:'FINISHED' }],
    } });
    if (path === 'hunt/admin') {
      const { action } = route.request().postDataJSON();
      if (action === 'editor') return route.fulfill({ json: { clues: [], releasedThrough: 0 } });
      if (action === 'configure') {
        expect(route.request().postDataJSON().clues).toEqual([{
          question: 'Sample?', answer: 'fixture-private', alternateAnswers: ['fixture-alternate'],
          resourceUrl: 'https://example.invalid/fixture.zip',
        }]);
        saved = true;
      }
      if (action === 'start') {
        expect(route.request().postDataJSON().durationSeconds).toBe(600);
        round1 = 'LIVE';
      }
      if (action === 'end') round1 = 'ENDED';
      if (action === 'proceed') {
        expect(route.request().postDataJSON().teamIds).toEqual(['atlas']);
        round2 = 'LIVE';
      }
      return route.fulfill({ json: { status: round1 } });
    }
    if (path === 'admin/overview') return route.fulfill({ json: {
      round: { status: round2, question_interval_minutes: 5, question_limit: 3, show_xp: false, standings_published: showTwo },
      domains: [{ id: 'finance', name: 'Finance', board_slot: 1, triggered: financeTriggered }, { id: 'ops', name: 'Operations', board_slot: 2, triggered: false }], weights: null, prompts: null, leaderboard: [stats], evaluations: [evaluation], aiConfigured: true,
    } });
    if (path === 'admin/questions') {
      expect(route.request().postDataJSON().scope).toBe('domain:finance');
      financeTriggered = true;
      return route.fulfill({ json: { created: 1 } });
    }
    if (path.startsWith('admin/push/')) {
      pushed = path;
      return route.fulfill({ json: { released: 1 } });
    }
    if (path === 'admin/publication') {
      showTwo = route.request().postDataJSON().published;
      return route.fulfill({ json: { published: showTwo } });
    }
    if (path === `admin/retry/${evaluation.id}`) {
      evaluation = { ...evaluation, status: 'COMPLETE', score: { creativity: 8, accuracy: 8, conciseness: 8, xp: 8 } };
      return route.fulfill({ json: { queued: true } });
    }
    if (path === 'admin/round/end') { round2 = 'ENDED'; return route.fulfill({ json: { status: round2 } }); }
    return route.fulfill({ status: 404, json: {} });
  });

  await page.route('**/api/round/start-from-round2', route => {
    expect(route.request().headers().authorization).toBe(auth);
    expect(round2).toBe('ENDED');
    started = true;
    return route.fulfill({ status: 201, json: { snapshotId: 'fixture', teams: [] } });
  });
  await page.route('**/api/round/state', route => {
    const organizer = route.request().headers().authorization === 'Bearer r2.organizer-fixture';
    return route.fulfill({ json: {
      isOrganizer: organizer, started, closed, pitch, published: showThree, ...amounts,
      teams: started ? [{ teamId: 'atlas', name: 'Atlas', totalInvestment: 0 }] : [],
    } });
  });
  await page.route('**/api/admin/**', async route => {
    expect(route.request().headers().authorization).toBe('Bearer r2.organizer-fixture');
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/budget-settings')) amounts = route.request().postDataJSON();
    if (path.endsWith('/pitch')) pitch = { teamId: 'atlas', name: 'Atlas', version: 1, totalInvestment: 0 };
    if (path.endsWith('/close')) { pitch = null; closed = true; }
    if (path.endsWith('/leaderboard')) showThree = route.request().postDataJSON().published;
    return route.fulfill({ json: { bids: [] } });
  });
  page.on('dialog', dialog => dialog.accept());
  await page.goto(appUrl + '/#/admin');
  await page.getByLabel('Email').fill('operator@example.invalid');
  await page.getByLabel('Password').fill('example-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const start = page.getByRole('button', { name: 'Start Round 1', exact: true });
  await expect(page.getByText('Add teams in Round 2 before starting the hunt.')).toBeVisible();
  await expect(start).toBeDisabled();
  teamCount = 2;
  await page.getByLabel('Minutes', {exact:true}).fill('10');
  await page.getByRole('button', { name: 'Check setup again' }).click();
  await expect(start).toBeEnabled();
  await expect(page.locator('input[type=file]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add question', exact: true }).click();
  await page.getByLabel('Question', { exact: true }).fill('Sample?');
  await page.getByLabel('Correct answer').fill('fixture-private');
  await page.getByRole('button', { name: 'Add alternate answer', exact: true }).click();
  await page.getByLabel('Alternate answer 1').fill('fixture-alternate');
  await page.getByLabel('Drive or resource link').fill('https://example.invalid/fixture.zip');
  await expect(start).toBeDisabled();
  await page.getByRole('button', { name: 'Save questions', exact: true }).click();
  await expect.poll(() => saved).toBe(true);
  await expect(start).toBeEnabled();
  await start.click();
  await page.getByRole('button', { name: 'End Round 1', exact:true }).click();
  await expect(page.getByRole('button', { name:'Proceed to Round 2' })).toBeDisabled();
  const standingsDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download standings CSV' }).click();
  const standings = await standingsDownload;
  expect(standings.suggestedFilename()).toBe('round-1-standings.csv');
  expect(await readFile(await standings.path(), 'utf8')).toContain('1,"Atlas","FINISHED",1,1,1000');
  await page.getByRole('checkbox', { name:'Advance Atlas' }).check();
  await page.getByRole('button', { name:'Proceed to Round 2' }).click();
  await expect(page.getByText('Round 2 · LIVE')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Round 2 · Business Crisis' })).toBeFocused();
  await page.getByRole('button', { name: 'Round 1 · Operation Blackout' }).click();
  await expect(page.getByText(/Treasure Hunt · ENDED/)).toBeVisible();
  await page.getByRole('button', { name: 'Round 3 · Pitch Exchange' }).click();
  await page.getByLabel('Base amount (EC)').fill('150');
  await page.getByLabel('Bonus pool (EC)').fill('650');
  await page.getByRole('button', { name: 'Save starting budgets' }).click();
  await expect.poll(() => amounts).toEqual({ baseAmount: 150, bonusPool: 650 });
  await expect(page.getByText('Saved budget range 150–800 EC')).toBeVisible();
  await page.getByRole('button', { name: 'Round 2 · Business Crisis' }).click();
  await expect(page.getByText('Round 2 · LIVE')).toBeVisible();
  await page.locator('summary').filter({hasText:'Finance'}).click();
  await page.locator('summary').filter({hasText:'Operations'}).click();
  const finance = page.getByRole('region', { name: 'Finance' });
  const operations = page.getByRole('region', { name: 'Operations' });
  await finance.getByLabel('Crisis title').fill('Cash crunch');
  await finance.getByLabel('Opening question').fill('What changes will protect cash flow?');
  await finance.getByRole('button', { name: 'Trigger Crisis' }).click();
  await finance.getByRole('button', { name: 'Push Next Question' }).click();
  await expect.poll(() => pushed).toBe('admin/push/finance');
  await expect(operations.getByRole('button', { name: 'Trigger Crisis' })).toBeVisible();
  await page.getByRole('button', { name: 'Display Round 2 standings' }).click();
  await expect(page.getByRole('button', { name: 'Hide Round 2 standings' })).toBeVisible();
  await expect(page.getByText('Finish 1 outstanding evaluation before ending Round 2.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'End Round 2', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Retry evaluation' }).click();
  await expect(page.getByText('8 XP · Creativity 8/10 · Accuracy 8/10 · Conciseness 8/10')).toBeVisible();
  await page.getByRole('button', { name: 'End Round 2', exact: true }).click();
  await page.getByLabel('Pitching team').selectOption('atlas');
  await page.getByRole('button', { name: 'Open Pitch' }).click();
  await expect(page.getByText('Now pitching: Atlas')).toBeVisible();
  await page.getByRole('button', { name: 'End Round 3' }).click();
  await expect(page.getByText('Round ended', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Display Round 3 standings' }).click();
  await expect(page.getByRole('button', { name: 'Hide Round 3 standings' })).toBeVisible();
  await expect(page).toHaveURL(/#\/admin$/);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Round 3 · Pitch Exchange' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Hide Round 3 standings' })).toBeVisible();
});
