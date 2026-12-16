import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Notice } from './ui';
import { ADMIN_TOKEN, TEAM_TOKEN } from './3/frontend/src/lib/session';

// Only the isolated rehearsal launcher serves this marker.
export const openPreview = ['localhost', '127.0.0.1'].includes(location.hostname)
  && !!document.querySelector('meta[name="crisis-rehearsal"]');

const SESSION = 'crisis.round2.session';
const LINKED_ROUND_THREE_TEAM = 'crisis.linkedRound3Team';
type Profile = { role: 'TEAM' | 'ORGANIZER'; team_id: string | null; display_name?: string };
export type Session = { accessToken: string; refreshToken?: string; expiresAt?: number; profile: Profile };
const SESSION_UPDATED = 'crisis-event-session-updated';
const renewedAccessTokens = new Set<string>();
let renewal: { token: string; promise: Promise<Session> } | undefined;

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
  }).catch(error => {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new RequestFailure(body === undefined ? 'The server took too long to respond.'
        : 'The request timed out. Check whether the change was saved before retrying.', 0);
    }
    if (error instanceof TypeError) throw new RequestFailure('Could not connect to Crisis Room.', 0);
    throw error;
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    const detail = data?.message ?? data?.detail;
    throw new RequestFailure(Array.isArray(detail) ? detail.join(', ') : (typeof detail === 'string' ? detail : 'Round 2 service is unavailable'), response.status);
  }
  return data as T;
}

export async function sessionAccessToken(token: string, force = false): Promise<string> {
  const session = cachedSession();
  if (session && session.accessToken !== token && !renewedAccessTokens.has(token)) {
    throw new RequestFailure('This request belongs to a previous sign-in.', 409);
  }
  if (openPreview || !session?.refreshToken) return token;
  if (force && token !== session.accessToken) return session.accessToken;
  if (!force && (!session.expiresAt || session.expiresAt * 1000 > Date.now() + 30000)) {
    return session.accessToken;
  }
  const original = session.refreshToken;
  if (renewal?.token !== original) {
    const promise = request<Session>('/api/round2/auth/refresh', undefined, { refreshToken: original })
      .then(next => {
        if (cachedSession()?.refreshToken !== original) throw new RequestFailure('Sign-in changed', 409);
        renewedAccessTokens.add(session.accessToken);
        saveSession(next);
        return next;
      }).finally(() => {
        if (renewal?.token === original) renewal = undefined;
      });
    renewal = { token: original, promise };
  }
  return (await renewal.promise).accessToken;
}

export async function api<T>(path: string, token?: string, body?: unknown) {
  const url = `/api/round2/${path}`;
  if (!token) return request<T>(url, undefined, body);
  const current = await sessionAccessToken(token);
  try { return await request<T>(url, current, body); }
  catch (error) {
    if (!(error instanceof RequestFailure) || error.status !== 401 || !cachedSession()?.refreshToken) throw error;
    return request<T>(url, await sessionAccessToken(current, true), body);
  }
}

export async function linkRoundThreeTeam(accessToken: string) {
  const linked = await request<{ teamToken: string }>('/api/round/team-from-round2', await sessionAccessToken(accessToken), {});
  const active = cachedSession();
  if (!active || (active.accessToken !== accessToken && !renewedAccessTokens.has(accessToken))) {
    throw new RequestFailure('Sign-in changed', 409);
  }
  if (openPreview) return linked.teamToken;
  sessionStorage.setItem(TEAM_TOKEN, linked.teamToken);
  sessionStorage.setItem(LINKED_ROUND_THREE_TEAM, 'true');
  return linked.teamToken;
}

function cachedSession(): Session | null {
  try { return JSON.parse(sessionStorage.getItem(SESSION) ?? 'null') as Session | null; }
  catch { return null; }
}

function saveSession(next: Session) {
  sessionStorage.setItem(SESSION, JSON.stringify(next));
  if (next.profile.role === 'ORGANIZER') sessionStorage.setItem(ADMIN_TOKEN, `r2.${next.accessToken}`);
  window.dispatchEvent(new Event(SESSION_UPDATED));
}

