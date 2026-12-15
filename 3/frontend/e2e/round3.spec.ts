import { expect, test as base, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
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
    ], {
      cwd: root,
      env: {
        ...process.env,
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
  await expect(page.getByRole('heading', { name: 'Treasure Hunt' })).toBeVisible();
  await page.getByRole('link', { name: 'Round 2', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Business Crisis' })).toBeVisible();
  await page.getByRole('link', { name: 'Round 3', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Open team desk' })).toBeVisible();
  await page.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Leaderboard', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Round 0[123] ·/ })).toHaveCount(3);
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
    await expect(beacon.locator('.wallet__big')).toHaveText('100EC');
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
    await expect(board.locator('.lb li').first()).toContainText('Beacon');
    await board.getByRole('link', { name: 'Open Round 3 live board' }).click();
    await admin.goto(appUrl + '/#/admin');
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
    await admin.getByRole('button', { name: 'End Round 3' }).click();
    await expect(beacon.getByText('Round 3 has ended.')).toBeVisible();

    await admin.getByRole('link', { name: 'Open big screen' }).click();
    await admin.getByRole('button', { name: 'Hide Leaderboard' }).click();
    await expect(board.getByText('Leaderboard is hidden', { exact: true })).toBeVisible();
    expect(pageErrors).toEqual([]);
  } finally {
    await Promise.all([atlasSession.close(), beaconSession.close(), projector.close()]);
  }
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

test('one event sign-in follows the team through all three rounds', async ({ page, appUrl }) => {
  let huntPosition = 1;
  let answered = false;
  let submissions = 0;
  let roundTwoEnded = false;
  const opening = { id: '1f0e3b58-5d3f-4a8a-bf48-1411a5e97ad9', title: 'Supplier pulls out', body: 'How do you protect the launch?', status: 'ACTIVE' };
  await page.route('**/api/round2/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/round2/', '');
    const ok = (json: unknown) => route.fulfill({ json });
    if (path === 'event/progress') return ok({ huntStatus: 'ENDED', roundTwoStatus: roundTwoEnded ? 'ENDED' : 'LIVE', roundThreeReady: roundTwoEnded });
    if (path === 'auth/session') return ok({ accessToken: 'team-preview', profile: { role: 'TEAM', team_id: 'atlas' } });
    expect(route.request().headers().authorization).toBe('Bearer team-preview');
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
    expect(route.request().headers().authorization).toBe('Bearer team-preview');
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
  await expect(page.getByRole('heading', { name: 'Clue 1' })).toBeVisible();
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
  await expect(page.getByRole('heading', { name: 'Clue 2' })).toBeVisible();
  await answer.fill('correct');
  await submit.click();
  await expect(page).toHaveURL(/#\/round-2$/);
  await expect(page.getByRole('heading', { name: 'Atlas · Finance' })).toBeVisible();
  await expect(page.getByText('Atlas sells to local stores.')).toBeVisible();
  await page.getByLabel('Your response').fill('Switch to a backup supplier.');
  await page.getByRole('button', { name: 'Submit response' }).click();
  await expect(page.getByText('Submitted responses')).toBeVisible();
  await page.getByRole('button', { name: 'Business Growth' }).click();
  await expect(page.getByText('7.75')).toBeVisible();
  expect(submissions).toBe(1);
  roundTwoEnded = true;
  await expect(page).toHaveURL(/#\/invest$/, { timeout: 10000 });
  await expect(page.getByRole('heading', { name: 'Atlas', exact: true })).toBeVisible();
  await expect(page.locator('.wallet__big')).toHaveText('3EC');
});
