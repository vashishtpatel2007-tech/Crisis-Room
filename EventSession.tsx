import { useCallback, useState, type FormEvent } from 'react';
import { Notice } from './ui';
import { ADMIN_TOKEN, TEAM_TOKEN } from './3/frontend/src/lib/session';

const SESSION = 'crisis.round2.session';
const LINKED_ROUND_THREE_TEAM = 'crisis.linkedRound3Team';
type Profile = { role: 'TEAM' | 'ORGANIZER'; team_id: string | null };
export type Session = { accessToken: string; profile: Profile };

export class RequestFailure extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function request<T>(path: string, token?: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(40000),
    cache: 'no-store',
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    const detail = data?.message ?? data?.detail;
    throw new RequestFailure(Array.isArray(detail) ? detail.join(', ') : (typeof detail === 'string' ? detail : 'Round 2 service is unavailable'), response.status);
  }
  return data as T;
}

export function api<T>(path: string, token?: string, body?: unknown) {
  return request<T>(`/api/round2/${path}`, token, body);
}

export async function linkRoundThreeTeam(accessToken: string) {
  const linked = await request<{ teamToken: string }>('/api/round/team-from-round2', accessToken, {});
  sessionStorage.setItem(TEAM_TOKEN, linked.teamToken);
  sessionStorage.setItem(LINKED_ROUND_THREE_TEAM, 'true');
  return linked.teamToken;
}

function cachedSession(): Session | null {
  try { return JSON.parse(sessionStorage.getItem(SESSION) ?? 'null') as Session | null; }
  catch { return null; }
}

export function useEventSession() {
  const [session, setSession] = useState(cachedSession);
  const endSession = useCallback(() => {
    sessionStorage.removeItem(SESSION);
    if (sessionStorage.getItem(ADMIN_TOKEN)?.startsWith('r2.')) sessionStorage.removeItem(ADMIN_TOKEN);
    if (sessionStorage.getItem(LINKED_ROUND_THREE_TEAM)) {
      sessionStorage.removeItem(TEAM_TOKEN);
      sessionStorage.removeItem(LINKED_ROUND_THREE_TEAM);
    }
    setSession(null);
  }, []);
  const signIn = (next: Session) => {
    sessionStorage.setItem(SESSION, JSON.stringify(next));
    setSession(next);
  };
  return { session, endSession, signIn };
}

export function SignIn({ onLogin }: { onLogin: (session: Session) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const fields = new FormData(event.currentTarget);
    try {
      onLogin(await api<Session>('auth/session', undefined, { loginId: String(fields.get('email')).trim(), password: fields.get('password') }));
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  return <form className="panel" onSubmit={submit}>
    <h2 className="panel__title">Event sign-in</h2>
    <p className="dim">Use the team or organizer account issued for the event.</p>
    <label className="field">Email<input className="input" name="email" type="email" autoComplete="username" required /></label>
    <label className="field">Password<input className="input" name="password" type="password" autoComplete="current-password" required /></label>
    {error && <Notice kind="err">{error}</Notice>}
    <button className="btn btn--primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
  </form>;
}

