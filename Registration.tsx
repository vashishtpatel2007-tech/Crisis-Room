import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from './EventSession';
import { Notice } from './ui';

type RegisteredTeam = { id: string; name: string; position: number };
type RegistrationStatus = { open: boolean; teams: RegisteredTeam[] };
type Edit = { teamId: string; action: 'rename' | 'password' };

export function Registration({ token }: { token: string }) {
  const [status, setStatus] = useState<RegistrationStatus>();
  const [saving, setSaving] = useState(false);
  const [edit, setEdit] = useState<Edit>();
  const [receipt, setReceipt] = useState('');
  const [problem, setProblem] = useState('');
  const [loadError, setLoadError] = useState('');
  const latest = useRef(0);
  const mutation = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    const id = ++latest.current;
    try {
      const next = await api<RegistrationStatus>('admin/registration', token);
      if (id !== latest.current) return;
      setStatus(next);
      setEdit(current => next.open && next.teams.some(team => team.id === current?.teamId) ? current : undefined);
      setLoadError('');
    } catch (error) {
      if (id === latest.current) setLoadError((error as Error).message);
    }
  }, [token]);

  useEffect(() => {
    let stopped = false;
    let timer: number;
    async function poll() {
      if (!mutation.current) await refresh();
      if (!stopped) timer = window.setTimeout(poll, 2500);
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); latest.current++; };
  }, [refresh]);

  async function save(path: string, body: object, onSuccess: (name: string) => string) {
    if (mutation.current || !status?.open || loadError) return;
    mutation.current = true;
    setSaving(true);
    setReceipt('');
    setProblem('');
    try {
      const result = await api<{ name: string }>(path, token, body);
      setReceipt(onSuccess(result.name));
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      await refresh();
      mutation.current = false;
      setSaving(false);
    }
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    await save('admin/registration', {
      name: String(fields.get('teamName')).trim(),
      password: fields.get('password'),
    }, name => {
      form.reset();
      return `${name} is registered and can sign in.`;
    });
    nameInput.current?.focus();
  }

  function change(event: FormEvent<HTMLFormElement>, team: RegisteredTeam, action: Edit['action']) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const body = action === 'rename' ? { name: String(fields.get('newName')).trim() }
      : { password: fields.get('newPassword') };
    void save(`admin/registration/${team.id}/${action}`, body, name => {
      setEdit(undefined);
      return action === 'rename' ? `${name} is the team's new sign-in name.` : `Password updated for ${name}.`;
    });
  }

  function remove(team: RegisteredTeam) {
    if (!window.confirm(`Delete ${team.name} and remove its sign-in access?`)) return;
    void save(`admin/registration/${team.id}/delete`, {}, name => `${name} was removed from registration.`);
  }

  const controlsDisabled = saving || !!loadError;

  return <section className="panel" aria-labelledby="registration-heading">
    <div className="panel__head">
      <h2 id="registration-heading" className="panel__title">Registration</h2>
      {status && <p className="registration-count" role="status"><strong>{status.teams.length}</strong> registered</p>}
    </div>
    {loadError && <Notice kind="err">{loadError}</Notice>}
    {problem && <Notice kind="err">{problem}</Notice>}
    {receipt && <Notice kind="ok">{receipt}</Notice>}
    {!status && !loadError && <p role="status">Loading registration…</p>}
    {status?.open === false && <p role="status">Registration is closed. The roster is locked after Round 1 starts.</p>}
    <div className={status?.open ? 'registration-layout' : undefined}>
      {status?.open && <form onSubmit={register}>
        <h3>Add a team</h3>
        <p>Teams sign in with the name and password you enter here.</p>
        <label className="field">Team name
          <input ref={nameInput} className="input" name="teamName" autoComplete="off" maxLength={100} required />
        </label>
        <label className="field">Team password
          <input className="input" name="password" type="password" autoComplete="new-password" minLength={6} maxLength={72} required />
        </label>
        <button className="btn btn--primary" disabled={controlsDisabled}>Register team</button>
      </form>}
      {status && <section aria-labelledby="registered-team-list">
        <h3 id="registered-team-list">Registration order</h3>
        {status.teams.length ? <ol className="registration-roster">
          {status.teams.map(team => <li className="registration-team" key={team.id}>
            <div className="registration-team__summary">
              <span className="registration-team__position">#{team.position}</span>
              <div className="registration-team__name"><strong>{team.name}</strong><small>Sign-in name</small></div>
            </div>
            {status.open && <div className="row registration-team__actions">
              <button className="btn btn--ghost" type="button" disabled={controlsDisabled} aria-label={`Edit ${team.name}`}
                onClick={() => { setProblem(''); setEdit({ teamId: team.id, action: 'rename' }); }}>Edit</button>
              <button className="btn btn--ghost" type="button" disabled={controlsDisabled} aria-label={`Reset password for ${team.name}`}
                onClick={() => { setProblem(''); setEdit({ teamId: team.id, action: 'password' }); }}>Reset password</button>
              <button className="btn btn--danger" type="button" disabled={controlsDisabled} aria-label={`Delete ${team.name}`}
                onClick={() => remove(team)}>Delete</button>
            </div>}
            {status.open && edit?.teamId === team.id && <form className="registration-team__edit" key={edit.action}
              onSubmit={event => change(event, team, edit.action)}>
              {edit.action === 'rename' ? <label className="field">New team name
                <input className="input" name="newName" autoComplete="off" defaultValue={team.name} maxLength={100} required />
              </label> : <label className="field">New password
                <input className="input" name="newPassword" type="password" autoComplete="new-password" minLength={6} maxLength={72} required />
              </label>}
              <div className="row">
                <button className="btn btn--primary" disabled={controlsDisabled}>{edit.action === 'rename' ? 'Save name' : 'Save password'}</button>
                <button className="btn btn--ghost" type="button" disabled={saving} onClick={() => setEdit(undefined)}>Cancel</button>
              </div>
            </form>}
          </li>)}
        </ol> : <p className="dim">No on-site registrations yet.</p>}
      </section>}
    </div>
  </section>;
}
