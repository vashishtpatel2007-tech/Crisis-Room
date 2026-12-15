import { useState } from 'react';
import { Credits, Eyebrow, LiveTag, Marquee } from '../components/ui';
import { config, fmt } from '../config';
import { STAGE, store } from '../lib/session';
import { useResults } from '../lib/useResults';
import { Leaderboard } from './Leaderboard';

/** Projector screen. The organizer running it marks who's on stage (kept on this device only). */
export function Board() {
  const live = useResults();
  const [stage, setStage] = useState(() => store.get(STAGE, sessionStorage));
  const choose = (id: string | null) => {
    setStage(id);
    store.set(STAGE, id, sessionStorage);
  };
  const onStage = live.teams.find((t) => t.teamId === stage) ?? null;

  const ticker = live.moves.map((m) => (
    <>
      +{fmt(m.delta)} {config.unit} <b>→</b> {m.name}
    </>
  ));

  return (
    <main>
      <Marquee items={ticker.length ? ticker : ['Live results', 'Pitch Exchange', 'Round 03', 'Bids land here']} />
      <div className="page">
        <div className="wrap">
          <div className="page-head">
            <div>
              <Eyebrow>Round 03 · big screen</Eyebrow>
              <h1 className="display">Live board</h1>
            </div>
            <div className="page-head__side">
              <LiveTag online={live.online} />
            </div>
          </div>

          <div className="board">
            <div>
              <section className="poster-card">
                <p className="mono-label" style={{ margin: 0 }}>
                  Now pitching
                </p>
                <h2 className="display stage__name" style={{ ['--fit' as string]: `${Math.min(6, 30 / Math.max(4, (onStage?.name ?? 'Up next…').length))}vw` }}>{onStage ? onStage.name : 'Up next…'}</h2>
                {onStage && (
                  <>
                    <p className="mono-label" style={{ margin: 0 }}>
                      Raised so far
                    </p>
                    <Credits className="stage__amt" n={fmt(onStage.totalInvestment)} />
                  </>
                )}
                <div className="stage__pick">
                  {live.teams.map((t) => (
                    <button key={t.teamId} className={`pill ${t.teamId === stage ? 'is-on' : ''}`} onClick={() => choose(t.teamId === stage ? null : t.teamId)}>
                      {t.name}
                    </button>
                  ))}
                </div>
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
              <Leaderboard rows={live.teams} flash={live.flash} highlight={stage} big />
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}
