import { Arrow, Eyebrow, Marquee } from '../../../../ui';

export function Landing() {
  return (
    <main>
      <section className="hero">
        <div className="hero__block hero__block--a" />
        <div className="hero__block hero__block--b" />
        <div className="hero__block hero__block--c" />
        <div className="wrap">
          <div className="hero__in">
            <span className="chip">
              <b>Round 03</b> Pitch Exchange
            </span>
            <h1 className="display wordmark">
              <span>Crisis</span>{' '}
              <span className="y">Room</span>
            </h1>
            <p className="tagline">
              <b>BMSIT × IIC</b> · A three-round startup simulation
            </p>
            <p className="lede">
              Teams pitch one at a time. Every other team backs the ones they believe in with the budget they earned in
              Round 2. The leaderboard updates live, and the most-backed team wins the room.
            </p>
            <div className="cta">
              <a className="btn btn--primary" href="#/invest">
                Open team desk <Arrow />
              </a>
              <a className="btn btn--ghost" href="#/board">
                Live board
              </a>
            </div>
            <dl className="meta">
              <div>
                <dt>Budget</dt>
                <dd>From R2 XP</dd>
              </div>
              <div>
                <dt>Per bid cap</dt>
                <dd>30% of balance</dd>
              </div>
              <div>
                <dt>Results</dt>
                <dd>Live</dd>
              </div>
            </dl>
          </div>
        </div>
      </section>

      <Marquee items={['Pitch on stage', 'Invest live', 'Max 30% per bid', 'Budgets from Round 2 XP', 'Most-backed team wins']} />

      <section className="sec sec--cream">
        <div className="wrap">
          <div className="sec-head">
            <Eyebrow dark>How it works</Eyebrow>
            <h2 className="sec-title">Three moves. One room.</h2>
            <p>Each team gets a single screen: who's on stage, what you have left, and one button to back them.</p>
          </div>
          <div className="steps">
            <article className="pcard pcard--y">
              <span className="pcard__num">01</span>
              <span className="pcard__tag">On stage</span>
              <h3>Teams pitch</h3>
              <p>One team at a time takes the stage while the rest of the room listens and decides.</p>
              <i className="pcard__lip" />
            </article>
            <article className="pcard pcard--r">
              <span className="pcard__num">02</span>
              <span className="pcard__tag">Your desk</span>
              <h3>You invest</h3>
              <p>Back the team on stage with part of your budget. No single bid can be more than 30% of what you have left.</p>
              <i className="pcard__lip" />
            </article>
            <article className="pcard pcard--b">
              <span className="pcard__num">03</span>
              <span className="pcard__tag">Big screen</span>
              <h3>Board moves</h3>
              <p>Every accepted bid lands on the live leaderboard. The most-backed team takes the round.</p>
              <i className="pcard__lip" />
            </article>
          </div>
        </div>
      </section>

      <section className="sec">
        <div className="wrap">
          <div className="sec-head">
            <Eyebrow>Fair play</Eyebrow>
            <h2 className="sec-title">The rules the server enforces</h2>
          </div>
          <dl className="rules">
            <div className="fact">
              <dt>Starting budget</dt>
              <dd>
                Earned in R2
                <small>Higher Round 2 XP means more credits to invest.</small>
              </dd>
            </div>
            <div className="fact">
              <dt>Per bid</dt>
              <dd>
                30% cap
                <small>Each bid is capped at 30% of your remaining balance.</small>
              </dd>
            </div>
            <div className="fact">
              <dt>Amounts</dt>
              <dd>
                Whole credits
                <small>Bids are positive whole numbers. No decimals.</small>
              </dd>
            </div>
            <div className="fact">
              <dt>Final</dt>
              <dd>
                No take-backs
                <small>Accepted bids count straight away on the leaderboard.</small>
              </dd>
            </div>
          </dl>
        </div>
      </section>
    </main>
  );
}
