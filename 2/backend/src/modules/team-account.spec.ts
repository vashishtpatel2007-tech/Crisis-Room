import { ConflictException, ForbiddenException } from '@nestjs/common';
import { CoreService } from './core.service';

function setup(role: 'TEAM' | 'ORGANIZER', error?: { code: string; message: string }) {
  const core = new CoreService();
  const createUser = jest.fn().mockResolvedValue({
    data: { user: error ? null : { email: 'atlas@example.invalid' } }, error,
  });
  const maybeSingle = jest.fn().mockResolvedValue({ data: { id: 'atlas', name: 'Atlas' }, error: null });
  const query = { select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(),
    is: jest.fn().mockReturnThis(), maybeSingle };
  jest.spyOn(core, 'identity').mockResolvedValue({
    profile: { id: 'user-operator', team_id: null, role },
  } as Awaited<ReturnType<CoreService['identity']>>);
  jest.spyOn(core, 'serviceClient').mockReturnValue({
    from: () => query, auth: { admin: { createUser } },
  } as unknown as ReturnType<CoreService['serviceClient']>);
  return { core, createUser };
}

const input = { teamId: 'atlas', email: 'Atlas@example.invalid', password: 'test-password-only' };

it('creates an organizer-provisioned team account without returning its password', async () => {
  const { core, createUser } = setup('ORGANIZER');
  await expect(core.provisionTeamAccount('organizer-session', input)).resolves.toEqual({
    teamId: 'atlas', teamName: 'Atlas', email: 'atlas@example.invalid',
  });
  expect(createUser).toHaveBeenCalledWith({
    email: 'atlas@example.invalid', password: input.password, email_confirm: true,
    app_metadata: { crisis_team_id: 'atlas', crisis_organizer_id: 'user-operator' },
  });
});

it('rejects a participant before calling the Auth Admin API', async () => {
  const { core, createUser } = setup('TEAM');
  await expect(core.provisionTeamAccount('team-session', input)).rejects.toBeInstanceOf(ForbiddenException);
  expect(createUser).not.toHaveBeenCalled();
});

it('reports a duplicate account without changing it', async () => {
  const { core } = setup('ORGANIZER', { code: 'email_exists', message: 'Email already exists' });
  await expect(core.provisionTeamAccount('organizer-session', input)).rejects.toBeInstanceOf(ConflictException);
});
