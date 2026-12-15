import { useEffect, useMemo, useState } from 'react';
import type { Standing } from '../../shared/leaderboard-contract';
import { formatTime, useLeaderboard } from './use-leaderboard';
import './leaderboard.css';

interface Props {
  apiOrigin?: string;
  auth?: Record<string, unknown>;
}

const UNIFIED_PAGE_SIZE = 15;
const PAGE_INTERVAL_MS = 8000;

interface DisplayRow {
  kind: 'divider' | 'team';
  key: string;
  label?: string;
  row?: Standing;
}

function barColorForRow(row: Standing): string {
  if (row.status === 'completed') {
    if (row.rank === 1) return 'var(--cr-yellow)';
    if (row.rank === 2) return 'var(--cr-red)';
    if (row.rank === 3) return 'var(--cr-blue)';
    return 'var(--cr-green)';
  }
  if (row.status === 'in_progress') {
    return '#93c5fd';
  }
  return 'var(--cr-subtle)';
}

function statusMetaLabel(row: Standing): string {
  if (row.status === 'completed') return `${row.solvedClues}/${row.totalClues} CLUES · COMPLETED`;
  if (row.status === 'in_progress') return `${row.solvedClues}/${row.totalClues} CLUES · IN PROGRESS`;
  return `${row.solvedClues}/${row.totalClues} CLUES · NOT STARTED`;
}

