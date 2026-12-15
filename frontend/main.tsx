import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { AdminDashboard } from './admin/AdminDashboard';
import { DemoPanel } from './demo-panel';
import { Leaderboard } from './leaderboard/Leaderboard';
import { ParticipantApp } from './participant/ParticipantApp';
import './design-tokens.css';
import './shell.css';

const ORGANIZER_SESSION_KEY = 'cr_organizer_key';

function readStoredOrganizerKey(): string {
  try {
    return window.sessionStorage.getItem(ORGANIZER_SESSION_KEY) || '';
  } catch {
    return '';
  }
}

function writeStoredOrganizerKey(value: string): void {
  try {
    if (value) window.sessionStorage.setItem(ORGANIZER_SESSION_KEY, value);
    else window.sessionStorage.removeItem(ORGANIZER_SESSION_KEY);
  } catch {}
}

function isOrganizerPath(pathname: string): boolean {
  return pathname === '/leaderboard' || pathname === '/admin' || pathname === '/demo';
}

function OrganizerShell({
  path,
  onNavigate,
}: {
  path: string;
  onNavigate: (nextPath: string) => void;
}) {
  const [key, setKey] = useState(() => readStoredOrganizerKey());
  const [draft, setDraft] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [signedOut, setSignedOut] = useState(false);
  const [checkingDemo, setCheckingDemo] = useState(() => !readStoredOrganizerKey());
  const [demoAvailable, setDemoAvailable] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(
    () => typeof document !== 'undefined' && Boolean(document.fullscreenElement)
  );

  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useEffect(() => {
    if (key || signedOut) {
      setCheckingDemo(false);
      return;
    }
    let active = true;
    fetch('/api/demo/session', { method: 'POST' })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as { token?: string };
      })
      .then((body) => {
        if (!active || !body?.token) return;
        setDemoAvailable(true);
        writeStoredOrganizerKey(body.token);
        setKey(body.token);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setCheckingDemo(false);
      });
    return () => {
      active = false;
    };
  }, [key, signedOut]);

  const auth = useMemo(() => ({ token: key }), [key]);
  const isDemo = path === '/demo';
  const isAdmin = path === '/admin';
  const isLeaderboard = path === '/leaderboard';
  const targetLabel = isDemo ? 'test console' : isAdmin ? 'admin dashboard' : 'leaderboard';

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    if (loginBusy) return;
    setLoginBusy(true);
    setLoginError('');
    try {
      const res = await fetch('/api/leaderboard', {
        headers: { Authorization: `Bearer ${draft}` },
        credentials: 'include',
      });
      if (res.status === 403 || res.status === 401) {
        setLoginError('Invalid organizer key.');
        return;
      }
      if (!res.ok) {
        setLoginError(`Verification failed (${res.status}).`);
        return;
      }
      writeStoredOrganizerKey(draft);
      setSignedOut(false);
      setKey(draft);
      setDraft('');
    } catch {
      setLoginError('Unable to reach server. Please try again.');
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleDemoReenter() {
    if (loginBusy) return;
    setLoginBusy(true);
    setLoginError('');
    try {
      const res = await fetch('/api/demo/session', { method: 'POST' });
      if (!res.ok) {
        setDemoAvailable(false);
        setLoginError('Demo mode is not active.');
        return;
      }
      const body = (await res.json()) as { token?: string };
      if (body?.token) {
        writeStoredOrganizerKey(body.token);
        setSignedOut(false);
        setKey(body.token);
      }
    } catch {
      setLoginError('Unable to reach server. Please try again.');
    } finally {
      setLoginBusy(false);
    }
  }

  function handleSignOut() {
    writeStoredOrganizerKey('');
    setSignedOut(true);
    setKey('');
    setLoginError('');
  }

  if (checkingDemo && !key) {
    return (
      <div className="shell-login-wrap">
        <main className="shell-login">
          <p className="shell-kicker">CRISIS ROOM · ORGANIZER ACCESS</p>
          <h1>
            Crisis<br />Room<span>.</span>
          </h1>
          <p className="shell-login-sub">Checking organizer session…</p>
        </main>
      </div>
    );
  }

  if (!key) {
    return (
      <div className="shell-login-wrap">
        <main className="shell-login">
          <p className="shell-kicker">CRISIS ROOM · ORGANIZER ACCESS</p>
          <h1>
            Crisis<br />Room<span>.</span>
          </h1>
          <p className="shell-login-sub">Round 01 · Operation Blackout</p>
          {loginError && (
            <p className="shell-error" role="alert">
              {loginError}
            </p>
          )}
          {demoAvailable ? (
            <div style={{ margin: '22px 0 14px', display: 'grid', gap: '12px' }}>
              <button type="button" onClick={handleDemoReenter} disabled={loginBusy}>
                {loginBusy ? 'Entering…' : `Enter ${targetLabel} (Demo) →`}
              </button>
            </div>
          ) : (
            <form onSubmit={handleLogin}>
              <label htmlFor="key">Organizer key</label>
              <input
                id="key"
                type="password"
                autoComplete="off"
                placeholder="Enter organizer key"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                disabled={loginBusy}
                required
              />
              <button disabled={loginBusy}>
                {loginBusy ? 'Verifying…' : `Enter ${targetLabel} →`}
              </button>
            </form>
          )}
          <small>
            {demoAvailable ? 'Local demo mode · Passwordless organizer entry.' : 'Authorized organizers only.'}
          </small>
        </main>
      </div>
    );
  }

  return (
    <>
      {!isFullscreen && (
        <nav className="shell-nav">
          <span className="shell-nav-brand">
            <span className="shell-nav-tag">R01</span>
            <span>CRISIS ROOM / DECODE ROOM</span>
          </span>
          <div className="shell-nav-links">
            {!isAdmin && (
              <a
                href="/admin"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate('/admin');
                }}
              >
                Admin console
              </a>
            )}
            {!isLeaderboard && (
              <a
                href="/leaderboard"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate('/leaderboard');
                }}
              >
                Leaderboard
              </a>
            )}
            <button type="button" onClick={handleSignOut}>
              Sign out
            </button>
          </div>
        </nav>
      )}
      {isAdmin ? (
        <AdminDashboard auth={auth} />
      ) : (
        <>
          {isDemo ? <DemoPanel token={key} /> : null}
          <Leaderboard auth={auth} />
        </>
      )}
    </>
  );
}

function App() {
  const [path, setPath] = useState(() => location.pathname);

  useEffect(() => {
    const onPopState = () => setPath(location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((nextPath: string) => {
    if (location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
    setPath(nextPath);
  }, []);

  if (isOrganizerPath(path)) {
    return <OrganizerShell path={path} onNavigate={navigate} />;
  }
  return <ParticipantApp />;
}

createRoot(document.getElementById('root')!).render(<App />);
