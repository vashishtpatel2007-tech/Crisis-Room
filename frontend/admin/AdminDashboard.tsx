import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Standing } from '../../shared/leaderboard-contract';
import { ClueProgress } from '../leaderboard/ClueProgress';
import { formatTime, useLeaderboard } from '../leaderboard/use-leaderboard';
import './admin.css';

interface Props {
  apiOrigin?: string;
  auth?: Record<string, unknown>;
}

interface RoundState {
  open: boolean;
  updatedAt: string | null;
}

type StatusFilter = 'all' | Standing['status'];

function formatClockTime(iso: string | null): string {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function statusLabel(status: Standing['status']): string {
  if (status === 'completed') return 'Completed';
  if (status === 'in_progress') return 'Active';
  return 'Not Started';
}

function progressTone(status: Standing['status']): 'finished' | 'active' | 'waiting' {
  if (status === 'completed') return 'finished';
  if (status === 'in_progress') return 'active';
  return 'waiting';
}

export function AdminDashboard({ apiOrigin = '', auth }: Props) {
  const { snapshot, connection, elapsed } = useLeaderboard(apiOrigin, auth);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [roundState, setRoundState] = useState<RoundState | null>(null);
  const [pendingRoundAction, setPendingRoundAction] = useState<boolean | null>(null);
  const [roundBusy, setRoundBusy] = useState(false);
  const [roundError, setRoundError] = useState('');

  const baseOrigin = apiOrigin.replace(/\/$/, '');

  const authHeaders = useCallback(() => {
    const headers: Record<string, string> = {};
    if (typeof auth?.token === 'string' && auth.token) {
      headers.Authorization = `Bearer ${auth.token}`;
    }
    return headers;
  }, [auth]);

  useEffect(() => {
    let active = true;
    fetch(`${baseOrigin}/api/round1/admin/round`, {
      headers: authHeaders(),
      credentials: 'include',
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Round state unavailable (${res.status})`);
        return (await res.json()) as RoundState;
      })
      .then((state) => {
        if (active) {
          setRoundState(state);
          setRoundError('');
        }
      })
      .catch((error) => {
        if (active) setRoundError(error instanceof Error ? error.message : 'Unable to load round state');
      });
    return () => {
      active = false;
    };
  }, [authHeaders, baseOrigin]);

  const completed = snapshot?.completed ?? [];
  const inProgress = snapshot?.inProgress ?? [];
  const notStarted = snapshot?.notStarted ?? [];
  const allRows = useMemo(
    () => [...completed, ...inProgress, ...notStarted],
    [completed, inProgress, notStarted]
  );

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allRows.filter((row) => {
      if (statusFilter !== 'all' && row.status !== statusFilter) return false;
      if (!q) return true;
      return row.teamName.toLowerCase().includes(q) || row.teamId.toLowerCase().includes(q);
    });
  }, [allRows, query, statusFilter]);

  async function handleConfirmRoundChange() {
    if (pendingRoundAction === null) return;
    setRoundBusy(true);
    setRoundError('');
    try {
      const res = await fetch(`${baseOrigin}/api/round1/admin/round`, {
        method: 'POST',
        headers: {
          ...authHeaders(),
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({ open: pendingRoundAction }),
      });
      if (!res.ok) {
        throw new Error(`Failed to update round state (${res.status})`);
      }
      const updated = (await res.json()) as RoundState;
      setRoundState(updated);
      setPendingRoundAction(null);
    } catch (error) {
      setRoundError(error instanceof Error ? error.message : 'Failed to update round state');
    } finally {
      setRoundBusy(false);
    }
  }

  async function handleExportCsv() {
    setExporting(true);
    setExportError('');
    try {
      const res = await fetch(`${baseOrigin}/api/leaderboard/export`, {
        headers: authHeaders(),
        credentials: 'include',
      });
      if (!res.ok) {
        throw new Error(`Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'crisis-room-standings.csv';
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  }

  const filterTabs: Array<{ key: StatusFilter; label: string; count: number }> = [
    { key: 'all', label: 'All', count: allRows.length },
    { key: 'completed', label: 'Completed', count: completed.length },
    { key: 'in_progress', label: 'Active', count: inProgress.length },
    { key: 'not_started', label: 'Not Started', count: notStarted.length },
  ];

  return (
    <main className="cr-admin">
      <div className="cr-admin-inner">
        <header className="cr-admin-header">
          <div>
            <p className="cr-admin-eyebrow">Crisis Room · Organizer Console</p>
            <h1>
              Round 01 Administration<span>.</span>
            </h1>
            <p className="cr-admin-subtitle">
              Live team telemetry, round gate control &amp; official standings export
            </p>
          </div>

          <div className="cr-admin-actions">
            <div className="cr-admin-status" role="status" data-state={connection}>
              <i aria-hidden="true" />
              <span>
                {connection === 'live'
                  ? 'Live'
                  : connection === 'offline'
                    ? 'Disconnected'
                    : 'Connecting'}
              </span>
            </div>
            {roundState && (
              <button
                type="button"
                className={
                  roundState.open
                    ? 'cr-admin-btn cr-admin-btn-danger'
                    : 'cr-admin-btn cr-admin-btn-primary'
                }
                onClick={() => setPendingRoundAction(!roundState.open)}
                disabled={roundBusy}
              >
                {roundState.open ? 'Close Round' : 'Open Round'}
              </button>
            )}
            <a
              className="cr-admin-btn cr-admin-btn-secondary"
              href="/leaderboard"
              target="_blank"
              rel="noopener noreferrer"
            >
              Open Leaderboard ↗
            </a>
            <button
              type="button"
              className="cr-admin-btn cr-admin-btn-cobalt"
              onClick={handleExportCsv}
              disabled={exporting}
            >
              {exporting ? 'Exporting…' : 'Export CSV'}
            </button>
          </div>
        </header>

        <section className="cr-admin-control-bar" aria-label="Round status and team summary">
          <div className="cr-admin-round-state-wrap">
            <span className="cr-admin-round-label">Round 01 Gate</span>
            {roundState ? (
              <>
                <strong className="cr-admin-round-badge" data-open={roundState.open}>
                  {roundState.open ? 'Open to participants' : 'Closed (lobby waiting)'}
                </strong>
                {roundState.updatedAt && (
                  <span className="cr-admin-round-time">
                    Updated {formatClockTime(roundState.updatedAt)}
                  </span>
                )}
              </>
            ) : (
              <span className="cr-admin-round-time">Loading gate state…</span>
            )}
          </div>

          <dl className="cr-admin-counts">
            <div>
              <dt>Total</dt>
              <dd>{snapshot ? allRows.length : '-'}</dd>
            </div>
            <div>
              <dt>Completed</dt>
              <dd>{snapshot ? completed.length : '-'}</dd>
            </div>
            <div>
              <dt>Active</dt>
              <dd>{snapshot ? inProgress.length : '-'}</dd>
            </div>
            <div>
              <dt>Not Started</dt>
              <dd>{snapshot ? notStarted.length : '-'}</dd>
            </div>
          </dl>
        </section>

        {pendingRoundAction !== null && (
          <section className="cr-admin-confirm" role="alertdialog" aria-label="Confirm round state change">
            <p>
              {pendingRoundAction
                ? 'Confirm opening Round 01? Waiting teams will immediately enter the hunt and unlock Clue 01.'
                : 'Confirm closing Round 01? Participants will be blocked from viewing clues or submitting answers, while active team timers continue running.'}
            </p>
            <div className="cr-admin-confirm-actions">
              <button
                type="button"
                className={
                  pendingRoundAction
                    ? 'cr-admin-btn cr-admin-btn-primary'
                    : 'cr-admin-btn cr-admin-btn-danger'
                }
                onClick={handleConfirmRoundChange}
                disabled={roundBusy}
              >
                {roundBusy
                  ? 'Updating…'
                  : pendingRoundAction
                    ? 'Confirm Open Round'
                    : 'Confirm Close Round'}
              </button>
              <button
                type="button"
                className="cr-admin-btn cr-admin-btn-secondary"
                onClick={() => setPendingRoundAction(null)}
                disabled={roundBusy}
              >
                Cancel
              </button>
            </div>
          </section>
        )}

        {connection === 'offline' && (
          <p className="cr-admin-alert" role="alert">
            Connection lost. Telemetry may be outdated; reconnecting automatically where supported.
          </p>
        )}
        {roundError && (
          <p className="cr-admin-alert" role="alert">
            {roundError}
          </p>
        )}
        {exportError && (
          <p className="cr-admin-alert" role="alert">
            {exportError}
          </p>
        )}

        <section className="cr-admin-toolbar" aria-label="Filter and search teams">
          <label className="cr-admin-search">
            <span>Search team</span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by name or ID…"
            />
          </label>

          <div className="cr-admin-filters" role="group" aria-label="Filter by status">
            {filterTabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                className="cr-admin-filter"
                aria-pressed={statusFilter === tab.key}
                onClick={() => setStatusFilter(tab.key)}
              >
                {tab.label} <span>{snapshot ? tab.count : '-'}</span>
              </button>
            ))}
          </div>
        </section>

        {!snapshot ? (
          <section className="cr-admin-empty" aria-live="polite">
            <p>Waiting for live standings…</p>
          </section>
        ) : filteredRows.length === 0 ? (
          <section className="cr-admin-empty">
            <p>No teams match the current search or status filter.</p>
            {(query || statusFilter !== 'all') && (
              <button
                type="button"
                className="cr-admin-btn cr-admin-btn-secondary"
                onClick={() => {
                  setQuery('');
                  setStatusFilter('all');
                }}
              >
                Clear filters
              </button>
            )}
          </section>
        ) : (
          <div className="cr-admin-table-wrap">
            <table className="cr-admin-table">
              <thead>
                <tr>
                  <th scope="col">Rank</th>
                  <th scope="col">Team</th>
                  <th scope="col">Status</th>
                  <th scope="col">Clues Solved</th>
                  <th scope="col">Start Time</th>
                  <th scope="col">Elapsed Time</th>
                  <th scope="col">Completion Time</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => (
                  <tr key={row.teamId} data-status={row.status} data-leader={row.rank === 1}>
                    <td className="cr-admin-rank">
                      {row.rank === null ? '-' : String(row.rank).padStart(2, '0')}
                    </td>
                    <td>
                      <div className="cr-admin-team">
                        <strong>{row.teamName}</strong>
                        <span>{row.teamId}</span>
                      </div>
                    </td>
                    <td>
                      <span className="cr-admin-badge" data-status={row.status}>
                        {statusLabel(row.status)}
                      </span>
                    </td>
                    <td>
                      <ClueProgress
                        solved={row.solvedClues}
                        total={row.totalClues}
                        tone={progressTone(row.status)}
                      />
                    </td>
                    <td className="cr-admin-mono" title={row.startedAt ?? undefined}>
                      {formatClockTime(row.startedAt)}
                    </td>
                    <td className="cr-admin-mono cr-admin-elapsed">{formatTime(elapsed(row))}</td>
                    <td className="cr-admin-mono" title={row.completedAt ?? undefined}>
                      {formatClockTime(row.completedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <footer className="cr-admin-footer">
          <span>CRISIS ROOM / ORGANIZER DASHBOARD</span>
          <span>LIVE TELEMETRY · ROUND CONTROL · OFFICIAL EXPORT</span>
        </footer>
      </div>
    </main>
  );
}
