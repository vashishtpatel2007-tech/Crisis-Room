import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { DEMO_ROSTER } from '../api/mockServer';
import type { BidReceipt, BudgetInfo } from '../api/types';
import { linkRoundThreeTeam, RequestFailure, SignIn, openPreview, useEventSession } from '../../../../EventSession';
import { Arrow, Credits, Eyebrow, LiveTag, Notice } from '../../../../ui';
import { config, fmt } from '../config';
import { newToken, store, TEAM_TOKEN } from '../lib/session';
import { useResults } from '../lib/useResults';
import { Leaderboard } from './Leaderboard';

function PitchExchangeHeading({ children }: { children?: React.ReactNode }) {
  return <>
    <div className="page-head">
      <div><Eyebrow>Round 03</Eyebrow><h1 className="display">Pitch Exchange</h1></div>
      <div className="page-head__side">
        {children}
        {!openPreview && <a className="btn btn--ghost btn--sm" href="#/board">Live board</a>}
      </div>
    </div>
    <p className="dim">Use the Equity Coins earned from Round 2 XP to back the team on stage. Each bid can use up to 30% of your remaining budget.</p>
  </>;
}

export function Invest() {
  const [token, setToken] = useState(() => openPreview ? null : store.get(TEAM_TOKEN, sessionStorage));
  const [kicked, setKicked] = useState<string | null>(null);
  const { session, endSession, signIn } = useEventSession();
  const eventTeamToken = session?.profile.role === 'TEAM' && !config.mock ? session.accessToken : undefined;

  useEffect(() => {
    if (token || !eventTeamToken) return;
    let active = true;
    let timeout: ReturnType<typeof setTimeout>;
    const connect = () => linkRoundThreeTeam(eventTeamToken).then(linked => {
      if (active) { setToken(linked); setKicked(null); }
    }).catch((error: unknown) => {
      if (!active) return;
      if (error instanceof RequestFailure && error.status === 401) endSession();
      if (error instanceof RequestFailure && [401, 403].includes(error.status)) return;
      timeout = setTimeout(connect, 2000);
      setKicked((error as Error).message);
    });
    void connect();
    return () => { active = false; clearTimeout(timeout); };
  }, [endSession, eventTeamToken, token]);

  const logout = useCallback((reason?: string) => {
    store.set(TEAM_TOKEN, null, sessionStorage);
    endSession();
    setToken(null);
    setKicked(reason ?? null);
  }, [endSession]);

  if (openPreview && !token) return <main className="page"><div className="wrap">
    <PitchExchangeHeading />
    {!session ? <SignIn onLogin={signIn} /> : session.profile.role === 'ORGANIZER' ?
      <a className="btn btn--ghost" href="#/admin">Open event administration</a> :
      <section className="panel"><p>{kicked || 'Opening the team desk…'}</p>
      <button className="btn btn--ghost" onClick={() => logout()}>Sign out</button>
    </section>}
  </div></main>;
  if (!token)
    return (
      <Login
        notice={kicked}
        onLogin={(t) => {
          store.set(TEAM_TOKEN, t, sessionStorage);
          setKicked(null);
          setToken(t);
        }}
      />
    );
  return <Desk token={token} onLogout={logout} />;
}

/* ------------------------------------------------------------------ */

