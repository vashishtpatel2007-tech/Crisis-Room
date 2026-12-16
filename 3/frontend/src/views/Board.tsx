import { openPreview } from '../../../../EventSession';
import { useState } from 'react';
import { api } from '../api/client';
import { Credits, Eyebrow, LiveTag, Marquee, Notice } from '../../../../ui';
import { config, fmt } from '../config';
import { ADMIN_TOKEN, store } from '../lib/session';
import { useResults } from '../lib/useResults';
import { Leaderboard } from './Leaderboard';

export function Board() {
  const [token] = useState(() => openPreview ? undefined : store.get(ADMIN_TOKEN, sessionStorage) ?? undefined);
  const live = useResults(token);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const onStage = live.pitch;

  async function toggleLeaderboard() {
    if (!token) return;
    setBusy(true);
    setError('');
    try {
      await api.setPublished(token, !live.published);
      await live.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const ticker = (live.published ? live.moves : []).map((m) => (
    <>
      +{fmt(m.delta)} {config.unit} <b>→</b> {m.name}
    </>
  ));

  return (
    <main>
      <Marquee items={ticker.length ? ticker : ['Live results', 'Crisis Room', 'Round 03', 'Bids land here']} />
      <div className="page">
        <div className="wrap">
          <div className="page-head">
            <div>
              <Eyebrow>Crisis Room · Round 03</Eyebrow>
              <h1 className="display">Live board</h1>
            </div>
            <div className="page-head__side">
              <LiveTag online={live.online} />
              {live.isOrganizer && (
                <button className="btn btn--primary" disabled={busy || !live.started || !live.online} onClick={toggleLeaderboard}>
                  {live.published ? 'Hide Leaderboard' : 'Display Leaderboard'}
                </button>
              )}
            </div>
          </div>
          {error && <Notice kind="err">{error}</Notice>}
          {!live.published ? (
            <section className="panel">
              <h2 className="panel__title">{live.loaded ? 'Leaderboard is hidden' : 'Waiting for the server…'}</h2>
            </section>
          ) : (
          <div className="board">
            <div>
              <section className="poster-card">
                <p className="mono-label" style={{ margin: 0 }}>
                  Now pitching
                </p>
                <h2 className="display stage__name" style={{ ['--fit' as string]: `${Math.min(6, 30 / Math.max(4, (onStage?.name ?? 'Up next…').length))}vw` }}>{onStage ? onStage.name : live.closed ? 'Round ended' : 'Up next…'}</h2>
                {onStage && (
                  <>
                    <p className="mono-label" style={{ margin: 0 }}>
                      Raised so far
                    </p>
                    <Credits className="stage__amt" n={fmt(onStage.totalInvestment)} />
                  </>
                )}
              </section>
              <dl className="pool">
                <div>
                  <dt>Total invested</dt>
                  <dd className="credits">{fmt(live.total)}</dd>
                </div>
                <div>
                  <dt>Teams</dt>
                  <dd className="credits">{live.teams.length}</dd>
                </div>
              </dl>
            </div>

            <section className="panel">
              <div className="panel__head">
                <h2 className="panel__title">Leaderboard</h2>
                <span className="mono-label dim">Updates every {Math.round(config.pollMs / 1000)}s</span>
              </div>
              <Leaderboard rows={live.teams} flash={live.flash} highlight={onStage?.teamId} big />
            </section>
          </div>
          )}
        </div>
      </div>
    </main>
  );
}
