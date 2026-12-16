import { useState, type ReactNode } from 'react';
import { config } from './3/frontend/src/config';

export function Arrow() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden>
      <path d="M4 12h15M13 6l6 6-6 6" />
    </svg>
  );
}

export function BrandMark() {
  return (
    <svg className="brand__mark" viewBox="0 0 34 34" aria-hidden>
      <circle cx="13" cy="13" r="9" stroke="var(--yellow)" />
      <circle cx="21" cy="13" r="9" stroke="var(--red)" />
      <circle cx="17" cy="21" r="9" stroke="var(--blue)" />
    </svg>
  );
}

const LINKS = [
  ['#/', 'Home'],
  ['#/round-1', 'Round 1'],
  ['#/round-2', 'Round 2'],
  ['#/round-3', 'Round 3'],
  ['#/admin', 'Organizer'],
] as const;

const LEADERBOARD = '#/leaderboard';

export function Nav({ route, showLeaderboard = true }: { route: string; showLeaderboard?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <header className={`nav ${open ? 'is-open' : ''}`}>
      <a className="brand" href="#/" onClick={() => setOpen(false)}>
        <BrandMark />
        <span className="brand__txt">
          Crisis Room
          <small>BMSIT × IIC</small>
        </span>
      </a>
      <nav className="nav__links">
        {LINKS.map(([href, label]) => (
          <a key={href} href={href} className={route === href ? 'is-active' : ''}>
            {label}
          </a>
        ))}
      </nav>
      <div className="nav__actions">
        {showLeaderboard && <a className="btn btn--primary nav__btn" href={LEADERBOARD} aria-current={route === LEADERBOARD ? 'page' : undefined}>
          Leaderboard <Arrow />
        </a>}
        <button className={`nav__toggle ${open ? 'is-open' : ''}`} aria-label="Menu" onClick={() => setOpen(!open)}>
          <span />
          <span />
        </button>
      </div>
      <div className={`nav__drawer ${open ? 'is-open' : ''}`}>
        {LINKS.map(([href, label]) => (
          <a key={href} href={href} onClick={() => setOpen(false)}>
            {label}
          </a>
        ))}
        {showLeaderboard && <a href={LEADERBOARD} onClick={() => setOpen(false)} aria-current={route === LEADERBOARD ? 'page' : undefined}>
          Leaderboard
        </a>}
      </div>
    </header>
  );
}

export function Marquee({ items }: { items: ReactNode[] }) {
  const list = items.length ? items : ['Crisis Room', 'Pitch Exchange'];
  // Repeat so the strip is always wider than the screen, then double it for a seamless loop.
  const reps = Math.max(1, Math.ceil(8 / list.length));
  const row = Array.from({ length: reps }, () => list).flat();
  return (
    <div className="marquee" aria-hidden>
      <div className="marquee__track">
        {[...row, ...row].map((it, i) => (
          <span key={i}>
            {it}
            <i>✦</i>
          </span>
        ))}
      </div>
    </div>
  );
}

export function Eyebrow({ children, dark }: { children: ReactNode; dark?: boolean }) {
  return <div className={`eyebrow ${dark ? 'eyebrow--dark' : ''}`}>{children}</div>;
}

export function LiveTag({ online }: { online: boolean }) {
  return <span className={`live ${online ? '' : 'is-off'}`}>{online ? 'Live' : 'Offline · retrying'}</span>;
}

export function Notice({ kind, children }: { kind: 'ok' | 'err' | 'warn'; children: ReactNode }) {
  return <div role={kind === 'err' ? 'alert' : 'status'} className={`notice notice--${kind}`}>{children}</div>;
}

export function Credits({ n, className = '' }: { n: string; className?: string }) {
  return (
    <span className={`credits ${className}`}>
      {n}
      <small>{config.unit}</small>
    </span>
  );
}

export function Footer() {
  return (
    <footer className="foot">
      <div className="wrap foot__in">
        <span className="mono-label">Crisis Room · BMSIT × IIC</span>
        {config.mock && <span className="mono-label foot__mock">Demo data · no backend</span>}
      </div>
    </footer>
  );
}
