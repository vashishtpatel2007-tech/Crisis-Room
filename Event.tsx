import { activeRoundLink, useEventProgress } from './EventProgress';
import { rankHuntTeams, useHuntOverview } from './1/RoundOne';
import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { openPreview } from './EventSession';
import { getRoundTwoResults } from './2/frontend/src/RoundTwo';
import { Arrow, Marquee } from './ui';
import { useResults } from './3/frontend/src/lib/useResults';
import { config, fmt } from './3/frontend/src/config';

const rounds = [
  {
    number: '01',
    title: 'Treasure Hunt',
    path: '#/round-1',
    color: 'y',
    description: 'Work through a timed treasure hunt one clue at a time. Download the materials for each clue and submit the correct answer to unlock the next one.',
  },
  {
    number: '02',
    title: 'Business Crisis',
    path: '#/round-2',
    color: 'r',
    description: 'Take on a business domain, track your company’s progress, and respond to timed crises. Your answers shape the follow-up questions.',
  },
  {
    number: '03',
    title: 'Pitch Exchange',
    path: '#/round-3',
    color: 'b',
    description: 'Pitch your company and use Equity Coins, earned from your Round 2 XP, to invest in other teams. Each bid can use up to 30% of your remaining balance.',
  },
] as const;

export function EventHome() {
  const entry = activeRoundLink(useEventProgress());
  return (
    <main>
      <section className="hero">
        <div className="hero__block hero__block--a" />
        <div className="hero__block hero__block--b" />
        <div className="hero__block hero__block--c" />
        <div className="wrap">
          <div className="hero__in">
            <h1 className="display wordmark"><span>Crisis</span>{' '}<span className="y">Room</span></h1>
            <p className="tagline"><b>BMSIT × IIC</b> · A three-round startup simulation</p>
            <p className="lede">
              Solve clues in a timed hunt, work through business crises, then pitch your company and invest in the other teams.
            </p>
          </div>
        </div>
      </section>

      <Marquee items={['Solve the questions', 'Respond to the crisis', 'Pitch on stage', 'Invest live']} />

      <section className="sec sec--cream" aria-labelledby="event-rounds">
        <div className="wrap">
          <div className="sec-head">
            <h2 id="event-rounds" className="sec-title">The three rounds</h2>
          </div>
          <div className="steps">
            {rounds.map((round) => (
              <a className={`pcard pcard--${round.color}`} href={round.path} key={round.number}>
                <span className="pcard__tag">Round {round.number}</span>
                <h3>{round.title}</h3>
                <p>{round.description}</p>
                <i className="pcard__lip" />
              </a>
            ))}
          </div>
          <div className="event-start">
            <a className="btn btn--primary" href={entry}>Start <Arrow /></a>
          </div>
        </div>
      </section>
    </main>
  );
}

type RankingRow = { id: string; name: string; score: number | null; time?: number | null; label: string; detail?: string };

function formatFinish(milliseconds: number) {
  const minutes = Math.floor(milliseconds / 60000);
  const seconds = ((milliseconds % 60000) / 1000).toFixed(3).padStart(6, '0');
  return `${minutes}:${seconds}`;
}

function Ranking({ rows, metric, empty }: { rows: RankingRow[]; metric: string; empty: string }) {
  if (!rows.length) return <p className="scoreboard-empty">{empty}</p>;
  return <>
    <div className="scoreboard-columns" aria-hidden="true">
      <span>Rank</span><span>Team</span><span>{metric}</span>
    </div>
    <ol className="scoreboard-list">
      {rows.map(row => {
        const rank = row.score === null ? undefined
          : rows.findIndex(candidate => candidate.score === row.score && candidate.time === row.time) + 1;
        return <li className="scoreboard-row" key={row.id} value={rank} data-rank={rank}>
          <span className="scoreboard-rank" aria-label={rank ? `Rank ${rank}` : 'Unranked'}>
            {rank !== undefined && rank <= 3 && <span className="scoreboard-trophy" aria-hidden="true" />}
            <span>{rank ?? '–'}</span>
          </span>
          <strong className="scoreboard-team">{row.name}</strong>
          <span className="scoreboard-score">{row.label}
            {row.detail && <small>{row.detail}</small>}
          </span>
        </li>;
      })}
    </ol>
  </>;
}

