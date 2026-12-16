import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { DEMO_ROSTER, MOCK_ADMIN_TOKEN, resetMock } from '../api/mockServer';
import type { BidRecord, RosterEntry, StartedTeam } from '../api/types';
import { Arrow, Eyebrow, LiveTag, Notice } from '../../../../ui';
import { config, fmt } from '../config';
import { ADMIN_TOKEN, newToken, store } from '../lib/session';
import { useResults } from '../lib/useResults';
import { Leaderboard } from './Leaderboard';

interface Row {
  teamId: string;
  name: string;
  xp: string;
  token: string;
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64);
const blank = (): Row => ({ teamId: '', name: '', xp: '', token: newToken() });

/** Mirrors the roster rules in API.md so mistakes show before submitting. The server still decides. */
function validate(rows: Row[], adminToken: string): string[] {
  const errs: string[] = [];
  if (!rows.length) errs.push('Add at least one team.');
  const ids = new Set<string>();
  const toks = new Set<string>();
  rows.forEach((r, i) => {
    const n = `Row ${i + 1}`;
    if (!ID_RE.test(r.teamId)) errs.push(`${n}: team ID must be 1–64 letters, digits, _ or -.`);
    if (!r.name.trim() || r.name.trim().length > 100) errs.push(`${n}: name must be 1–100 characters.`);
    if (!/^\d+$/.test(r.xp) || !Number.isSafeInteger(Number(r.xp))) errs.push(`${n}: Round 2 XP must be a whole number ≥ 0 within the supported range.`);
    if (!TOKEN_RE.test(r.token)) errs.push(`${n}: token must be 32–128 letters, digits, _ or -.`);
    if (ids.has(r.teamId)) errs.push(`${n}: duplicate team ID "${r.teamId}".`);
    if (toks.has(r.token)) errs.push(`${n}: duplicate token.`);
    if (r.token && r.token === adminToken) errs.push(`${n}: token must differ from the organizer token.`);
    ids.add(r.teamId);
    toks.add(r.token);
  });
  return errs;
}

function parseImport(text: string): Row[] {
  const t = text.trim();
  if (t.startsWith('[') || t.startsWith('{')) {
    const data = JSON.parse(t);
    const list: any[] = Array.isArray(data) ? data : data.teams;
    return list.map((x) => ({
      teamId: String(x.teamId ?? slug(String(x.name ?? ''))),
      name: String(x.name ?? ''),
      xp: String(x.round2Xp ?? x.xp ?? ''),
      token: String(x.token ?? newToken()),
    }));
  }
  // CSV: name,xp  or  teamId,name,xp[,token]
  return t
    .split(/\r?\n/)
    .map((l) => l.split(',').map((c) => c.trim()))
    .filter((c) => c.some(Boolean) && !['name,xp', 'teamid,name,xp', 'teamid,name,xp,token'].includes(c.join(',').toLowerCase()))
    .map((c) =>
      c.length === 2
        ? { teamId: slug(c[0]), name: c[0], xp: c[1], token: newToken() }
        : { teamId: c[0], name: c[1], xp: c[2], token: c[3] || newToken() },
    );
}

