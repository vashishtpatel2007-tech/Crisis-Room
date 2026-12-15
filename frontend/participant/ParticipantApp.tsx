import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ClueProgress } from '../leaderboard/ClueProgress';
import { formatTime } from '../leaderboard/use-leaderboard';
import {
  Round1ApiError,
  fetchCurrentClue,
  fetchRound1Mode,
  fetchRound1Status,
  loginDemoTeam,
  loginTeam,
  logoutTeam,
  submitClueAnswer,
  type DemoTeamOption,
  type Round1ClueDto,
  type Round1StatusDto,
} from './round1-api';
import '../design-tokens.css';
import './participant.css';

type ParticipantRoute = '/' | '/waiting' | '/hunt' | '/completed';

function normalizeRoute(pathname: string): ParticipantRoute {
  if (pathname === '/waiting' || pathname === '/hunt' || pathname === '/completed') {
    return pathname;
  }
  return '/';
}

function formatShortElapsed(ms: number | null): string {
  if (ms === null) return '00:00:00';
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(totalSeconds / 3600))}:${pad(Math.floor(totalSeconds / 60) % 60)}:${pad(totalSeconds % 60)}`;
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function TopBar({
  rightContent,
}: {
  rightContent?: React.ReactNode;
}) {
  return (
    <header className="cr-p-bar">
      <div className="cr-p-bar-inner">
        <div className="cr-p-brand-lockup">
          <span className="cr-p-index-tag">R01</span>
          <div className="cr-p-brand-text">
            <span className="cr-p-brand-title">Crisis Room</span>
            <span className="cr-p-brand-sub">Decode Room · Operation Blackout</span>
          </div>
        </div>
        {rightContent && <div className="cr-p-bar-meta">{rightContent}</div>}
      </div>
    </header>
  );
}

export function ParticipantApp() {
  const [route, setRoute] = useState<ParticipantRoute>(() => normalizeRoute(location.pathname));
  const [booting, setBooting] = useState(true);
  const [status, setStatus] = useState<Round1StatusDto | null>(null);
  const [clueData, setClueData] = useState<Round1ClueDto | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [teamCode, setTeamCode] = useState('');
  const [demoTeams, setDemoTeams] = useState<DemoTeamOption[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');

  const [answer, setAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [answerFeedback, setAnswerFeedback] = useState('');
  const [solvedNotice, setSolvedNotice] = useState<{ stageNum: number; canonical: string } | null>(null);
  const [networkError, setNetworkError] = useState('');

  const submitLockRef = useRef(false);
  const noticeTimerRef = useRef<number | null>(null);

  const clearSolvedNotice = useCallback(() => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setSolvedNotice(null);
  }, []);

  useEffect(() => clearSolvedNotice, [clearSolvedNotice]);

  const navigate = useCallback((next: ParticipantRoute, replace = false) => {
    setRoute(next);
    if (location.pathname !== next) {
      if (replace) {
        window.history.replaceState(null, '', next);
      } else {
        window.history.pushState(null, '', next);
      }
    }
  }, []);

  useEffect(() => {
    const onPopState = () => setRoute(normalizeRoute(location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const expireSession = useCallback(
    (message = 'Your team session expired. Sign in with your team code to continue.') => {
      setStatus(null);
      setClueData(null);
      setAnswer('');
      setAnswerFeedback('');
      setNetworkError('');
      setLoginError(message);
      navigate('/', true);
    },
    [navigate]
  );

  const handleSwitchTeam = useCallback(async () => {
    await logoutTeam().catch(() => undefined);
    expireSession('Signed out. Enter a team code to continue.');
  }, [expireSession]);

  const syncFromStatus = useCallback(
    async (silent = false) => {
      try {
        const nextStatus = await fetchRound1Status();
        setStatus(nextStatus);
        setNetworkError('');
        if (nextStatus.completedAt !== null) {
          navigate('/completed', true);
        } else if (!nextStatus.roundOpen) {
          setClueData(null);
          navigate('/waiting', true);
        } else {
          navigate('/hunt', true);
        }
        return nextStatus;
      } catch (error) {
        if (error instanceof Round1ApiError && error.status === 401) {
          const initialRoute = normalizeRoute(location.pathname);
          setStatus(null);
          setClueData(null);
          if (initialRoute !== '/') {
            expireSession();
          }
          return null;
        }
        if (!silent) {
          setNetworkError('Unable to reach server. Retrying connection…');
        }
        return undefined;
      }
    },
    [expireSession, navigate]
  );

  const loadClue = useCallback(async () => {
    try {
      const payload = await fetchCurrentClue();
      setServerOffsetMs(payload.serverNowMs - Date.now());
      setNowMs(Date.now());
      setNetworkError('');

      if (payload.status === 'completed') {
        setClueData(null);
        await syncFromStatus(true);
        return;
      }

      setClueData(payload);
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              roundOpen: true,
              solvedClues: payload.solvedClues,
              totalClues: payload.totalClues,
              startedAt: payload.startedAt,
              completedAt: payload.completedAt,
            }
          : prev
      );
    } catch (error) {
      if (error instanceof Round1ApiError) {
        if (error.status === 401) {
          expireSession();
          return;
        }
        if (error.status === 403) {
          setClueData(null);
          setStatus((prev) => (prev ? { ...prev, roundOpen: false } : prev));
          navigate('/waiting', true);
          return;
        }
      }
      setNetworkError('Connection interrupted while loading clue. Check your network and retry.');
    }
  }, [expireSession, navigate, syncFromStatus]);

  // Restore participant session and discover demo/production login mode on mount.
  useEffect(() => {
    let active = true;
    Promise.all([
      syncFromStatus(true),
      fetchRound1Mode().catch(() => null),
    ])
      .then(([, mode]) => {
        if (!active || !mode) return;
        if (mode.demo && mode.teams.length > 0) {
          setDemoTeams(mode.teams);
          setSelectedTeamId((current) => current || mode.teams[0].teamId);
        } else {
          setDemoTeams([]);
          setSelectedTeamId('');
        }
      })
      .finally(() => {
        if (active) setBooting(false);
      });
    return () => {
      active = false;
    };
  }, [syncFromStatus]);

  // Load current clue whenever entering /hunt with an active session.
  useEffect(() => {
    if (booting || route !== '/hunt' || !status) return;
    void loadClue();
  }, [booting, loadClue, route, status?.teamId]);

  // Poll server status on /waiting (to auto-open) and /hunt (to detect organizer close).
  useEffect(() => {
    if (booting || !status) return;
    if (route !== '/waiting' && route !== '/hunt') return;

    const intervalMs = route === '/waiting' ? 2500 : 5000;
    const id = window.setInterval(() => {
      void syncFromStatus(true);
    }, intervalMs);

    const onFocus = () => {
      void syncFromStatus(true);
    };
    window.addEventListener('focus', onFocus);

    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', onFocus);
    };
  }, [booting, route, status, syncFromStatus]);

  // Tick local display clock every second while hunting.
  useEffect(() => {
    if (route !== '/hunt' || !clueData?.startedAt) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [clueData?.startedAt, route]);

  const isDemoMode = demoTeams.length > 0;

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    if (loginBusy) return;
    setLoginBusy(true);
    setLoginError('');
    setNetworkError('');
    try {
      if (isDemoMode) {
        await loginDemoTeam(selectedTeamId);
      } else {
        await loginTeam(teamCode);
        setTeamCode('');
      }
      await syncFromStatus(false);
    } catch (error) {
      if (error instanceof Round1ApiError && error.status === 401) {
        setLoginError(
          isDemoMode
            ? 'Selected team is unavailable. Choose a team and try again.'
            : 'Invalid team code. Verify your assigned code and try again.'
        );
      } else {
        setLoginError(
          error instanceof Error ? error.message : 'Network error during login. Please try again.'
        );
      }
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleAnswerSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitLockRef.current || submitting || !clueData?.clue) return;

    submitLockRef.current = true;
    setSubmitting(true);
    setAnswerFeedback('');
    setNetworkError('');

    try {
      const result = await submitClueAnswer({
        answer,
        expectedSolved: clueData.solvedClues,
        clueId: clueData.clue.id,
      });

      if (!result.correct) {
        setAnswerFeedback(result.message || 'Incorrect answer. Verify your evidence and retry.');
        return;
      }

      setAnswer('');
      setAnswerFeedback('');

      if (result.completed) {
        clearSolvedNotice();
        setStatus((prev) =>
          prev
            ? {
                ...prev,
                solvedClues: result.solvedClues,
                totalClues: result.totalClues,
                startedAt: result.startedAt ?? prev.startedAt,
                completedAt: result.completedAt ?? prev.completedAt,
              }
            : prev
        );
        setClueData(null);
        await syncFromStatus(true);
        navigate('/completed', true);
        return;
      }

      if (result.canonicalAnswer) {
        clearSolvedNotice();
        const solvedStageNum = clueData.clue.index + 1;
        setSolvedNotice({ stageNum: solvedStageNum, canonical: result.canonicalAnswer });
        noticeTimerRef.current = window.setTimeout(() => {
          setSolvedNotice(null);
          noticeTimerRef.current = null;
        }, 12000);
      }

      await loadClue();
    } catch (error) {
      if (error instanceof Round1ApiError) {
        if (error.status === 401) {
          expireSession();
          return;
        }
        if (error.status === 403) {
          setClueData(null);
          navigate('/waiting', true);
          return;
        }
        if (error.status === 409) {
          setAnswer('');
          setAnswerFeedback('Progress updated. Syncing your current clue...');
          await loadClue();
          return;
        }
        setAnswerFeedback(error.message);
        return;
      }
      setNetworkError('Network error submitting answer. Your previous progress is safe; please retry.');
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  }

  if (booting) {
    return (
      <div className="cr-p-shell">
        <TopBar />
        <main className="cr-p-main">
          <div className="cr-p-boot">
            <p className="cr-p-eyebrow">Operation Blackout</p>
            <h1 className="cr-p-hero-title">
              Decode <span className="cr-p-accent-yellow">Room.</span>
            </h1>
            <p className="cr-p-lead">Loading your team session...</p>
          </div>
        </main>
      </div>
    );
  }

  /* Screen 1: Team Login */
  if (route === '/' || !status) {
    return (
      <div className="cr-p-shell">
        <TopBar
          rightContent={
            <span className="cr-p-pill cr-p-pill-yellow">Round 01 · Incident Response</span>
          }
        />

        <main className="cr-p-main">
          <div className="cr-p-login-layout">
            <section>
              <p className="cr-p-eyebrow">Crisis Room · Operation Blackout</p>
              <h1 className="cr-p-hero-title">
                Decode <span className="cr-p-accent-yellow">Room.</span>
              </h1>
              <p className="cr-p-lead">
                Sign in to enter Round 01. Your team timer starts only when you open the first clue
                after organizers open the round.
              </p>

              <ol className="cr-p-rule-list">
                <li>
                  <span className="cr-p-rule-num">01</span>
                  <div>
                    <strong>Sequential Clues</strong>
                    <span>Solve the active clue to unlock the next evidence archive.</span>
                  </div>
                </li>
                <li>
                  <span className="cr-p-rule-num">02</span>
                  <div>
                    <strong>Penalty-Free Retries</strong>
                    <span>Case and extra spacing are ignored; wrong attempts add no penalty.</span>
                  </div>
                </li>
                <li>
                  <span className="cr-p-rule-num">03</span>
                  <div>
                    <strong>Time-Only Ranking</strong>
                    <span>Ranked strictly by elapsed duration from Clue 01 to final solve.</span>
                  </div>
                </li>
                <li>
                  <span className="cr-p-rule-num">04</span>
                  <div>
                    <strong>Stage Evidence Packs</strong>
                    <span>Download each stage&apos;s evidence archive inside your team session.</span>
                  </div>
                </li>
              </ol>
            </section>

            <section className="cr-p-login-card" aria-label="Team sign in">
              <div className="cr-p-card-head">
                <span className="cr-p-index-tag">01</span>
                <h2 className="cr-p-h2">Team Check-In</h2>
              </div>
              <p className="cr-p-muted">
                {isDemoMode
                  ? 'Select a team to start your demo session.'
                  : 'Enter the unique code issued to your team.'}
              </p>

              {loginError && (
                <div className="cr-p-feedback" role="alert">
                  <span className="cr-p-feedback-tag">Access Denied</span>
                  <p>{loginError}</p>
                </div>
              )}

              {networkError && (
                <div className="cr-p-feedback" role="alert">
                  <span className="cr-p-feedback-tag">Connection Error</span>
                  <p>{networkError}</p>
                </div>
              )}

              <form className="cr-p-form" onSubmit={handleLogin}>
                {isDemoMode ? (
                  <>
                    <label htmlFor="team-select">Select Team (Demo Mode)</label>
                    <select
                      id="team-select"
                      className="cr-p-input cr-p-select"
                      value={selectedTeamId}
                      onChange={(e) => setSelectedTeamId(e.target.value)}
                      disabled={loginBusy}
                      required
                    >
                      {demoTeams.map((team) => (
                        <option key={team.teamId} value={team.teamId}>
                          {team.teamId} · {team.teamName}
                        </option>
                      ))}
                    </select>
                  </>
                ) : (
                  <>
                    <label htmlFor="team-code">Team Code</label>
                    <input
                      id="team-code"
                      className="cr-p-input"
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="Enter team code"
                      value={teamCode}
                      onChange={(e) => setTeamCode(e.target.value)}
                      aria-invalid={Boolean(loginError)}
                      disabled={loginBusy}
                      required
                    />
                  </>
                )}
                <button type="submit" className="cr-p-btn cr-p-btn-primary" disabled={loginBusy}>
                  {loginBusy ? 'Entering…' : 'Enter Decode Room →'}
                </button>
              </form>
            </section>
          </div>
        </main>
      </div>
    );
  }

  /* Screen 2: Waiting Lobby */
  if (route === '/waiting') {
    return (
      <div className="cr-p-shell">
        <TopBar
          rightContent={
            <>
              <div className="cr-p-team-chip">
                <strong>{status.teamName}</strong>
                <span>{status.teamId}</span>
              </div>
              <span className="cr-p-pill cr-p-pill-red">Locked</span>
            </>
          }
        />

        <div className="cr-p-strip">
          <div className="cr-p-strip-inner">
            <span>Round Status: <strong>Closed</strong></span>
            <span>Auto-Sync Active · Clock Starts On Clue 01</span>
          </div>
        </div>

        <main className="cr-p-main">
          <section className="cr-p-lobby-card" aria-label="Waiting lobby">
            <span className="cr-p-pill cr-p-pill-yellow">
              {status.startedAt ? 'Round Closed' : 'Standing By'}
            </span>
            <h1 className="cr-p-h1">
              {status.startedAt
                ? 'Round closed by organizer.'
                : 'Standing by for round start.'}
            </h1>
            <p className="cr-p-lead">
              {status.startedAt
                ? `Your team progress (${status.solvedClues} of ${status.totalClues} clues) is saved. Active team timers continue running until final completion; this screen resumes automatically once reopened.`
                : 'Your team is ready. This screen transitions automatically to Clue 01 once organizers open Round 01.'}
            </p>

            {status.solvedClues > 0 && (
              <div className="cr-p-waiting-progress">
                <span className="cr-p-clue-stage">Saved Progress</span>
                <ClueProgress solved={status.solvedClues} total={status.totalClues} tone="active" />
              </div>
            )}

            {networkError && (
              <div className="cr-p-feedback" role="alert">
                <span className="cr-p-feedback-tag">Connection Error</span>
                <p>{networkError}</p>
              </div>
            )}

            <div className="cr-p-waiting-actions">
              <button
                type="button"
                className="cr-p-btn cr-p-btn-primary"
                onClick={() => void syncFromStatus(false)}
              >
                Check Status Now
              </button>
              <button
                type="button"
                className="cr-p-link-btn"
                onClick={() => void handleSwitchTeam()}
              >
                Switch team
              </button>
            </div>
          </section>
        </main>
      </div>
    );
  }

  /* Screen 4: Completion Screen */
  if (route === '/completed') {
    const startMs = status.startedAt ? Date.parse(status.startedAt) : NaN;
    const endMs = status.completedAt ? Date.parse(status.completedAt) : NaN;
    const durationMs =
      Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : null;

    return (
      <div className="cr-p-shell">
        <TopBar
          rightContent={
            <>
              <div className="cr-p-team-chip">
                <strong>{status.teamName}</strong>
                <span>{status.teamId}</span>
              </div>
              <span className="cr-p-pill cr-p-pill-green">Complete</span>
            </>
          }
        />

        <main className="cr-p-main">
          <section className="cr-p-complete-card" aria-label="Completion summary">
            <span className="cr-p-pill cr-p-pill-green">Complete</span>
            <h1 className="cr-p-hero-title">
              Dossier <span className="cr-p-accent-yellow">Recovered.</span>
            </h1>
            <p className="cr-p-lead">
              Your completion time is permanently recorded and published to the official time-ranked
              standings.
            </p>

            <dl className="cr-p-summary-grid">
              <div>
                <dt>Team</dt>
                <dd>{status.teamName}</dd>
              </div>
              <div>
                <dt>Clues Solved</dt>
                <dd>
                  {status.solvedClues} / {status.totalClues}
                </dd>
              </div>
              <div>
                <dt>Official Duration</dt>
                <dd className="cr-p-duration">{formatTime(durationMs)}</dd>
              </div>
              <div>
                <dt>Completed At</dt>
                <dd>{formatTimestamp(status.completedAt)}</dd>
              </div>
            </dl>
          </section>
        </main>
      </div>
    );
  }

  /* Screen 3: Active Clue Workspace (/hunt) */
  const elapsedMs =
    clueData?.startedAt != null
      ? Math.max(0, nowMs + serverOffsetMs - Date.parse(clueData.startedAt))
      : null;

  const activeClue = clueData?.clue ?? null;
  const resourcesZipUrl = activeClue
    ? activeClue.resourcesZipUrl ||
      (activeClue.resources.length > 0
        ? `/api/round1/clues/${encodeURIComponent(activeClue.id)}/resources.zip`
        : null)
    : null;

  const solvedCount = clueData?.solvedClues ?? status.solvedClues;
  const totalCount = clueData?.totalClues ?? status.totalClues;

  return (
    <div className="cr-p-shell">
      <TopBar
        rightContent={
          <div className="cr-p-hunt-telemetry">
            <div className="cr-p-team-chip">
              <strong>{status.teamName}</strong>
              <span>{status.teamId}</span>
            </div>
            <div className="cr-p-telemetry-box">
              <span>Progression</span>
              <ClueProgress solved={solvedCount} total={totalCount} tone="active" />
            </div>
            <div className="cr-p-telemetry-box cr-p-timer-box">
              <span>Elapsed Time</span>
              <strong className="cr-p-timer">{formatShortElapsed(elapsedMs)}</strong>
            </div>
          </div>
        }
      />

      <main className="cr-p-main">
        {networkError && (
          <div className="cr-p-alert-row" role="alert">
            <span>{networkError}</span>
            <button
              type="button"
              className="cr-p-btn cr-p-btn-secondary"
              onClick={() => void loadClue()}
            >
              Retry
            </button>
          </div>
        )}

        {solvedNotice && (
          <div className="cr-p-success-banner" role="status" aria-live="polite">
            <div>
              <span className="cr-p-success-tag">
                Clue {String(solvedNotice.stageNum).padStart(2, '0')} Solved · Save For Team Notes
              </span>
              <p>
                Accepted answer: <strong>{solvedNotice.canonical}</strong>
              </p>
            </div>
            <button
              type="button"
              className="cr-p-link-btn"
              onClick={clearSolvedNotice}
              aria-label="Dismiss saved answer notice"
            >
              Dismiss
            </button>
          </div>
        )}

        {!activeClue ? (
          <section className="cr-p-boot">
            <p className="cr-p-muted">Loading active clue...</p>
          </section>
        ) : (
          <div className="cr-p-hunt-grid">
            <article className="cr-p-clue-card" aria-label="Active clue">
              <div className="cr-p-clue-meta">
                <span className="cr-p-pill cr-p-pill-yellow">
                  Clue {String(activeClue.index + 1).padStart(2, '0')} of{' '}
                  {String(totalCount).padStart(2, '0')}
                </span>
                <span className="cr-p-clue-stage">Operation Blackout</span>
              </div>

              <h1>{activeClue.title}</h1>
              <p className="cr-p-clue-prompt">{activeClue.prompt}</p>
            </article>

            <aside className="cr-p-action-rail" aria-label="Evidence and submission">
              {resourcesZipUrl && (
                <section className="cr-p-archive-panel" aria-label="Download clue archive">
                  <div className="cr-p-archive-head">
                    <span>Evidence Archive</span>
                    <span className="cr-p-pill">ZIP</span>
                  </div>
                  <p>
                    Download the resource archive for Clue{' '}
                    {String(activeClue.index + 1).padStart(2, '0')}.
                  </p>
                  <a
                    className="cr-p-btn cr-p-btn-download"
                    href={resourcesZipUrl}
                    download={`${activeClue.id}-resources.zip`}
                  >
                    Download Resources ↓
                  </a>
                </section>
              )}

              <section className="cr-p-submit-panel" aria-label="Submit answer">
                <div className="cr-p-card-head">
                  <span className="cr-p-index-tag">02</span>
                  <h2 className="cr-p-h2">Submit Answer</h2>
                </div>
                <p className="cr-p-muted">
                  Case and extra spacing are ignored. Incorrect attempts add zero penalty.
                </p>

                {answerFeedback && (
                  <div className="cr-p-feedback" role="alert">
                    <span className="cr-p-feedback-tag">Wrong Answer</span>
                    <p>{answerFeedback}</p>
                  </div>
                )}

                <form className="cr-p-form" onSubmit={handleAnswerSubmit}>
                  <label htmlFor="clue-answer">
                    Answer for Clue {String(activeClue.index + 1).padStart(2, '0')}
                  </label>
                  <input
                    id="clue-answer"
                    className="cr-p-input"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Enter your answer..."
                    value={answer}
                    onChange={(e) => setAnswer(e.target.value)}
                    aria-invalid={Boolean(answerFeedback)}
                    disabled={submitting}
                    required
                  />
                  <button
                    type="submit"
                    className="cr-p-btn cr-p-btn-primary cr-p-submit-btn"
                    disabled={submitting || !answer.trim()}
                  >
                    {submitting ? 'Checking...' : 'Submit Answer →'}
                  </button>
                </form>
              </section>
            </aside>
          </div>
        )}
      </main>
    </div>
  );
}
