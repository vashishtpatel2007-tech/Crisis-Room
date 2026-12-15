import type { ResultRow } from '../api/types';
import { fmt } from '../config';

const BAR = ['var(--yellow)', 'var(--red)', 'var(--blue)'];

export function Leaderboard({
  rows,
  flash,
  me,
  highlight,
  big,
}: {
  rows: ResultRow[];
  flash: Set<string>;
  me?: string;
  highlight?: string | null;
  big?: boolean;
}) {
  if (!rows.length) return <p className="dim">Waiting for the round to start…</p>;
  const top = Math.max(1, ...rows.map((r) => r.totalInvestment));
  return (
    <ol className={`lb ${big ? 'lb--big' : ''}`}>
      {rows.map((r, i) => (
        <li
          key={r.teamId}
          className={[flash.has(r.teamId) && 'is-flash', r.teamId === me && 'is-me', r.teamId === highlight && 'is-stage'].filter(Boolean).join(' ')}
        >
          <span className="lb__rank">{String(i + 1).padStart(2, '0')}</span>
          <span className="lb__name">{r.name}</span>
          <span className="lb__amt credits">{fmt(r.totalInvestment)}</span>
          <span className="lb__bar">
            <i style={{ width: `${(r.totalInvestment / top) * 100}%`, background: BAR[i % 3] }} />
          </span>
        </li>
      ))}
    </ol>
  );
}