export function Leaderboard({ apiOrigin = '', auth }: Props) {
  const { snapshot, connection, elapsed } = useLeaderboard(apiOrigin, auth);
  const [isFullscreen, setIsFullscreen] = useState(
    () => typeof document !== 'undefined' && Boolean(document.fullscreenElement)
  );
  const [pageTick, setPageTick] = useState(0);
  const canFullscreen = typeof document !== 'undefined' && Boolean(document.fullscreenEnabled);

  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const toggleFullscreen = () => {
    if (!canFullscreen) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else {
      void document.documentElement.requestFullscreen().catch(() => undefined);
    }
  };

  const completed = snapshot?.completed ?? [];
  const inProgress = snapshot?.inProgress ?? [];
  const notStarted = snapshot?.notStarted ?? [];
  const allTeams = useMemo(
    () => [...completed, ...inProgress, ...notStarted],
    [completed, inProgress, notStarted]
  );
  const total = allTeams.length;
  const totalPages = Math.max(1, Math.ceil(total / UNIFIED_PAGE_SIZE));

  useEffect(() => {
    if (totalPages <= 1) {
      setPageTick(0);
      return;
    }
    const id = window.setInterval(() => {
      setPageTick((t) => t + 1);
    }, PAGE_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [totalPages]);

  const currentPage = (pageTick % totalPages) + 1;
  const visibleTeams = useMemo(() => {
    const start = (currentPage - 1) * UNIFIED_PAGE_SIZE;
    return allTeams.slice(start, start + UNIFIED_PAGE_SIZE);
  }, [allTeams, currentPage]);

  const displayItems = useMemo(() => {
    const items: DisplayRow[] = [];
    let lastStatus: Standing['status'] | null = null;
    for (const row of visibleTeams) {
      if (row.status !== lastStatus) {
        if (row.status === 'completed') {
          items.push({
            kind: 'divider',
            key: 'div-completed',
            label: `Ranked Finishers (${completed.length})`,
          });
        } else if (row.status === 'in_progress') {
          items.push({
            kind: 'divider',
            key: 'div-in-progress',
            label: `Unfinished · In Progress (Unranked, ${inProgress.length})`,
          });
        } else {
          items.push({
            kind: 'divider',
            key: 'div-not-started',
            label: `Unfinished · Not Started (Unranked, ${notStarted.length})`,
          });
        }
        lastStatus = row.status;
      }
      items.push({ kind: 'team', key: row.teamId, row });
    }
    return items;
  }, [completed.length, inProgress.length, notStarted.length, visibleTeams]);

  const isDense = visibleTeams.length > 10;

  return (
    <main className="cr-board" data-projector={isFullscreen}>
      <div className="cr-board-inner">
        <header className="cr-header">
          <div className="cr-masthead">
            <p className="cr-eyebrow">Round 01 · Decode Room · Operation Blackout</p>
            <h1>
              Official Standings<span>.</span>
            </h1>
          </div>

          <div className="cr-header-meta">
            <dl className="cr-ledger">
              <div>
                <dt>Teams</dt>
                <dd>{snapshot ? total : '-'}</dd>
              </div>
              <div>
                <dt>Finished</dt>
                <dd>{snapshot ? completed.length : '-'}</dd>
              </div>
              <div>
                <dt>Active</dt>
                <dd>{snapshot ? inProgress.length : '-'}</dd>
              </div>
              <div>
                <dt>Waiting</dt>
                <dd>{snapshot ? notStarted.length : '-'}</dd>
              </div>
            </dl>

            <div className="cr-status" role="status" data-state={connection}>
              <i aria-hidden="true" />
              <span>
                {connection === 'live'
                  ? 'Live'
                  : connection === 'offline'
                    ? 'Disconnected'
                    : 'Connecting'}
              </span>
            </div>

            {isFullscreen ? (
              <span className="cr-esc-hint">ESC to exit</span>
            ) : (
              canFullscreen && (
                <button
                  type="button"
                  className="cr-fullscreen-btn"
                  onClick={toggleFullscreen}
                  aria-pressed={isFullscreen}
                >
                  Fullscreen →
                </button>
              )
            )}
          </div>
        </header>

        {connection === 'offline' && (
          <p className="cr-warning" role="alert">
            Connection lost. Standings may be outdated; reconnecting automatically where supported.
          </p>
        )}

        <section className="cr-standings-card" aria-labelledby="cr-standings-heading">
          <div className="cr-standings-head">
            <div className="cr-standings-title-wrap">
              <span className="cr-standings-badge">01</span>
              <h2 id="cr-standings-heading">Live Results</h2>
            </div>

            <div className="cr-standings-meta">
              <span>Ranked strictly by elapsed completion time</span>
              {totalPages > 1 && (
                <span className="cr-page-badge">
                  Page {currentPage}/{totalPages}
                </span>
              )}
            </div>
          </div>

          {!snapshot ? (
            <p className="cr-loading" aria-live="polite">
              Waiting for official standings…
            </p>
          ) : visibleTeams.length === 0 ? (
            <p className="cr-empty">No teams configured.</p>
          ) : (
            <ul
              className="cr-standings-list"
              data-dense={isDense}
              aria-label="Unified team standings"
            >
              {displayItems.map((item) => {
                if (item.kind === 'divider') {
                  return (
                    <li key={item.key} className="cr-group-divider" aria-hidden="true">
                      <span>{item.label}</span>
                    </li>
                  );
                }

                const row = item.row!;
                const ratio =
                  row.totalClues > 0
                    ? Math.min(100, Math.max(0, (row.solvedClues / row.totalClues) * 100))
                    : 0;

                return (
                  <li
                    key={row.teamId}
                    className="cr-standing-row"
                    data-status={row.status}
                    data-leader={row.rank === 1}
                  >
                    <div className="cr-row-top">
                      <div className="cr-row-left">
                        <span className="cr-rank">
                          {row.rank === null ? '-' : String(row.rank).padStart(2, '0')}
                        </span>
                        <span className="cr-team">{row.teamName}</span>
                        <span className="cr-row-status">{statusMetaLabel(row)}</span>
                      </div>

                      <span className="cr-time" data-status={row.status}>
                        {formatTime(elapsed(row))}
                      </span>
                    </div>

                    <div className="cr-row-track" aria-hidden="true">
                      <i
                        style={{
                          width: `${ratio}%`,
                          background: barColorForRow(row),
                        }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {!isFullscreen && (
          <footer className="cr-footer">
            <span>CRISIS ROOM / ROUND 01 · DECODE ROOM</span>
            <span>SERVER-VERIFIED TIMING &amp; STANDINGS</span>
          </footer>
        )}
      </div>
    </main>
  );
}
