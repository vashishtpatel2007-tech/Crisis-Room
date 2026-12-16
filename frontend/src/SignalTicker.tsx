type SignalTickerProps = { variant?: 'team' | 'organizer' | 'login' };

const messages = {
  team: ['ROUND 02', 'BUSINESS CONTEXT', 'BUSINESS GROWTH', 'MAKE THE CALL', 'OWN THE OUTCOME'],
  organizer: ['ROUND 02', 'TEAM PERFORMANCE', 'QUESTION CONTROL', 'LIVE SIMULATION', 'DECISIONS IN MOTION'],
  login: ['ROUND 02', 'BUSINESS SIMULATION', 'THINK CLEARLY', 'DECIDE BOLDLY', 'RESPOND WITH PURPOSE'],
};

export default function SignalTicker({ variant = 'team' }: SignalTickerProps) {
  const items = messages[variant];
  const content = [...items, ...items];
  return <div className={`signal-ticker signal-ticker-${variant}`} aria-label="Round 2 simulation highlights">
    <div className="signal-ticker-track" aria-hidden="true">{content.map((message, index) => <span key={`${message}-${index}`}>{message}<i>✦</i></span>)}</div>
  </div>;
}
