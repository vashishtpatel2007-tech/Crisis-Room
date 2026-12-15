import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { CoreService } from './core.service';

function setup(role: 'TEAM' | 'ORGANIZER', key: string | null) {
  const core = new CoreService();
  const rpc = jest.fn().mockResolvedValue({ data: key, error: null });
  const createSignedUrl = jest.fn().mockResolvedValue({
    data: { signedUrl: 'https://storage.example.invalid/signed-download' }, error: null,
  });
  const from = jest.fn().mockReturnValue({ createSignedUrl });
  jest.spyOn(core, 'identity').mockResolvedValue({
    profile: { id: 'user-atlas', team_id: 'team-atlas', role },
  } as Awaited<ReturnType<CoreService['identity']>>);
  jest.spyOn(core, 'serviceClient').mockReturnValue({ rpc, storage: { from } } as unknown as ReturnType<CoreService['serviceClient']>);
  return { core, rpc, from, createSignedUrl };
}

it('signs only the current clue object for the team derived from the session', async () => {
  const { core, rpc, from, createSignedUrl } = setup('TEAM', 'clues/one.zip');
  await expect(core.huntResource('team-session', 1)).resolves.toEqual({
    url: 'https://storage.example.invalid/signed-download',
  });
  expect(rpc).toHaveBeenCalledWith('hunt_resource_key', { p_team: 'team-atlas', p_position: 1 });
  expect(from).toHaveBeenCalledWith('crisis-round1-resources');
  expect(createSignedUrl).toHaveBeenCalledWith('clues/one.zip', 60, { download: true });
});

it('does not sign a resource outside the current clue', async () => {
  const { core, from } = setup('TEAM', null);
  await expect(core.huntResource('team-session', 2)).rejects.toBeInstanceOf(NotFoundException);
  expect(from).not.toHaveBeenCalled();
});

it('requires a participant account', async () => {
  const { core, rpc } = setup('ORGANIZER', 'clues/one.zip');
  await expect(core.huntResource('organizer-session', 1)).rejects.toBeInstanceOf(ForbiddenException);
  expect(rpc).not.toHaveBeenCalled();
});