function Login({ onLogin, notice }: { onLogin: (token: string) => void; notice: string | null }) {
  const round = useResults();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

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
      <div className="wrap">
        <PitchExchangeHeading />
        <form
          className="sign-in-card"
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) tryLogin(value.trim());
          }}
        >
          <h2 className="panel__title"><label htmlFor="team-token">Team access token</label></h2>
          <p className="dim">The organizers gave each team its own token. Paste yours here.</p>
          <div className="field">
            <input
              id="team-token"
              className="input"
              type="password"
              autoComplete="off"
              placeholder="paste token"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </div>
          <button className="btn btn--ink btn--block" disabled={busy || !value.trim() || !round.started || !round.online}>
            {busy ? 'Checking…' : 'Enter desk'} <Arrow />
          </button>
        </form>
        {!round.started && <Notice kind="warn">{round.loaded ? 'Waiting for the admin to start Round 3.' : 'Checking Round 3 status…'}</Notice>}
        {(err || notice) && <Notice kind="err">{err || notice}</Notice>}
        {!config.mock && <p><a href="#/round-2">Sign in with your event account</a></p>}

        {config.mock && (
          <div className="panel" style={{ marginTop: 28 }}>
            <p className="mono-label dim" style={{ margin: 0 }}>
              Demo mode · log in as
            </p>
            <div className="demo-list">
              {DEMO_ROSTER.map((t) => (
                <button key={t.teamId} className="pill" disabled={busy || !round.started || !round.online} onClick={() => tryLogin(t.token)}>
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

type Pending = { key: string; target: string; name: string; version: number; amount: number };
type Msg = { kind: 'ok' | 'err' | 'warn'; text: string } | null;

function Desk({ token, onLogout }: { token: string; onLogout: (reason?: string) => void }) {
  const live = useResults(token);
  const [budget, setBudget] = useState<BudgetInfo | null>(null);
  const [budgetError, setBudgetError] = useState('');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const pendingKey = `r3.pending.${token}`;
  const [pending, setPending] = useState<Pending | null>(() => {
    try {
      return JSON.parse(store.get(pendingKey, sessionStorage) ?? 'null') as Pending | null;
    } catch {
      return null;
    }
  });
  const [receipt, setReceipt] = useState<BidReceipt | null>(null);
  const budgetRequest = useRef(0);

  const loadBudget = useCallback(async () => {
    const id = ++budgetRequest.current;
    try {
      const data = await api.budget(token);
      if (id !== budgetRequest.current) return;
      setBudget(data);
      setBudgetError('');
    } catch (e) {
      if (id !== budgetRequest.current) return;
      if ((e as ApiError).status === 401) onLogout('Your token was rejected. Log in again.');
      else setBudgetError((e as Error).message);
    }
  }, [token, onLogout]);

  useEffect(() => {
    loadBudget();
    const t = setInterval(loadBudget, config.pollMs);
    return () => { clearInterval(t); budgetRequest.current++; };
  }, [loadBudget]);

  useEffect(() => {
    setAmount('');
  }, [live.pitch?.version]);

  const pitch = live.pitch;
  const isOwnPitch = !!budget && pitch?.teamId === budget.teamId;
  const canBid = !!pitch && !!budget && !isOwnPitch && live.online && !budgetError;
  const history = budget?.bids ?? [];
  const name = (id: string) => live.teams.find((t) => t.teamId === id)?.name ?? (pitch?.teamId === id ? pitch.name : id);

  const wholeOk = /^\d+$/.test(amount.trim()) && Number.isSafeInteger(Number(amount)) && Number(amount) > 0;
  const value = wholeOk ? Number(amount) : 0;
  const overMax = budget != null && wholeOk && value > budget.maxBid;
  const exhausted = budget != null && budget.maxBid <= 0;
  const spent = budget ? budget.startingBudget - budget.remainingBudget : 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!pitch || !canBid || pending || busy) return;
    if (!wholeOk) {
      setMsg({ kind: 'err', text: 'Enter a whole number of credits, greater than zero.' });
      return;
    }
    await send({ key: newToken(), target: pitch.teamId, name: pitch.name, version: pitch.version, amount: value });
  }

  const submitting = useRef(false);
  async function send(bid: Pending) {
    if (submitting.current) return;
    submitting.current = true;
    setPending(bid);
    store.set(pendingKey, JSON.stringify(bid), sessionStorage);
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.placeBid(token, bid.target, bid.version, bid.amount, bid.key);
      setPending(null);
      store.set(pendingKey, null, sessionStorage);
      setReceipt(r);
      setAmount('');
      await Promise.all([loadBudget(), live.refresh()]);
    } catch (err) {
      const ae = err as ApiError;
      setReceipt(null);
      if (ae.code === 'NETWORK' || ae.status >= 500) {
        setMsg({ kind: 'warn', text: 'The server could not confirm this bid. Retry the same bid to check its outcome.' });
        return;
      }
      setPending(null);
      store.set(pendingKey, null, sessionStorage);
      if (ae.status === 401) return onLogout('Your token was rejected. Log in again.');
      if (ae.cap) setBudget((b) => (b ? { ...b, remainingBudget: ae.cap!.remainingBudget, maxBid: ae.cap!.maxBid } : b));
      setMsg({ kind: 'err', text: ae.message });
      await Promise.all([loadBudget(), live.refresh()]);
    } finally {
      submitting.current = false;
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
        <PitchExchangeHeading>
          <LiveTag online={live.online} />
          <button className="btn btn--ghost btn--sm" onClick={() => onLogout()}>Log out</button>
        </PitchExchangeHeading>
        {budget && <h2 className="panel__title">{budget.name}</h2>}
        {budgetError && <Notice kind="err">{budgetError}</Notice>}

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
                  <span className="step-no">01</span>Now pitching
                </h2>
              </div>
              {pitch ? (
                <div className="target is-on">
                  <strong className="target__name">{pitch.name}</strong>
                  <span className="target__sub">Raised {fmt(pitch.totalInvestment)} {config.unit}</span>
                </div>
              ) : <p className="dim">{live.closed ? 'Round 3 has ended.' : live.loaded ? 'Waiting for the organizer to open a pitch.' : 'Loading pitch status…'}</p>}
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
                  onChange={(e) => setAmount(e.target.value)}
                  disabled={busy || exhausted || !canBid || !!pending}
                  aria-label="Amount in credits"
                />
                <span>{config.unit}</span>
              </div>
              <div className="quick">
                {quick.map((q) => (
                  <button key={q.label} type="button" className={`pill ${q.max ? 'pill--max' : ''}`} disabled={busy || q.v <= 0 || !canBid || !!pending} onClick={() => setAmount(String(q.v))}>
                    {q.label}
                  </button>
                ))}
              </div>
              <button className="btn btn--primary btn--block btn--xl" disabled={!canBid || !wholeOk || busy || exhausted || !!pending}>
                {busy ? 'Placing bid…' : pitch ? `Invest ${wholeOk ? fmt(value) + ' ' : ''}in ${pitch.name}` : 'Waiting for a pitch'}
                {!busy && <Arrow />}
              </button>
              {overMax && <p className="hint hint--warn">That's above your current max of {fmt(budget!.maxBid)}. The server will reject it.</p>}
              {exhausted && <p className="hint hint--warn">Your budget is used up: the 30% cap rounds down to zero.</p>}
              {isOwnPitch && <p className="hint">Your team is pitching. Other teams can invest now.</p>}
              {pending && !busy && (
                <button className="btn btn--ghost" type="button" onClick={() => send(pending)}>
                  Retry {fmt(pending.amount)} {config.unit} bid for {pending.name}
                </button>
              )}
              {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
              {receipt && !history.some((bid) => bid.bidId === receipt.bidId && bid.voided) && (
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
            {!openPreview && <section className="panel">
              <div className="panel__head">
                <h2 className="panel__title">Investment standings</h2>
                <span className="mono-label dim">{fmt(live.total)} invested</span>
              </div>
              {live.published ? <Leaderboard rows={live.teams} flash={live.flash} me={budget?.teamId} highlight={pitch?.teamId} /> :
                <p className="dim">Leaderboard is hidden until the organizer displays it.</p>}
            </section>}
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
                        <span className="mono-label">#{h.bidId}</span> → {name(h.targetTeamId)}{h.voided ? ' · Voided' : ''}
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
