import { useState, type ReactNode } from 'react';
import { config } from '../config';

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
  ['#/invest', 'Invest'],
  ['#/board', 'Live board'],
  ['#/admin', 'Organizer'],
] as const;

export function Nav({ route }: { route: string }) {
  const [open, setOpen] = useState(false);
  return (
    <header className={`nav ${open ? 'is-open' : ''}`}>
      <a className="brand" href="#/" onClick={() => setOpen(false)}>
        <BrandMark />
        <span className="brand__txt">
          Pitch Exchange
          <small>Round 03 · Live</small>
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
        <a className="btn btn--primary nav__btn" href="#/invest">
          Invest now <Arrow />
        </a>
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
      </div>
    </header>
  );
}

export function Marquee({ items }: { items: ReactNode[] }) {
  const list = items.length ? items : ['Round 03', 'Pitch Exchange'];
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
  return <div className={`notice notice--${kind}`}>{children}</div>;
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
        <span className="mono-label">Round 03 · Pitch Exchange</span>
        <span className="mono-label">Budgets from Round 2 XP · 30% cap per bid</span>
        {config.mock && <span className="mono-label foot__mock">Demo data · no backend</span>}
      </div>
    </footer>
  );
}
