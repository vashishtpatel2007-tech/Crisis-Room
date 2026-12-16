import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { CoreController } from './core.controller';
import { CoreService } from './core.service';

function setup(role = 'ORGANIZER') {
  const core = new CoreService();
  jest.spyOn(core, 'identity').mockResolvedValue({ profile: { role } } as Awaited<ReturnType<CoreService['identity']>>);
  const tables: Record<string, object[]> = {
    teams: [{ id: 'a', name: 'Atlas', domain_id: 'x' }, { id: 'b', name: 'Beacon', domain_id: null }],
    profiles: [{ id: '1', team_id: 'a' }, { id: '2', team_id: 'b' }],
    team_members: [{ user_id: '1', team_id: 'a' }, { user_id: '2', team_id: 'a' }],
    domains: [{ id: 'x' }],
    business_contexts: [
      { team_id: 'a', background: 'private', updates: ['update'], case_studies: ['case'] },
      { team_id: 'b', background: 'private', updates: [' '], case_studies: ['case'] },
    ],
  };
  const from = jest.fn((name: string) => ({
    select() { return this; }, is() { return this; }, eq() { return this; }, order() { return this; },
    data: tables[name], error: null,
  }));
  jest.spyOn(core, 'serviceClient').mockReturnValue({ from } as unknown as ReturnType<CoreService['serviceClient']>);
  return { core, from, tables };
}

it('reports incomplete teams without disclosing profile or business data', async () => {
  const { core } = setup();
  expect(await core.huntSetup('organizer')).toEqual({
    count: 2, missingLogin: ['Beacon'], missingDomain: ['Beacon'], missingContext: ['Beacon'],
    aiConfigured: expect.any(Boolean),
  });
});

it('keeps the setup report private', async () => {
  const { core, from } = setup('TEAM');
  await expect(core.huntSetup('team')).rejects.toBeInstanceOf(ForbiddenException);
  expect(from).not.toHaveBeenCalled();
});

it('prevents starting the hunt with an empty roster through the event API', async () => {
  const { core, tables } = setup();
  tables.teams = [];
  const hunt = jest.spyOn(core, 'hunt');
  const api = new CoreController(core, null!, null!);
  await expect(api.huntAdmin({ headers: { authorization: 'Bearer organizer' } }, { action: 'start' }))
    .rejects.toBeInstanceOf(BadRequestException);
  expect(hunt).not.toHaveBeenCalled();
});

it('checks the session team and serves the next clue with the answer result', async () => {
  const { core } = setup('TEAM');
  const api = new CoreController(core, null!, { huntChanged: jest.fn() } as any);
  const req = { headers: { authorization: 'Bearer session' } };
  const hunt = jest.spyOn(core, 'hunt').mockResolvedValueOnce({ position: 1 })
    .mockResolvedValueOnce({ correct: true }).mockResolvedValueOnce({ status: 'LIVE', position: 2 });
  await expect(api.answerClue(req, { teamId: 'another-team', answer: 'fixture' })).rejects.toBeInstanceOf(ForbiddenException);
  expect(hunt).not.toHaveBeenCalled();
  await expect(api.answerClue(req, { answer: 'fixture' })).resolves.toEqual({ correct: true, position: 2, status: 'LIVE' });
  expect(hunt).toHaveBeenCalledWith('session', 'submit', { p_position: 1, p_answer: 'fixture', p_key: expect.any(String) });
});

it('requires one download per clue', async () => {
  const { core } = setup();
  for (const clue of [{}, { resourceKey: 'a', resourceUrl: 'https://example.invalid/file' }]) {
    await expect(core.checkHuntResources('configure', [clue])).rejects.toBeInstanceOf(BadRequestException);
  }
});