function useRoundTwoStandings() {
  const [data, setData] = useState<Awaited<ReturnType<typeof getRoundTwoResults>>>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const lifecycle = new AbortController();
    const socket = config.mock || openPreview ? undefined : io('/event-display', {
      path: '/round2/socket.io', transports: ['polling', 'websocket'],
    });
    let timer: ReturnType<typeof setTimeout>;
    let inFlight = false;
    let pending = false;
    async function refresh() {
      if (inFlight) { pending = true; return; }
      clearTimeout(timer);
      inFlight = true;
      try {
        const next = await getRoundTwoResults(AbortSignal.any([lifecycle.signal, AbortSignal.timeout(5000)]));
        if (!lifecycle.signal.aborted) { setData(next); setError(false); }
      } catch {
        if (!lifecycle.signal.aborted) setError(true);
      } finally {
        inFlight = false;
        if (!lifecycle.signal.aborted) {
          timer = setTimeout(refresh, pending ? 0 : 2000);
          pending = false;
        }
      }
    }
    socket?.on('connect', refresh);
    socket?.on('round2:standings-changed', refresh);
    void refresh();
    return () => { lifecycle.abort(); socket?.disconnect(); clearTimeout(timer); };
  }, []);
  return { data, error };
}

export function EventLeaderboard() {
  const currentRound = activeRoundLink(useEventProgress());
  const live = useResults();
  const hunt = useHuntOverview();
  const roundTwo = useRoundTwoStandings();

  const total = hunt.data?.questionCount ?? hunt.data?.clueCount;
  const huntRows = rankHuntTeams(hunt.data?.published ? hunt.data.teams : [], total).map(team => ({
    id: team.id, name: team.name, score: team.solved || null, time: team.solveElapsedMs,
    label: total == null ? `${team.solved} solved` : `${team.solved} / ${total} solved`,
    detail: team.solveElapsedMs == null
      ? (hunt.data?.status === 'ENDED' ? 'Did not finish' : team.state === 'IN_PROGRESS' ? 'In progress' : 'Waiting')
      : formatFinish(team.solveElapsedMs),
  }));
  const scores = [
    { rows: huntRows, published: hunt.data?.published, loaded: !!hunt.data, error: !!hunt.error },
    {
      rows: roundTwo.data?.teams.map(team => ({
        id: team.teamId, name: team.name, score: team.round2Xp, label: `${fmt(team.round2Xp)} XP`,
      })).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)) ?? [],
      published: roundTwo.data?.published, loaded: !!roundTwo.data, error: roundTwo.error,
    },
    {
      rows: (live.published ? live.teams : []).map(team => ({
        id: team.teamId, name: team.name, score: team.totalInvestment, label: `${fmt(team.totalInvestment)} ${config.unit}`,
      })).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)),
      published: live.published, loaded: live.loaded, error: live.failed,
    },
  ];

  const index = live.started || currentRound === '#/round-3' ? 2 : currentRound === '#/round-2' ? 1 : 0;
  const round = rounds[index];
  const { rows, published, loaded, error } = scores[index];
  const empty = !loaded ? (error ? 'Standings unavailable. Reconnecting…' : 'Loading standings…')
    : published ? 'No teams are registered for this round.' : 'Standings are hidden.';
  return <main className="scoreboard">
    <div className="scoreboard-inner">
      <h1 className="display scoreboard-heading">Leaderboard</h1>
      <section className="scoreboard-round" data-round={round.number} aria-labelledby="ranking-round">
        <h2 id="ranking-round">Round {round.number} · {round.title}</h2>
        {loaded && error && <p className="scoreboard-connection" role="status">Connection interrupted. Reconnecting…</p>}
        <Ranking key={round.number} rows={rows} empty={empty} metric={['Questions solved', 'XP', 'Investment'][index]} />
      </section>
    </div>
  </main>;
}
