import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';

const origin = 'http://127.0.0.1:' + (process.env.EVENT_PORT || '8020');
const browser = await chromium.launch();
async function api(path, { token, body, status = 200 } = {}) {
  const res = await fetch(origin + '/api/round2/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: body && JSON.stringify(body),
  });
  assert.equal(res.status, status, path + ': ' + await res.clone().text());
  return res.json();
}
const login = (loginId, password, status = 200) => api('auth/session', { body: { loginId, password }, status });

try {
  const admin = await browser.newPage();
  for (const route of ['round-1', 'round-2', 'round-3', 'admin']) {
    await admin.goto(origin + '/#/' + route);
    await expect(admin.getByLabel('Username')).toBeVisible();
    await expect(admin.getByRole('link', { name: 'Leaderboard', exact: true })).toBeVisible();
  }
  await login('vasp', 'invalid', 401);
  const { accessToken: host } = await login('vasp', 'vasp');
  for (let i = 1; i <= 5; i++) {
    await api('admin/registration', { token: host, body: { name: 'p'+i, password: 'test-bmsit' } });
  }
  const participants = await Promise.all(Array.from({ length: 5 }, (_, i) => login('p' + (i + 1), 'test-bmsit')));
  assert.equal(new Set(participants.map(({ profile }) => profile.team_id)).size, 5);
  let { accessToken: team } = participants[0];
  await api('admin/reset', { token: team, body: { confirmation: 'RESET' }, status: 403 });
  assert.equal((await api('hunt/setup', { token: host })).count, 5);
  await admin.getByLabel('Username').fill('vasp');
  await admin.getByLabel('Password').fill('vasp');
  await admin.getByRole('button', { name: 'Sign in', exact: true }).click();
  const reset = admin.getByRole('button', { name: 'Delete participants and reset event' });
  await expect(reset).toBeVisible();

  if (process.argv.includes('--run')) {
    await admin.getByRole('button', {name:'Registration', exact:true}).click();
    const registration = admin.getByRole('region', {name:'Registration', exact:true});
    await expect(registration.getByRole('status').filter({hasText:'5 registered'})).toBeVisible();
    await registration.getByLabel('Team name', {exact:true}).fill('Arrival Six');
    await registration.getByLabel('Team password').fill('temp-secret');
    await registration.getByRole('button', {name:'Register team'}).click();
    await expect(registration.getByRole('status').filter({hasText:'6 registered'})).toBeVisible();
    const {accessToken: arrivalToken, profile: arrival} = await login('Arrival Six', 'temp-secret');
    await api(`admin/registration/${arrival.team_id}/delete`, {token: arrivalToken, body:{}, status:403});
    await registration.getByRole('button', {name:'Edit Arrival Six'}).click();
    await registration.getByLabel('New team name').fill('New Arrival');
    await registration.getByRole('button', {name:'Save name'}).click();
    await expect(registration.getByRole('button', {name:'Edit New Arrival'})).toBeVisible();
    await login('Arrival Six', 'temp-secret', 401);
    assert.equal((await login('New Arrival', 'temp-secret')).profile.team_id, arrival.team_id);
    const roster = await api('admin/registration', {token: host});
    assert.equal(roster.teams.at(-1).name, 'New Arrival');
    assert.ok(!JSON.stringify(roster).includes('temp-secret'));
    await registration.getByRole('button', {name:'Reset password for New Arrival'}).click();
    await registration.getByLabel('New password').fill('replacement-secret');
    await registration.getByRole('button', {name:'Save password'}).click();
    await expect(registration.getByText('Password updated for New Arrival.')).toBeVisible();
    await login('New Arrival', 'temp-secret', 401);
    await login('New Arrival', 'replacement-secret');
    await admin.getByRole('button', {name:/Round 1 · Operation Blackout/}).click();
    await api('auth/presence', { token: arrivalToken, body:{tabId:randomUUID()} });
    const waitingRoom = admin.getByRole('complementary', { name: 'Waiting room' });
    await expect(waitingRoom.getByText('New Arrival', {exact:true})).toBeVisible();
    // A second organizer can delete a team and the first dashboard updates on its own.
    await api(`admin/registration/${arrival.team_id}/delete`, {token: host, body:{}});
    await expect(waitingRoom.getByText('New Arrival', {exact:true})).toHaveCount(0);
    await admin.getByRole('button', {name:'Registration', exact:true}).click();
    await expect(registration.getByRole('status').filter({hasText:'5 registered'})).toBeVisible();
    await login('New Arrival', 'replacement-secret', 401);
    await api('auth/profile', {token: arrivalToken, status:401});
    admin.once('dialog', dialog => dialog.dismiss());
    await registration.getByRole('button', {name:'Delete p5', exact:true}).click();
    await expect(registration.getByRole('button', {name:'Delete p5', exact:true})).toBeVisible();

    await api('admin/registration', {token: host, body:{name:'New Arrival', password:'new-test-password'}});
    await expect(registration.getByRole('status').filter({hasText:'6 registered'})).toBeVisible();
    admin.once('dialog', dialog => dialog.accept());
    await registration.getByRole('button', {name:'Delete New Arrival', exact:true}).click();
    await expect(registration.getByRole('status').filter({hasText:'5 registered'})).toBeVisible();
    await login('New Arrival', 'new-test-password', 401);

    const projector = await browser.newPage();
    await projector.goto(origin + '/leaderboard');
    const board = n => projector.getByRole('region', {name: new RegExp('Round 0' + n)});
    const rows = n => board(n).locator('.scoreboard-team');
    const organizers = n => admin.getByRole('button', {name: new RegExp('^Round ' + n + ' ·')});
    await expect(board(1).getByText('Standings are hidden.')).toBeVisible();
    await expect(rows(1)).toHaveCount(0);
    await expect(board(2)).toHaveCount(0);
    await expect(board(3)).toHaveCount(0);

    // All tabs share Chromium's connection pool. Three projectors previously blocked other requests.
    const shared = await browser.newContext();
    try {
      const projectors = await Promise.all(Array.from({ length: 3 }, () => shared.newPage()));
      await Promise.all(projectors.map(async screen => {
        await screen.goto(origin + '/leaderboard', { waitUntil: 'domcontentloaded' });
        await expect(screen.getByText('Standings are hidden.')).toBeVisible();
      }));
      const routes = await Promise.all(['admin', 'round-1', 'round-2', 'round-3'].map(async route => {
        const screen = await shared.newPage();
        await screen.goto(origin + '/#/' + route, { waitUntil: 'domcontentloaded' });
        await expect(screen.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        return screen;
      }));
      for (const screen of routes) {
        assert.equal(await screen.evaluate(async () => (
          await fetch('/api/round2/event/progress', { cache:'no-store', signal:AbortSignal.timeout(2500) })
        ).status), 200);
      }
    } finally {
      await shared.close();
    }

    await api('admin/domains', {token: host, body: {name: 'Finance'}});
    await api('admin/domains', {token: host, body: {name: 'Operations'}});
    const overview = await api('admin/overview', {token: host});
    const finance = overview.domains.find(domain => domain.name === 'Finance');
    assert.ok(finance);
    await api('admin/teams', {token: host, body: {
      name: 'p1', domainId: finance.id, background: 'A retailer.', updates: 'Sales rose.', caseStudy: 'Costs rose.',
    }});
    const operations = overview.domains.find(domain => domain.name === 'Operations');
    await api('admin/teams', {token: host, body: {
      name: 'p2', domainId: operations.id, background: 'A wholesaler.', updates: 'Sales rose.', caseStudy: 'Costs rose.',
    }});
    await organizers(1).click();
    await admin.getByRole('button', { name:'Display Round 1 standings' }).click();
    await expect(rows(1)).toHaveText(['p1','p2','p3','p4','p5']);
    await expect(board(1).locator('li[data-rank]')).toHaveCount(0);

    await api('hunt/admin', { token: host, body: { action: 'configure', clues: [{
      question: 'Sample?', answer: 'Pune', resourceUrl: origin + '/sample-log.txt',
    }, {
      question: 'Second sample?', answer: 'Delhi', resourceUrl: origin + '/sample-log.txt',
    }] } });
    const teamScreen = await browser.newPage();
    await teamScreen.goto(origin + '/#/round-1');
    await teamScreen.getByLabel('Username').fill('p3');
    await teamScreen.getByLabel('Password').fill('test-bmsit');
    await teamScreen.getByRole('button', {name:'Sign in', exact:true}).click();
    await expect(teamScreen.getByText('Waiting for the organizer to open the treasure hunt.')).toBeVisible();
    await admin.getByLabel('Seconds', {exact:true}).fill('15');
    admin.once('dialog', dialog => dialog.accept());
    await admin.getByRole('button', {name:'Start Round 1', exact:true}).click();
    await expect(admin.getByRole('timer')).toBeVisible();
    await expect(teamScreen.getByRole('timer')).toBeVisible();
    const readTimer = async screen => {
      const text = await screen.getByRole('timer').locator('strong').textContent();
      const [minutes, seconds] = text.split(':').map(Number);
      return minutes * 60 + seconds;
    };
    assert.ok(Math.abs(await readTimer(admin) - await readTimer(teamScreen)) <= 2);
    await expect(teamScreen.getByLabel('Your answer')).toBeVisible();
    assert.equal((await api('hunt/current', { token: team })).status, 'LIVE');
    await api('hunt/submit', {token: team, body: {position: 1}, status: 422});
    await expect(board(1).getByText('In progress').first()).toBeVisible();
    await new Promise(resolve => setTimeout(resolve, 350));
    await api('hunt/submit', {token: team, body: {position: 1, answer: 'Pune', submissionKey: randomUUID()}});
    await expect(board(1).locator('li[data-rank="1"]')).toContainText('p1');
    let secondTeam = participants[1].accessToken;
    await api('hunt/current', {token: secondTeam});
    await api('hunt/submit', {token: secondTeam, body: {position: 1, answer: 'Pune', submissionKey: randomUUID()}});
    await expect(rows(1)).toHaveText(['p2','p1','p3','p4','p5']);
    await expect(board(1).locator('li[data-rank="1"]')).toContainText('p2');
    await expect(board(1).locator('li[data-rank="1"]')).toContainText('1 / 2 solved');
    await api('hunt/current', {token:team});
    await api('hunt/submit', {token:team, body:{position:2,answer:'Delhi',submissionKey:randomUUID()}});
    await expect(rows(1)).toHaveText(['p1','p2','p3','p4','p5']);
    await expect(board(1).locator('li[data-rank="1"]')).toContainText('2 / 2 solved');
    const qualifications = admin.getByRole('region', {name:'Round 1 leaderboard'});
    await expect(qualifications.getByRole('button', {name:'Proceed to Round 2'})).toBeVisible({timeout:20000});
    await expect(teamScreen.getByText('Round 1 has closed.', {exact:false})).toBeVisible();
    assert.equal((await api('event/progress')).roundTwoStatus,'DRAFT');
    await api('hunt/submit', {token:participants[2].accessToken, body: {
      position:1, answer:'Pune', submissionKey:randomUUID(),
    }, status:400});
    await expect(qualifications.getByRole('checkbox').first()).toHaveAccessibleName('Advance p1');
    await qualifications.getByRole('checkbox', {name:'Advance p2'}).check();
    await qualifications.getByRole('checkbox', {name:'Advance p1'}).check();
    admin.once('dialog', dialog => dialog.accept());
    await qualifications.getByRole('button', {name:'Proceed to Round 2'}).click();
    await expect(teamScreen).toHaveURL(/#\/round-2$/);
    await expect(teamScreen.getByRole('button', {name:'Sign in', exact:true})).toBeVisible();
    await teamScreen.getByLabel('Username').fill('p3');
    await teamScreen.getByLabel('Password').fill('test-bmsit');
    await teamScreen.getByRole('button', {name:'Sign in', exact:true}).click();
    await expect(teamScreen.getByText('This team did not advance to Round 2')).toBeVisible();
    await api('team/state', {token:team, status:401});
    await api('team/state', {token:secondTeam, status:401});
    assert.equal((await api('event/progress')).roundTwoStatus, 'LIVE');
    await expect(board(2)).toBeVisible();
    await expect(board(1)).toHaveCount(0);
    await expect(board(3)).toHaveCount(0);
    team = (await login('p1','test-bmsit')).accessToken;
    secondTeam = (await login('p2','test-bmsit')).accessToken;
    const financeScreen = await browser.newPage();
    const operationsScreen = await browser.newPage();
    for (const [screen, name] of [[financeScreen,'p1'],[operationsScreen,'p2']]) {
      await screen.goto(origin + '/#/round-2');
      await screen.getByLabel('Username').fill(name);
      await screen.getByLabel('Password').fill('test-bmsit');
      await screen.getByRole('button',{name:'Sign in',exact:true}).click();
    }
    await expect(financeScreen.getByText('A retailer.')).toBeVisible();
    await expect(operationsScreen.getByText('A wholesaler.')).toBeVisible();
    await expect(operationsScreen.getByText('A retailer.')).toHaveCount(0);
    await expect(financeScreen.getByRole('heading',{name:'Business Growth'})).toBeVisible();
    await expect(financeScreen.getByText('Business milestones completed')).toBeVisible();

    const advancingRoster = admin.getByRole('complementary', {name:'Advancing teams'});
    await expect(advancingRoster.getByLabel('Domain for p3')).toHaveCount(0);
    await expect(admin.locator('.r2-domain-card')).toHaveCount(3);
    await admin.locator('summary').filter({hasText:'Domain 3'}).click();
    const third = admin.getByRole('region',{name:'Domain 3',exact:true});
    await third.getByLabel('Domain name').fill('Marketing');
    await third.getByRole('button',{name:'Save name'}).click();
    const marketing = admin.getByRole('region',{name:'Marketing',exact:true});
    await expect(marketing).toBeVisible();
    await advancingRoster.getByRole('listitem').filter({has:admin.getByText('p2',{exact:true})})
      .dragTo(admin.locator('summary').filter({hasText:'Marketing'}), {sourcePosition:{x:12,y:12}});
    await expect(marketing.getByText('p2 · 0 XP',{exact:true})).toBeVisible();
    await expect(operationsScreen.getByRole('heading',{name:'p2 · Marketing'})).toBeVisible();
    await expect(operationsScreen.getByText('A wholesaler.')).toBeVisible();
    await advancingRoster.getByLabel('Domain for p2').selectOption(operations.id);
    await expect(operationsScreen.getByRole('heading',{name:'p2 · Operations'})).toBeVisible();
    await api('admin/domain-board',{token:host,body:{action:'assign',slot:3,teamId:participants[2].profile.team_id},status:400});
    await admin.locator('summary').filter({hasText:'Finance'}).click();
    const financeControls = admin.getByRole('region',{name:'Finance',exact:true});
    await financeControls.getByLabel('Crisis title').fill('Cash shortfall');
    await financeControls.getByLabel('Opening question').fill('How will you protect cash flow?');
    await financeControls.getByRole('button',{name:'Trigger Crisis'}).click();
    await expect(financeScreen.getByRole('heading',{name:'Cash shortfall'})).toBeVisible();
    const alert = financeScreen.getByRole('complementary',{name:'Crisis notification'});
    await expect(alert.getByText('Cash shortfall')).toBeVisible();
    await expect(operationsScreen.getByRole('complementary',{name:'Crisis notification'})).toHaveCount(0);
    await alert.getByRole('button',{name:'Open crisis'}).click();
    await expect(financeScreen.getByLabel('Your response')).toBeFocused();
    await expect(alert).toHaveCount(0);
    await expect(operationsScreen.getByRole('heading',{name:'Cash shortfall'})).toHaveCount(0);
    const question = (await api('team/state', {token: team})).questions[0].question;
    assert.ok(question.id);
    const other = await api('team/state', {token: secondTeam});
    assert.deepEqual(other.questions, []);
    await expect(rows(2)).toHaveCount(0);
    await organizers(2).click();
    await admin.getByRole('button', { name:'Display Round 2 standings' }).click();
    await expect(rows(2)).toHaveText(['p1','p2']);
    await api('admin/questions', {token: host, body: {
      title: 'Vendor failure', body:'How will you replace the vendor?', scope: 'domain:' + operations.id,
    }});
    const secondQuestion = (await api('team/state', {token: secondTeam})).questions[0].question;
    await api('team/answers', {token: secondTeam, body: {
      questionId:secondQuestion.id, body:'Qualify backup suppliers.', idempotencyKey:randomUUID(),
    }});
    await expect(rows(2).first()).toHaveText('p2');
    await expect(board(2).locator('.scoreboard-score').first()).toHaveText('8 XP');
    await api('team/answers', {token: team, body: {questionId: question.id}, status: 422});
    const answer = {questionId: question.id, body: 'Defer capital spending.', idempotencyKey: randomUUID()};
    const receipt = await api('team/answers', {token: team, body: answer});
    assert.equal((await api('team/answers', {token: team, body: answer})).answerId, receipt.answerId);
    const evaluated = (await api('admin/overview', {token: host})).evaluations.find(row => row.id === receipt.answerId);
    assert.equal(evaluated.score.xp, 8);
    await expect(financeScreen.getByRole('heading',{name:'Rehearsal follow-up 2'})).toHaveCount(0);
    await financeControls.getByRole('button',{name:'Push Next Question'}).click();
    await expect(financeScreen.getByRole('heading',{name:'Rehearsal follow-up 2'})).toBeVisible();
    await expect(alert.getByText('Rehearsal follow-up 2')).toBeVisible();
    await alert.getByRole('button',{name:'Dismiss crisis alert'}).click();
    await expect(alert).toHaveCount(0);
    await expect(financeScreen.getByText(/Defer capital spending/, {exact:false}).first()).toBeVisible();
    await expect(operationsScreen.getByRole('heading',{name:'Rehearsal follow-up 2'})).toHaveCount(0);
    await financeScreen.getByLabel('Your response').fill('Phase in supplier payments.');
    await financeScreen.getByRole('button',{name:'Submit response'}).click();
    await expect(board(2).locator('.scoreboard-score').first()).toHaveText('16 XP');
    await financeControls.getByRole('button',{name:'Push Next Question'}).click();
    await expect(financeScreen.getByRole('heading',{name:'Rehearsal follow-up 3'})).toBeVisible();
    await expect(financeScreen.getByText(/Phase in supplier payments/, {exact:false}).first()).toBeVisible();
    await expect(rows(2)).toHaveText(['p1','p2']);
    await api('admin/round/end', { token: host, body: {} });
    await expect.poll(async () => (await api('event/progress')).roundThreeReady).toBe(true);
    const wallet = await fetch(origin + '/api/round/team-from-round2', {
      method: 'POST', headers: { Authorization: 'Bearer ' + team },
    });
    assert.equal(wallet.status, 200);
    const { teamToken } = await wallet.json();
    const budget = await fetch(origin + '/api/budget', {headers: {Authorization: 'Bearer ' + teamToken}});
    assert.equal(budget.status, 200);
    assert.equal((await budget.json()).round2Xp, 16);
    await expect(board(3)).toBeVisible();
    await expect(board(2)).toHaveCount(0);
    await expect(rows(3)).toHaveCount(0);
    await organizers(3).click();
    await admin.getByRole('button', {name:'Display Round 3 standings'}).click();
    await expect(rows(3)).toHaveText(['p1','p2']);
    const bidTarget = participants[1].profile.team_id;
    const round3Post = (path, body, token = 'r2.' + host) => fetch(origin + '/api/' + path, {
      method:'POST', headers:{Authorization:'Bearer '+token, 'Content-Type':'application/json'},
      body:JSON.stringify(body),
    });
    assert.equal((await round3Post('admin/pitch', {teamId:bidTarget})).status, 200);
    const pitchVersion = (await fetch(origin + '/api/round/state').then(r => r.json())).pitch.version;
    const acceptedBid = await round3Post('bids', {targetTeamId:bidTarget, pitchVersion, amount:1}, teamToken);
    assert.equal(acceptedBid.status, 201);
    await expect(rows(3).first()).toHaveText('p2');
    const accepted = await acceptedBid.json();
    assert.equal((await round3Post(`admin/bids/${accepted.bidId}/void`, {})).status, 200);
    await expect(rows(3).first()).toHaveText('p1');
    await admin.getByRole('button', {name:'Hide Round 3 standings'}).click();
    await expect(rows(3)).toHaveCount(0);
    await expect(board(3).getByText('Standings are hidden.')).toBeVisible();
    await organizers(1).click();
    await admin.getByRole('button', {name:'Hide Round 1 standings'}).click();
    await expect(rows(1)).toHaveCount(0);
    await organizers(2).click();
    await admin.getByRole('button', {name:'Hide Round 2 standings'}).click();
    await expect(rows(2)).toHaveCount(0);
    admin.once('dialog', dialog => dialog.dismiss());
    await reset.click();
    assert.equal((await api('hunt/setup', { token: host })).count, 2);
    admin.once('dialog', dialog => dialog.accept());
    await Promise.all([admin.waitForEvent('load'), reset.click()]);
    await expect(reset).toBeVisible();
    await login('p1', 'test-bmsit', 401);
    await api('auth/profile', { token: team, status: 401 });
    const staleBudget = await fetch(origin + '/api/budget', {
      headers: { Authorization: 'Bearer ' + teamToken },
    });
    assert.equal(staleBudget.status, 401);
    const { accessToken } = await login('vasp', 'vasp');
    assert.equal((await api('hunt/setup', { token: accessToken })).count, 0);
    assert.deepEqual(await api('event/progress'), {
      huntStatus: 'DRAFT', roundTwoStatus: 'DRAFT', roundThreeReady: false,
    });
  }
  console.log('Login and leaderboard checks passed' + (process.argv.includes('--run') ? ', including full event reset' : ''));
} finally {
  await browser.close();
}