function download(rows: Row[], started: StartedTeam[]) {
  const by = new Map(started.map((s) => [s.teamId, s]));
  const csv = ['teamId,name,round2Xp,startingBudget,token', ...rows.map((r) => [r.teamId, `"${r.name.replace(/"/g, '""')}"`, r.xp, by.get(r.teamId)?.startingBudget ?? '', r.token].join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'round3-team-tokens.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

export function Admin({ eventToken }: { eventToken?: string }) {
  const [adminToken, setAdminToken] = useState(() => store.get(ADMIN_TOKEN, sessionStorage) ?? (config.mock ? MOCK_ADMIN_TOKEN : ''));
  const token = eventToken ?? adminToken.trim();
  const live = useResults(token || undefined);
  const [rows, setRows] = useState<Row[]>(() =>
    config.mock ? DEMO_ROSTER.map((r) => ({ teamId: r.teamId, name: r.name, xp: String(r.round2Xp), token: r.token })) : [blank(), blank()],
  );
  const [importText, setImportText] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [errs, setErrs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [started, setStarted] = useState<StartedTeam[] | null>(null);
  const [selectedPitch, setSelectedPitch] = useState('');
  const [commandBusy, setCommandBusy] = useState(false);
  const [commandError, setCommandError] = useState('');
  const [bids, setBids] = useState<BidRecord[]>([]);
  const [bidError, setBidError] = useState('');

  const roundLive = live.started;
  const rosterLocked = busy || roundLive || !!started;
  const canMonitor = live.isOrganizer && roundLive;
  const update = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  useEffect(() => {
    if (!canMonitor) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      try {
        const records = await api.adminBids(token);
        if (active) {
          setBids(records);
          setBidError('');
        }
      } catch (err) {
        if (active) setBidError((err as Error).message);
      } finally {
        if (active) timer = setTimeout(tick, config.pollMs);
      }
    }
    tick();
    return () => { active = false; clearTimeout(timer); };
  }, [canMonitor, token]);

  async function command(action: () => Promise<unknown>) {
    setCommandBusy(true);
    setCommandError('');
    try {
      await action();
      await live.refresh();
    } catch (err) {
      setCommandError((err as Error).message);
    } finally {
      setCommandBusy(false);
    }
  }

  function endRound() {
    if (window.confirm('End Round 3? This closes bidding for every team and locks the investment totals.')) {
      void command(() => api.closeRound(token));
    }
  }

  async function start() {
    const v = validate(rows, token);
    setErrs(v);
    setMsg(null);
    if (v.length) return;
    if (!token) return setMsg({ kind: 'err', text: 'Enter the organizer token first.' });
    if (!confirm(`Start Round 3 with ${rows.length} teams? This can only be done once per server database.`)) return;
    setBusy(true);
    try {
      const roster: RosterEntry[] = rows.map((r) => ({ teamId: r.teamId, name: r.name.trim(), round2Xp: Number(r.xp), token: r.token }));
      const res = await api.startRound(token, roster);
      setStarted(res.teams);
      setMsg({ kind: 'ok', text: `Round started. ${res.teams.length} teams have budgets. Download the tokens now and hand each team its own.` });
      live.refresh();
    } catch (e) {
      const ae = e as ApiError;
      setMsg({
        kind: 'err',
        text: ae.status === 409 ? 'A round has already been started on this server.' : ae.status === 401 ? 'Organizer token rejected.' : ae.message,
      });
    } finally {
      setBusy(false);
    }
  }

  const startedBy = new Map((started ?? []).map((s) => [s.teamId, s]));

  return (
    <div>
      <div>
        <div className="page-head">
          <div>
            <Eyebrow>Organizer console</Eyebrow>
            <h1 className="display">Control room</h1>
          </div>
          <div className="page-head__side">
            <LiveTag online={live.online} />
            <span className="live">{live.closed ? 'Round ended' : roundLive ? 'Round live' : 'Round not started'}</span>
          </div>
        </div>

        {!eventToken && <section className="panel sign-in-card">
          <div className="panel__head">
            <h2 className="panel__title">
              <span className="step-no">01</span>Organizer token
            </h2>
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="adm">The value of ROUND3_ADMIN_TOKEN on the server · kept for this browser tab only</label>
            <input
              id="adm"
              className="input"
              type="password"
              autoComplete="off"
              value={adminToken}
              onChange={(e) => {
                setAdminToken(e.target.value);
                store.set(ADMIN_TOKEN, e.target.value.trim() || null, sessionStorage);
              }}
            />
          </div>
          {token && live.loaded && !live.isOrganizer && <Notice kind="err">Organizer token rejected.</Notice>}
        </section>}

        {!eventToken && <section className="panel">
          <div className="panel__head">
            <h2 className="panel__title">
              <span className="step-no">02</span>Final Round 2 roster
            </h2>
            <div className="row">
              <button className="btn btn--ghost btn--sm" disabled={rosterLocked} onClick={() => setShowImport(!showImport)}>
                Import
              </button>
              <button className="btn btn--ghost btn--sm" disabled={rosterLocked} onClick={() => setRows((r) => [...r, blank()])}>
                + Team
              </button>
            </div>
          </div>

          {showImport && !rosterLocked && (
            <div className="field">
              <label htmlFor="roster-import">Paste CSV (name,xp or teamId,name,xp,token) or the JSON roster</label>
              <textarea id="roster-import" className="input" rows={5} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder={'Atlas,40\nBeacon,20'} />
              <div className="row">
                <button
                  className="btn btn--primary btn--sm"
                  onClick={() => {
                    try {
                      const parsed = parseImport(importText);
                      if (!parsed.length) throw new Error();
                      setRows(parsed);
                      setShowImport(false);
                      setImportText('');
                      setErrs([]);
                    } catch {
                      setErrs(['Could not read that import. Use one team per line: name,xp']);
                    }
                  }}
                >
                  Replace roster
                </button>
              </div>
            </div>
          )}

          <div className="table-scroll">
            <table className="roster">
              <thead>
                <tr>
                  <th>Team name</th>
                  <th>Team ID</th>
                  <th>R2 XP</th>
                  <th>Access token</th>
                  {started && <th>Budget</th>}
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td>
                      <input
                        className="input"
                        value={r.name}
                        disabled={rosterLocked}
                        onChange={(e) => update(i, { name: e.target.value, ...(r.teamId === slug(r.name) ? { teamId: slug(e.target.value) } : {}) })}
                      />
                    </td>
                    <td>
                      <input className="input" value={r.teamId} disabled={rosterLocked} onChange={(e) => update(i, { teamId: e.target.value })} />
                    </td>
                    <td style={{ width: 110 }}>
                      <input className="input" inputMode="numeric" value={r.xp} disabled={rosterLocked} onChange={(e) => update(i, { xp: e.target.value })} />
                    </td>
                    <td>
                      <input className="input" value={r.token} disabled={rosterLocked} onChange={(e) => update(i, { token: e.target.value })} />
                    </td>
                    {started && <td className="credits">{fmt(startedBy.get(r.teamId)?.startingBudget)}</td>}
                    <td className="x">
                      {!rosterLocked && (
                        <button className="pill" aria-label="Remove team" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                          ✕
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {errs.length > 0 && (
            <ul className="errs">
              {errs.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}

          <div className="row" style={{ marginTop: 18 }}>
            {!started ? (
              <button className="btn btn--primary" disabled={rosterLocked || !live.isOrganizer || !live.online} onClick={start}>
                {busy ? 'Starting…' : 'Start Round 3'} <Arrow />
              </button>
            ) : (
              <button className="btn btn--primary" onClick={() => download(rows, started)}>
                Download team tokens (CSV) <Arrow />
              </button>
            )}
            {roundLive && !started && <span className="mono-label dim">A round is already running on this server.</span>}
          </div>
          {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        </section>}

        {eventToken && !live.started && <section className="panel">
          <p>Round 3 opens after Round 2 XP is finalized. Start or retry the handoff from the Round 2 tab.</p>
          {live.isOrganizer && <form key={`${live.baseAmount}-${live.bonusPool}`} onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void command(() => api.setBudget(token, Number(data.get('baseAmount')), Number(data.get('bonusPool'))));
          }}>
            <h2 className="panel__title">Starting budgets</h2>
            <p>Each team receives the base amount plus its share of the bonus. The highest XP earns the full bonus. If all teams score zero, everyone receives the base amount.</p>
            {live.coinsPerXp != null && <Notice kind="err">The previous XP conversion is active. Save these amounts to switch to scaled budgets.</Notice>}
            <div className="row">
              <label className="field">Base amount (EC)
                <input className="input" type="number" name="baseAmount" min={0} max={1000000000000} step={1} required defaultValue={live.baseAmount ?? 100} />
              </label>
              <label className="field">Bonus pool (EC)
                <input className="input" type="number" name="bonusPool" min={1} max={1000000000000} step={1} required defaultValue={live.bonusPool ?? 100} />
              </label>
            </div>
            <button className="btn btn--primary" disabled={!live.online || commandBusy}>Save starting budgets</button>
            {live.baseAmount != null && <p className="dim">Saved budget range {live.baseAmount}–{live.baseAmount + (live.bonusPool ?? 0)} EC</p>}
          </form>}
          {commandError && <Notice kind="err">{commandError}</Notice>}
        </section>}

        {canMonitor && !live.closed && <section className="panel">
          <div className="panel__head">
            <h2 className="panel__title"><span className="step-no">03</span>Pitch controls</h2>
          </div>
          <p>Now pitching: <strong>{live.pitch?.name ?? 'No open pitch'}</strong></p>
          <div className="row">
            <select className="input" aria-label="Pitching team" value={selectedPitch} onChange={(e) => setSelectedPitch(e.target.value)}>
              <option value="">Choose the next team</option>
              {live.teams.map((team) => <option key={team.teamId} value={team.teamId}>{team.name}</option>)}
            </select>
            <button className="btn btn--primary" disabled={!selectedPitch || selectedPitch === live.pitch?.teamId || commandBusy || !live.online}
              onClick={() => command(() => api.setPitch(token, selectedPitch))}>Open Pitch</button>
            <button className="btn btn--ghost" disabled={!live.pitch || commandBusy || !live.online}
              onClick={() => command(() => api.setPitch(token, null))}>Close Bidding</button>
          </div>
        </section>}

        {canMonitor && <section className="panel" aria-labelledby="finish-round-3">
          <h2 className="panel__title" id="finish-round-3">Finish Round 3</h2>
          {live.closed ? <p role="status">Bidding is closed and investment totals are final.</p> : <>
            <p>End bidding for all teams and lock the investment totals.</p>
            <button type="button" className="btn btn--danger" disabled={commandBusy || !live.online}
              onClick={endRound}>End Round 3</button>
          </>}
          {commandError && <Notice kind="err">{commandError}</Notice>}
        </section>}

        {canMonitor && <section className="panel">
          <div className="panel__head">
            <h2 className="panel__title"><span className="step-no">04</span>Organizer standings</h2>
            <div className="row">
              <button className="btn btn--primary btn--sm" disabled={commandBusy || !live.online}
                onClick={() => command(() => api.setPublished(token, !live.published))}>
                {live.published ? 'Hide Round 3 standings' : 'Display Round 3 standings'}
              </button>
              <a className="btn btn--ghost btn--sm" href={eventToken ? "#/leaderboard" : "#/board"} target={eventToken ? "_blank" : undefined} rel={eventToken ? "noopener" : undefined}>Open big screen <Arrow /></a>
            </div>
          </div>
          <Leaderboard rows={live.teams} flash={live.flash} />
        </section>}

        {canMonitor && <section className="panel">
          <div className="panel__head"><h2 className="panel__title">Investment history</h2></div>
          {bidError && <Notice kind="err">{bidError}</Notice>}
          {!bids.length && <p className="dim">No bids yet.</p>}
          <ul className="history">
            {bids.map((bid) => {
              const name = (id: string) => live.teams.find((team) => team.teamId === id)?.name ?? id;
              return <li key={bid.bidId}>
                <span>#{bid.bidId} · {name(bid.bidderTeamId)} → {name(bid.targetTeamId)} · {fmt(bid.amount)} {config.unit}</span>
                {bid.voided ? <span>Voided</span> :
                  <button className="btn btn--danger btn--sm" disabled={live.closed || commandBusy || !live.online} onClick={() => {
                    if (confirm(`Void bid #${bid.bidId} and refund the team?`)) {
                      command(async () => {
                        await api.voidBid(token, bid.bidId);
                        setBids(await api.adminBids(token));
                      });
                    }
                  }}>Void bid #{bid.bidId}</button>}
              </li>;
            })}
          </ul>
        </section>}

        {config.mock && !eventToken && (
          <section className="panel">
            <div className="panel__head">
              <h2 className="panel__title">Demo controls</h2>
            </div>
            <div className="row">
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  if (!confirm('Reset demo to a started round with sample teams?')) return;
                  resetMock(true);
                  location.reload();
                }}
              >
                Reset · round running
              </button>
              <button
                className="btn btn--danger btn--sm"
                onClick={() => {
                  if (!confirm('Wipe the demo so you can show round setup?')) return;
                  resetMock(false);
                  location.reload();
                }}
              >
                Reset · empty (show setup)
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
