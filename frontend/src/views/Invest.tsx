import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { DEMO_ROSTER } from '../api/mockServer';
import type { BidReceipt, BudgetInfo } from '../api/types';
import { Arrow, Credits, Eyebrow, LiveTag, Notice } from '../components/ui';
import { config, fmt } from '../config';
import { newKey, store, TEAM_TOKEN } from '../lib/session';
import { useResults } from '../lib/useResults';
import { Leaderboard } from './Leaderboard';

export function Invest() {
  const [token, setToken] = useState(() => store.get(TEAM_TOKEN));
  const [kicked, setKicked] = useState<string | null>(null);

  const logout = useCallback((reason?: string) => {
    store.set(TEAM_TOKEN, null);
    setToken(null);
    setKicked(reason ?? null);
  }, []);

  if (!token)
    return (
      <Login
        notice={kicked}
        onLogin={(t) => {
          store.set(TEAM_TOKEN, t);
          setKicked(null);
          setToken(t);
        }}
      />
    );
  return <Desk token={token} onLogout={logout} />;
}

/* ------------------------------------------------------------------ */

function Login({ onLogin, notice }: { onLogin: (token: string) => void; notice: string | null }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(notice);

  async function tryLogin(t: string) {
    setBusy(true);
    setErr(null);
    try {
      await api.budget(t); // validates the token
      onLogin(t);
    } catch (e) {
      setErr((e as ApiError).status === 401 ? 'That token was not recognised. Check it with the organizers.' : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page">
      <div className="wrap login">
        <div className="page-head">
          <div>
            <Eyebrow>Team desk</Eyebrow>
            <h1 className="display">Log in</h1>
          </div>
        </div>
        <form
          className="poster-card"
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) tryLogin(value.trim());
          }}
        >
          <p className="mono-label">Team access token</p>
          <p style={{ margin: '6px 0 16px' }}>The organizers gave each team its own token. Paste yours here.</p>
          <div className="field">
            <input
              className="input"
              style={{ background: '#fff', color: 'var(--ink)', borderColor: 'var(--ink)' }}
              type="password"
              autoComplete="off"
              placeholder="paste token"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </div>
          <button className="btn btn--ink btn--block" disabled={busy || !value.trim()}>
            {busy ? 'Checking…' : 'Enter desk'} <Arrow />
          </button>
        </form>
        {err && <Notice kind="err">{err}</Notice>}

        {config.mock && (
          <div className="panel" style={{ marginTop: 28 }}>
            <p className="mono-label dim" style={{ margin: 0 }}>
              Demo mode · log in as
            </p>
            <div className="demo-list">
              {DEMO_ROSTER.map((t) => (
                <button key={t.teamId} className="pill" disabled={busy} onClick={() => tryLogin(t.token)}>
                  {t.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ */

type Pending = { key: string; target: string; amount: number };
type Msg = { kind: 'ok' | 'err' | 'warn'; text: string } | null;

function Desk({ token, onLogout }: { token: string; onLogout: (reason?: string) => void }) {
  const live = useResults();
  const [budget, setBudget] = useState<BudgetInfo | null>(null);
  const [target, setTarget] = useState<string | null>(() => sessionStorage.getItem('r3.target'));
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [receipt, setReceipt] = useState<BidReceipt | null>(null);
  const historyKey = budget ? `r3.history.${budget.teamId}` : null;
  const [history, setHistory] = useState<BidReceipt[]>([]);

  const loadBudget = useCallback(async () => {
    try {
      setBudget(await api.budget(token));
    } catch (e) {
      if ((e as ApiError).status === 401) onLogout('Your token was rejected. Log in again.');
    }
  }, [token, onLogout]);

  useEffect(() => {
    loadBudget();
    const t = setInterval(loadBudget, 15000);
    return () => clearInterval(t);
  }, [loadBudget]);

  useEffect(() => {
    if (historyKey) setHistory(JSON.parse(localStorage.getItem(historyKey) ?? '[]'));
  }, [historyKey]);

  const pick = (id: string) => {
    setTarget(id);
    sessionStorage.setItem('r3.target', id);
    setMsg(null);
  };

  const others = live.teams.filter((t) => t.teamId !== budget?.teamId);
  const targetRow = live.teams.find((t) => t.teamId === target && t.teamId !== budget?.teamId) ?? null;
  const name = (id: string) => live.teams.find((t) => t.teamId === id)?.name ?? id;

  const wholeOk = /^\d+$/.test(amount.trim()) && Number(amount) > 0;
  const value = wholeOk ? Number(amount) : 0;
  const overMax = budget != null && wholeOk && value > budget.maxBid;
  const exhausted = budget != null && budget.maxBid <= 0;
  const spent = budget ? budget.startingBudget - budget.remainingBudget : 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!targetRow || busy) return;
    if (!wholeOk) {
      setMsg({ kind: 'err', text: 'Enter a whole number of credits, greater than zero.' });
      return;
    }
    // Same bid retried after a network failure reuses its key so it can never be charged twice.
    const key = pending && pending.target === targetRow.teamId && pending.amount === value ? pending.key : newKey();
    setPending({ key, target: targetRow.teamId, amount: value });
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.placeBid(token, targetRow.teamId, value, key);
      setPending(null);
      setReceipt(r);
      setAmount('');
      setBudget((b) => (b ? { ...b, remainingBudget: r.remainingBudget } : b));
      if (historyKey) {
        const next = [r, ...history.filter((h) => h.bidId !== r.bidId)];
        setHistory(next);
        localStorage.setItem(historyKey, JSON.stringify(next));
      }
      loadBudget();
      live.refresh();
    } catch (err) {
      const ae = err as ApiError;
      setReceipt(null);
      if (ae.code === 'NETWORK') {
        setMsg({ kind: 'warn', text: "Couldn't confirm the bid: the connection dropped. Press Invest again to retry safely. You won't be charged twice." });
        return;
      }
      setPending(null);
      if (ae.status === 401) return onLogout('Your token was rejected. Log in again.');
      if (ae.cap) setBudget((b) => (b ? { ...b, remainingBudget: ae.cap!.remainingBudget, maxBid: ae.cap!.maxBid } : b));
      setMsg({ kind: 'err', text: ae.message });
    } finally {
      setBusy(false);
    }
  }

  const quick = budget
    ? [
        { label: '10%', v: Math.floor(budget.remainingBudget * 0.1) },
        { label: '20%', v: Math.floor(budget.remainingBudget * 0.2) },
        { label: `Max · ${fmt(budget.maxBid)}`, v: budget.maxBid, max: true },
      ]
    : [];

  return (
    <main className="page">
      <div className="wrap">
        <div className="page-head">
          <div>
            <Eyebrow>Team desk</Eyebrow>
            <h1 className="display">{budget?.name ?? '…'}</h1>
          </div>
          <div className="page-head__side">
            <LiveTag online={live.online} />
            <button className="btn btn--ghost btn--sm" onClick={() => onLogout()}>
              Log out
            </button>
          </div>
        </div>

        <div className="desk">
          <div>
            <section className="poster-card">
              <p className="mono-label" style={{ margin: 0 }}>
                Remaining budget
              </p>
              <div className="wallet__big">
                <Credits n={fmt(budget?.remainingBudget)} />
              </div>
              <div className="meter" aria-hidden>
                <i style={{ width: budget ? `${(budget.remainingBudget / Math.max(1, budget.startingBudget)) * 100}%` : '0%' }} />
              </div>
              <dl className="wallet__facts">
                <div>
                  <dt>Starting</dt>
                  <dd className="credits">{fmt(budget?.startingBudget)}</dd>
                </div>
                <div>
                  <dt>Invested</dt>
                  <dd className="credits">{fmt(spent)}</dd>
                </div>
                <div>
                  <dt>Max next bid</dt>
                  <dd className="credits">
                    <span className="hl">{fmt(budget?.maxBid)}</span>
                  </dd>
                </div>
              </dl>
            </section>

            <section className="panel" style={{ marginTop: 34 }}>
              <div className="panel__head">
                <h2 className="panel__title">
                  <span className="step-no">01</span>Who's on stage?
                </h2>
              </div>
              {!live.loaded ? (
                <p className="dim">Loading teams…</p>
              ) : others.length === 0 ? (
                <p className="dim">No other teams in the round yet.</p>
              ) : (
                <div className="targets">
                  {others.map((t) => (
                    <button key={t.teamId} type="button" className={`target ${t.teamId === target ? 'is-on' : ''}`} onClick={() => pick(t.teamId)}>
                      <span className="target__sub">{t.teamId === target ? '● On stage' : 'Select'}</span>
                      <span className="target__name">{t.name}</span>
                      <span className="target__sub">Raised {fmt(t.totalInvestment)}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <form className="panel" onSubmit={submit}>
              <div className="panel__head">
                <h2 className="panel__title">
                  <span className="step-no">02</span>Your investment
                </h2>
              </div>
              <div className="amount">
                <input
                  inputMode="numeric"
                  pattern="[0-9]*"
                  placeholder="0"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ''))}
                  disabled={busy || exhausted}
                  aria-label="Amount in credits"
                />
                <span>{config.unit}</span>
              </div>
              <div className="quick">
                {quick.map((q) => (
                  <button key={q.label} type="button" className={`pill ${q.max ? 'pill--max' : ''}`} disabled={busy || q.v <= 0} onClick={() => setAmount(String(q.v))}>
                    {q.label}
                  </button>
                ))}
              </div>
              <button className="btn btn--primary btn--block btn--xl" disabled={!targetRow || !wholeOk || busy || exhausted}>
                {busy ? 'Placing bid…' : targetRow ? `Invest ${wholeOk ? fmt(value) + ' ' : ''}in ${targetRow.name}` : 'Pick the team on stage'}
                {!busy && <Arrow />}
              </button>
              {overMax && <p className="hint hint--warn">That's above your current max of {fmt(budget!.maxBid)}. The server will reject it.</p>}
              {exhausted && <p className="hint hint--warn">Your budget is used up: the 30% cap rounds down to zero.</p>}
              {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
              {receipt && (
                <div className="receipt">
                  <span>Receipt #{receipt.bidId} · accepted</span>
                  <b>
                    {fmt(receipt.amount)} {config.unit} → {name(receipt.targetTeamId)}
                  </b>
                </div>
              )}
            </form>
          </div>

          <aside>
            <section className="panel">
              <div className="panel__head">
                <h2 className="panel__title">Live board</h2>
                <span className="mono-label dim">{fmt(live.total)} invested</span>
              </div>
              <Leaderboard rows={live.teams} flash={live.flash} me={budget?.teamId} highlight={targetRow?.teamId} />
            </section>
            <section className="panel">
              <div className="panel__head">
                <h2 className="panel__title">Your bids</h2>
                <span className="mono-label dim">{history.length}</span>
              </div>
              {history.length === 0 ? (
                <p className="dim" style={{ margin: 0 }}>
                  Nothing yet. Your receipts appear here.
                </p>
              ) : (
                <ul className="history">
                  {history.map((h) => (
                    <li key={h.bidId}>
                      <span>
                        <span className="mono-label">#{h.bidId}</span> → {name(h.targetTeamId)}
                      </span>
                      <span className="credits">{fmt(h.amount)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>
        </div>
      </div>
    </main>
  );
}
