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
  const rpc = jest.fn().mockResolvedValue({ data: null, error: null });
  jest.spyOn(core, 'serviceClient').mockReturnValue({
    rpc, from: () => query, auth: { admin: { createUser } },
  } as unknown as ReturnType<CoreService['serviceClient']>);
  return { core, createUser, rpc };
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

it('maps a team code to the same Auth identity for provisioning and sign-in', async () => {
  const { core, createUser } = setup('ORGANIZER');
  await core.provisionTeamAccount('organizer-session', { ...input, email: 'ATLAS-07' });
  const signInWithPassword = jest.fn().mockResolvedValue({ data: {}, error: {} });
  jest.spyOn(core as any, 'authClient').mockReturnValue({ auth: { signInWithPassword } });
  await expect(core.login(' atlas-07 ', input.password)).rejects.toThrow('Invalid login credentials');
  expect(signInWithPassword).toHaveBeenCalledWith({ email: createUser.mock.calls[0][0].email, password: input.password });
});

it('signs in with the current registration name and its existing Auth account', async () => {
  const { core, rpc } = setup('TEAM');
  const email = 'team-' + 'a'.repeat(32) + '@teams.crisisroom.invalid';
  rpc.mockResolvedValue({ data: email, error: null });
  const signInWithPassword = jest.fn().mockResolvedValue({ data: {}, error: {} });
  jest.spyOn(core as any, 'authClient').mockReturnValue({ auth: { signInWithPassword } });
  await expect(core.login(' New Name ', input.password)).rejects.toThrow('Invalid login credentials');
  expect(rpc).toHaveBeenCalledWith('event_registration_login', { p_name: 'New Name' });
  expect(signInWithPassword).toHaveBeenCalledWith({ email, password: input.password });
  signInWithPassword.mockClear();
  await expect(core.login(email, input.password)).rejects.toThrow('Invalid login credentials');
  expect(signInWithPassword).not.toHaveBeenCalled();
});
