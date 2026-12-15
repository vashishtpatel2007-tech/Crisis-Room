import { activeRoundLink, useEventProgress } from './EventProgress';
import { HuntStandings, useHuntOverview } from './1/RoundOne';
import { useEffect, useState } from 'react';
import { getRoundTwoResults } from './2/frontend/src/RoundTwo';
import { Arrow, Eyebrow } from './ui';
import { useResults } from './3/frontend/src/lib/useResults';
import { Leaderboard } from './3/frontend/src/views/Leaderboard';

const rounds = [
  {
    number: '01',
    title: 'Treasure Hunt',
    path: '#/round-1',
    color: 'y',
    description: 'Work through a timed treasure hunt one clue at a time. Download the materials for each clue and submit the correct answer to unlock the next one.',
    standings: 'Teams are ranked by how quickly they complete the hunt.',
  },
  {
    number: '02',
    title: 'Business Crisis',
    path: '#/round-2',
    color: 'r',
    description: 'Take on a business domain, track your company’s progress, and respond to timed crises. Your answers shape the follow-up questions.',
    standings: 'Earn XP for creativity, accuracy, and conciseness.',
  },
  {
    number: '03',
    title: 'Pitch Exchange',
    path: '#/round-3',
    color: 'b',
    description: 'Pitch your company and use Equity Coins, earned from your Round 2 XP, to invest in other teams. Each bid can use up to 30% of your remaining balance.',
    standings: 'Teams are ranked by total investment received.',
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

export function EventLeaderboard() {
  const live = useResults();
  const hunt = useHuntOverview();
  const [roundTwo, setRoundTwo] = useState<Awaited<ReturnType<typeof getRoundTwoResults>>>([]);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => getRoundTwoResults(controller.signal).then(setRoundTwo).catch(() => undefined);
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => { controller.abort(); clearInterval(timer); };
  }, []);
  return (
    <main className="page">
      <div className="wrap">
        <div className="page-head">
          <div><Eyebrow>Crisis Room</Eyebrow><h1 className="display">Leaderboard</h1></div>
        </div>
        {rounds.map((round) => (
          <section className="panel" key={round.number}>
            <h2 className="panel__title">Round {round.number} · {round.title}</h2>
            <p>{round.standings}</p>
            {round.number === '01' && hunt.data?.published && <HuntStandings teams={hunt.data.teams} />}
            {round.number === '02' && roundTwo.length > 0 && <ol>{roundTwo.map(team => <li key={team.teamId}>{team.name} · {team.round2Xp} XP</li>)}</ol>}
            {round.number === '03' && live.teams.length > 0
              ? <Leaderboard rows={live.teams} flash={live.flash} />
              : (round.number !== '02' || !roundTwo.length) && (round.number !== '01' || !hunt.data?.teams.length) && <p className="dim">{round.number === '03' && !live.loaded ? 'Checking for results…' : 'Standings will appear here when available.'}</p>}
            {round.number === '03' && <a className="btn btn--ghost btn--sm" href="#/board">Open Round 3 live board <Arrow /></a>}
          </section>
        ))}
      </div>
    </main>
  );
}