export function useEventSession() {
  const [session, setSession] = useState(cachedSession);
  const endSession = useCallback(() => {
    const token = cachedSession()?.accessToken;
    if (openPreview && token) void request('/api/round2/auth/logout', token, {}).catch(() => undefined);
    renewedAccessTokens.clear();
    sessionStorage.removeItem(SESSION);
    if (sessionStorage.getItem(ADMIN_TOKEN)?.startsWith('r2.')) sessionStorage.removeItem(ADMIN_TOKEN);
    if (sessionStorage.getItem(LINKED_ROUND_THREE_TEAM)) {
      sessionStorage.removeItem(TEAM_TOKEN);
      sessionStorage.removeItem(LINKED_ROUND_THREE_TEAM);
    }
    window.dispatchEvent(new Event(SESSION_UPDATED));
  }, []);
  const signIn = useCallback((next: Session) => {
    renewedAccessTokens.clear();
    saveSession(next);
  }, []);
  useEffect(() => {
    const read = () => setSession(cachedSession());
    window.addEventListener(SESSION_UPDATED, read);
    read();
    return () => window.removeEventListener(SESSION_UPDATED, read);
  }, []);
  useEffect(() => {
    if (!session?.refreshToken || !session.expiresAt) return;
    let active = true;
    let timer: number;
    async function renew() {
      try {
        if (active && session) await sessionAccessToken(session.accessToken);
      } catch (error) {
        if (!active) return;
        if (error instanceof RequestFailure && [401, 403].includes(error.status)) endSession();
        else timer = window.setTimeout(renew, 5000);
      }
    }
    timer = window.setTimeout(renew, Math.max(0, session.expiresAt * 1000 - Date.now() - 30000));
    return () => { active = false; window.clearTimeout(timer); };
  }, [session, endSession]);
  return { session, endSession, signIn };
}

export function usePreviewPresence() {
  const { session, endSession } = useEventSession();
  const token = session?.accessToken;
  const role = session?.profile.role;
  useEffect(() => {
    if (!openPreview || !token) return;
    const tabId = crypto.randomUUID();
    let live = true;
    let requestPending = false;
    const heartbeat = async () => {
      if (!live || requestPending) return;
      requestPending = true;
      try {
        if (role === 'TEAM') await api('auth/presence', token, { tabId });
        else await api('auth/profile', token);
      } catch (error) {
        if (live && error instanceof RequestFailure && error.status === 401 &&
            cachedSession()?.accessToken === token) endSession();
      } finally {
        requestPending = false;
      }
    };
    const leave = () => {
      if (role !== 'TEAM') return;
      void fetch('/api/round2/auth/presence', {
        method: 'POST', keepalive: true,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabId, leaving: true }),
      }).catch(() => undefined);
    };
    const pause = () => { live = false; leave(); };
    const resume = () => { live = true; void heartbeat(); };
    const interval = window.setInterval(heartbeat, 3000);
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', heartbeat);
    void heartbeat();
    return () => {
      pause();
      window.clearInterval(interval);
      window.removeEventListener('pagehide', pause);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', heartbeat);
    };
  }, [token, role, endSession]);
}

export function SignIn({ onLogin, organizer = false }: { onLogin: (session: Session) => void; organizer?: boolean }) {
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
  return <form className="sign-in-card" onSubmit={submit}>
    <h2 className="panel__title">{organizer ? 'Admin sign-in' : 'Event sign-in'}</h2>
    <p className="dim">{organizer ? 'Use your organizer account to manage the event.' : 'Use the team account issued for the event.'}</p>
    <label className="field">{openPreview ? 'Username or team name' : 'Email or team name'}<input className="input" name="email" type="text" autoCapitalize="none" autoComplete="username" required /></label>
    <label className="field">Password<input className="input" name="password" type="password" autoComplete="current-password" required /></label>
    {error && <Notice kind="err">{error}</Notice>}
    <button className="btn btn--primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
  </form>;
}

