import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { io } from 'socket.io-client';
import { api, RequestFailure, SignIn, openPreview, useEventSession } from '../EventSession';
import { Eyebrow, Notice } from '../ui';
import { useEventProgress } from '../EventProgress';
import { validateQuestions, type ClueSetup } from './hunt-config';

type Result = { id: string; name: string; state: 'FINISHED' | 'IN_PROGRESS' | 'WAITING'; elapsedMs: number | null; solved?: number; solveElapsedMs?: number | null; currentMs: number | null; position: number | null };
type JoinedTeam = Pick<Result, 'id' | 'name'>;
type TeamClueProgress = {
  id: string;
  name: string;
  status: 'NOT_STARTED' | 'WAITING_RELEASE' | 'READY' | 'SOLVING' | 'FINISHED' | 'ENDED';
  currentClue: number | null;
  completed: { position: number; elapsedMs: number | null }[];
};
type HuntDeadline = { deadlineAt?: string | null; serverNow?: string; round2OpenedAt?: string | null };
export type HuntOverview = HuntDeadline & { advancedTeamIds?: string[]; status: 'DRAFT' | 'LIVE' | 'ENDED'; published: boolean; clueCount: number | null; questionCount?: number | null; teams: Result[]; joinedTeams?: JoinedTeam[]; teamProgress?: TeamClueProgress[] };
type QuestionHint = { id: number; message: string };
type Clue = HuntDeadline & { hints?: QuestionHint[]; status: 'DRAFT' | 'LIVE' | 'ENDED' | 'FINISHED' | 'WAITING'; question?: string; title?: string; total?: number; startedAt?: string; position?: number; resourceUrl?: string; hasPrivateResource?: boolean; elapsedMs?: number };

export function useHuntOverview(token?: string) {
  const [data, setData] = useState<HuntOverview>();
  const [error, setError] = useState('');
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++latest.current;
    try {
      const next = await api<HuntOverview>('hunt/overview', token);
      if (id === latest.current) { setData(next); setError(''); }
    } catch (err) {
      if (id === latest.current) setError((err as Error).message);
    }
  }, [token]);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await refresh();
      if (active) timer = setTimeout(poll, openPreview ? 500 : 2000);
    }
    void poll();
    const socket = openPreview ? undefined : io('/event-display', { path: '/round2/socket.io', transports: ['polling', 'websocket'] });
    socket?.on('connect', refresh);
    socket?.on('hunt:changed', refresh);
    return () => {
      active = false;
      latest.current++;
      socket?.disconnect();
      clearTimeout(timer);
    };
  }, [refresh]);
  return { data, error, refresh };
}

function elapsed(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}

export function HuntStandings({ teams, monitor = false }: { teams: Result[]; monitor?: boolean }) {
  const finished = teams.filter(team => team.state === 'FINISHED');
  const waiting = teams.filter(team => team.state !== 'FINISHED');
  return <>
    {finished.length > 0 && <ol>{finished.map(team => <li key={team.id} value={finished.findIndex(item => item.elapsedMs === team.elapsedMs) + 1}>
      {team.name} · {elapsed(team.elapsedMs ?? 0)}
    </li>)}</ol>}
    {waiting.length > 0 && <>
      <h3>Unfinished teams</h3>
      <ul>{waiting.map(team => <li key={team.id}>
        {team.name} · {team.state === 'IN_PROGRESS' ? 'In progress' : 'Waiting'}
        {monitor && team.position !== null && ` · Q${team.position} · ${elapsed(team.currentMs ?? 0)}`}
      </li>)}</ul>
    </>}
  </>;
}

export function RoundOne() {
  const { session, signIn, endSession } = useEventSession();
  const progress = useEventProgress(session?.profile.role !== 'ORGANIZER');
  useEffect(() => {
    if (session?.profile.role === 'ORGANIZER' || progress?.huntStatus !== 'ENDED' || !progress.roundTwoStatus || progress.roundTwoStatus === 'DRAFT') return;
    location.hash = '#/round-2';
  }, [progress?.huntStatus, progress?.roundTwoStatus, session?.profile.role]);
  const teamName = session?.profile.role === 'TEAM' ? session.profile.display_name?.trim() : undefined;
  return <main className="page round-one-page"><div className="wrap">
    <div className="round-one-meta">
      <Eyebrow>Round 01</Eyebrow>
      {teamName && <div className="round-one-team" role="group" aria-label="Signed-in team">
        <strong>{/^team\s/i.test(teamName) ? teamName : `Team ${teamName}`}</strong>
      </div>}
    </div>
    <div className="page-head">
      <h1 className="display">Operation Blackout</h1>
      {session && <button className="btn btn--ghost" onClick={endSession}>Sign out</button>}
    </div>
    {!session ? <SignIn onLogin={signIn} /> : session.profile.role === 'ORGANIZER'
      ? <a href="#/admin" className="btn btn--primary">Open event administration</a>
      : <Hunt key={session.profile.team_id} token={session.accessToken} endSession={endSession} />}
  </div></main>;
}

function useRemainingTime(deadlineAt?: string | null, serverNow?: string) {
  const [remaining, setRemaining] = useState<number>();
  useEffect(() => {
    const deadline = Date.parse(deadlineAt ?? '');
    const server = Date.parse(serverNow ?? '');
    if (!Number.isFinite(deadline) || !Number.isFinite(server)) { setRemaining(undefined); return; }
    const baseline = performance.now();
    const tick = () => setRemaining(Math.max(0, Math.ceil((deadline - server - (performance.now() - baseline)) / 1000)));
    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [deadlineAt, serverNow]);
  return remaining;
}

function HuntClock({ seconds }: { seconds?: number }) {
  if (seconds === undefined) return null;
  const minutes = Math.floor(seconds / 60);
  return <p className="hunt-clock" role="timer"><span>Round time remaining</span>
    <strong>{String(minutes).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}</strong>
  </p>;
}

function Hunt({ token, endSession }: { token: string; endSession: () => void }) {
  const [clue, setClue] = useState<Clue>();
  const [dismissedHint, setDismissedHint] = useState<number>();
  const [answer, setAnswer] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const nextRequest = useRef(0);
  const retry = useRef<{ position: number; answer: string; submissionKey: string }>();
  const report = useCallback((error: unknown) => {
    if (error instanceof RequestFailure && error.status === 401) endSession();
    else setMessage((error as Error).message);
  }, [endSession]);
  const refresh = useCallback(async () => {
    const id = ++nextRequest.current;
    try {
      const next = await api<Clue>('hunt/current', token);
      if (id === nextRequest.current) setClue(next);
    } catch (error) {
      if (id === nextRequest.current) report(error);
    }
  }, [report, token]);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await refresh();
      if (active) timer = setTimeout(poll, openPreview ? 750 : 2000);
    }
    void poll();
    const socket = openPreview ? undefined : io('/event-display', {
      path: '/round2/socket.io', transports: ['polling', 'websocket'],
    });
    socket?.on('hunt:changed', refresh);
    return () => {
      active = false;
      socket?.disconnect();
      clearTimeout(timer);
      ++nextRequest.current;
    };
  }, [refresh]);
  const remaining = useRemainingTime(clue?.deadlineAt, clue?.serverNow);
  useEffect(() => { if (remaining === 0 && clue?.status === 'LIVE') void refresh(); },
    [remaining, clue?.status, refresh]);
  useEffect(() => {
    setAnswer('');
    setMessage('');
    retry.current = undefined;
  }, [clue?.position]);
  async function downloadResource() {
    if (!clue?.position || downloading) return;
    setDownloading(true);
    setMessage('');
    try {
      const { url } = await api<{ url: string }>(`hunt/resource/${clue.position}`, token);
      const download = document.createElement('a');
      download.href = url;
      download.rel = 'noreferrer';
      download.download = '';
      download.click();
    } catch (error) {
      report(error);
    } finally {
      setDownloading(false);
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!clue?.position || busy || remaining === 0 || !answer.trim()) return;
    const text = answer.trim();
    if (retry.current?.position !== clue.position || retry.current.answer !== text) {
      retry.current = { position: clue.position, answer: text, submissionKey: crypto.randomUUID() };
    }
    setBusy(true);
    setMessage('');
    try {
      const result = await api<{ correct: boolean }>('hunt/submit', token, retry.current);
      retry.current = undefined;
      if (result.correct) { setAnswer(''); await refresh(); }
      else setMessage('That answer didn’t match. Try again.');
    } catch (error) { report(error); }
    finally { setBusy(false); }
  }
  const latestHint = clue?.hints?.at(-1);
  return <section className="panel">
    {clue?.status !== 'ENDED' && <HuntClock seconds={remaining} />}
    {latestHint && latestHint.id !== dismissedHint && <aside className="hunt-hint-popup" aria-label="Clue notification">
      <div role="status">
        <strong>Clue · Q{clue?.position}</strong>
        <p>{latestHint.message}</p>
      </div>
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => setDismissedHint(latestHint.id)}>
        Dismiss
      </button>
    </aside>}
    {message && <Notice kind="err">{message}</Notice>}
    {!clue && <p>Checking Round 1 status…</p>}
    {clue?.status === 'DRAFT' && <p>Waiting for the organizer to open the treasure hunt.</p>}
    {clue?.status === 'WAITING' && <>
      <p role="status">Waiting for the organizer to send {clue.position ? `Q${clue.position}` : 'Q1'}.</p>
    </>}
    {clue?.status === 'LIVE' && <form onSubmit={submit}>
      {clue.hasPrivateResource && <button type="button" className="btn btn--ghost" disabled={downloading} onClick={() => void downloadResource()}>
        {downloading ? 'Preparing download…' : 'Download Resources'}
      </button>}
      {clue.resourceUrl && <a className="btn btn--ghost" href={clue.resourceUrl} target="_blank" rel="noopener noreferrer" download>Download Resources</a>}
      <h2>Q{clue.position}{clue.title && ` · ${clue.title}`}</h2>
      <p>{clue.question}</p>
      <label className="field">Your answer<input className="input" type="text" maxLength={4000} required value={answer} onChange={event => setAnswer(event.target.value)} /></label>
      <button className="btn btn--primary" disabled={busy || remaining === 0 || !answer.trim()}>Submit answer</button>
    </form>}
    {!!clue?.hints?.length && <section className="hunt-hint-history" aria-label="Clues for this question">
      <h3>Clues for Q{clue.position}</h3>
      <ul>{clue.hints.map(hint => <li key={hint.id}>{hint.message}</li>)}</ul>
    </section>}
    {clue?.status === 'FINISHED' && <p>Hunt complete · {elapsed(clue.elapsedMs ?? 0)}</p>}
    {clue?.status === 'ENDED' && <p role="status">Round 1 has closed. Waiting for the organizer to confirm who advances.</p>}
  </section>;
}

type Setup = {
  count: number; missingLogin: string[]; missingDomain: string[]; missingContext: string[]; aiConfigured: boolean;
};

function warnings(setup: Setup) {
  return [
    !setup.count && 'Add teams in Round 2 before starting the hunt.',
    setup.count === 1 && 'Round 3 needs another team to invest.',
    !!setup.missingLogin.length && 'Missing sign-in accounts for ' + setup.missingLogin.join(', '),
    !!setup.missingDomain.length && 'Missing domains for ' + setup.missingDomain.join(', '),
    !!setup.missingContext.length && 'Incomplete business content for ' + setup.missingContext.join(', '),
    !setup.aiConfigured && 'Round 2 scoring needs an AI endpoint, key and model on the server.',
  ].filter(Boolean);
}

function JoinedTeams({ teams, total, error }: { teams?: JoinedTeam[]; total?: number; error: string }) {
  return <aside className="panel hunt-team-sidebar" aria-labelledby="joined-teams-heading">
    <h2 className="panel__title" id="joined-teams-heading">Waiting room</h2>
    {error && <p className="dim">Could not refresh teams. Retrying…</p>}
    {teams ? <>
      <p role="status">{teams.length}{total != null ? ` of ${total}` : ''} teams connected</p>
      {teams.length === 0 ? <p className="dim">Teams appear here while they are signed in with the event open.</p> :
        <ul className="hunt-team-list">
          {teams.map(team => <li className="hunt-team-name" key={team.id}>
            <strong>{team.name}</strong><span className="hunt-team-joined">Connected</span>
          </li>)}
        </ul>}
    </> : <p className="dim">Loading teams…</p>}
  </aside>;
}

function TeamProgress({ teams, total }: { teams: TeamClueProgress[]; total: number }) {
  return <section className="hunt-progress" aria-labelledby="team-clue-progress">
    <h3 id="team-clue-progress">Team question progress</h3>
    <p className="dim">Question times run from when a team opens the question to its correct answer.</p>
    {teams.length === 0 && <p className="dim">No teams on the roster.</p>}
    <ul className="hunt-progress-list">
      {teams.map(team => {
        const clue = team.currentClue ?? 1;
        const status = {
          NOT_STARTED: 'Waiting for Round 1',
          WAITING_RELEASE: `Waiting for Q${clue}`,
          READY: `Q${clue} ready to open`,
          SOLVING: `Solving Q${clue}`,
          FINISHED: 'Finished',
          ENDED: 'Round ended',
        }[team.status];

        return <li className="panel hunt-progress-team" key={team.id}>
          <div className="hunt-progress-heading">
            <strong>{team.name}</strong>
            <span>{team.completed.length}{total ? ` of ${total}` : ''} solved</span>
          </div>
          <p>{status}</p>
          {team.completed.length > 0 && <dl className="hunt-progress-times">
            {team.completed.map(step => <div key={step.position}>
              <dt>Q{step.position}</dt>
              <dd>{step.elapsedMs !== null ? elapsed(step.elapsedMs) : 'Time unavailable'}</dd>
            </div>)}
          </dl>}
        </li>;
      })}
    </ul>
  </section>;
}

type ClueEditorState = { releasedThrough: number; clues: (ClueSetup & { hints?: QuestionHint[] })[] };

function ClueEditor({ clues, onChange, busy, onSave }: {
  clues: ClueSetup[]; onChange: (clues: ClueSetup[]) => void; busy: boolean; onSave: () => void;
}) {
  function edit(index: number, patch: Partial<ClueSetup>) {
    onChange(clues.map((clue, i) => i === index ? { ...clue, ...patch } : clue));
  }

  return <form className="hunt-editor" onSubmit={event => { event.preventDefault(); onSave(); }}>
    <h3>Question editor</h3>
    <p className="dim">Save your questions in play order. Teams unlock each question by solving the previous one.</p>
    {clues.map((clue, index) => <details className="panel hunt-editor-clue" key={index}
      open={index === clues.length - 1}>
      <summary>Q{index + 1}{clue.title ? ` · ${clue.title}` : ''}</summary>
      <label className="field">Question<textarea className="input" rows={3} maxLength={8000}
        value={clue.question} onChange={event => edit(index, { question: event.target.value })} /></label>
      <label className="field">Correct answer<input className="input" type="password" autoComplete="off" maxLength={4000}
        value={clue.answer} onChange={event => edit(index, { answer: event.target.value })} /></label>
      {(clue.alternateAnswers ?? []).map((answer, alternate) =>
        <div className="field" key={alternate}>
          <label>Alternate answer {alternate + 1}<input className="input" type="password" autoComplete="off" maxLength={4000}
            value={answer} onChange={event => edit(index, {
              alternateAnswers: clue.alternateAnswers?.map((value, j) => j === alternate ? event.target.value : value),
            })} /></label>
          <button type="button" className="btn btn--ghost btn--sm" disabled={busy}
            onClick={() => edit(index, { alternateAnswers: clue.alternateAnswers?.filter((_, j) => j !== alternate) })}>
            Remove alternate {alternate + 1}
          </button>
        </div>
      )}
      <button type="button" className="btn btn--ghost btn--sm hunt-alternate-button"
        disabled={busy || (clue.alternateAnswers?.length ?? 0) >= 20}
        onClick={() => edit(index, { alternateAnswers: [...(clue.alternateAnswers ?? []), ''] })}>Add alternate answer</button>
      <label className="field">Drive or resource link<input className="input" type="url" maxLength={2048}
        value={clue.resourceUrl ?? ''} onChange={event => edit(index, { resourceUrl: event.target.value, resourceKey: undefined })} /></label>
      {clue.resourceKey && <p className="dim">Private resource bundle attached.</p>}
      <button type="button" className="btn btn--ghost btn--sm" disabled={busy}
        onClick={() => onChange(clues.filter((_, i) => i !== index))}>Remove Q{index + 1}</button>
    </details>)}
    <div className="row">
      <button type="button" className="btn btn--ghost" disabled={busy || clues.length >= 100}
        onClick={() => onChange([...clues, { question: '', answer: '', resourceUrl: '' }])}>Add question</button>
      <button className="btn btn--primary" disabled={busy || !clues.length}>Save questions</button>
    </div>
  </form>;
}

export function rankHuntTeams(teams: Result[], total?: number | null) {
  return teams.map(team => ({
    ...team,
    solved: team.solved ?? (team.elapsedMs != null ? total || 1 : Math.max(0, (team.position ?? 1) - 1)),
    solveElapsedMs: team.solveElapsedMs ?? team.elapsedMs ?? null,
  })).sort((a, b) => b.solved - a.solved ||
    (a.solveElapsedMs ?? Infinity) - (b.solveElapsedMs ?? Infinity) || a.name.localeCompare(b.name));
}

function reportRank(rows: ReturnType<typeof rankHuntTeams>, index: number) {
  const team = rows[index];
  return team.solved ? rows.findIndex(row => row.solved === team.solved && row.solveElapsedMs === team.solveElapsedMs) + 1 : null;
}

function downloadStandings(rows: ReturnType<typeof rankHuntTeams>, questionCount: number | null) {
  const csvCell = (value: string | number | null) => {
    if (typeof value !== 'string') return value ?? '';
    const text = /^[\s]*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const headings = ['Rank', 'Team', 'Status', 'Questions solved', 'Total questions', 'Elapsed milliseconds'];
  const records = rows.map((team, index) => [
    reportRank(rows, index), team.name, team.state, team.solved, questionCount, team.solveElapsedMs,
  ]);
  const csv = [headings, ...records].map(record => record.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const href = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = href;
  link.download = 'round-1-standings.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

function Qualification({ data, pending, selected, onToggle, onProceed }: {
  data: HuntOverview; pending: boolean; selected: string[]; onToggle: (id: string) => void; onProceed: () => void;
}) {
  const questionCount = data.questionCount ?? data.clueCount;
  const ordered = rankHuntTeams(data.teams, questionCount);
  const canSelect = data.status === 'ENDED' && !data.round2OpenedAt;
  const advanced = new Set(data.advancedTeamIds);
  return <section className="panel hunt-qualification" aria-labelledby="qualifying-standings">
    <h2 id="qualifying-standings" className="panel__title">Round 1 leaderboard</h2>
    {data.round2OpenedAt ? <p role="status">Round 2 is open. Selection is locked.</p>
      : <p>{canSelect ? 'Select the teams that will advance to Round 2.' : 'Selection opens when Round 1 ends.'}</p>}
    <ol className="hunt-team-list">
      {ordered.map((team, index) => <li className="hunt-team-name" key={team.id}>
        <label className="hunt-selection-row">
          {canSelect && <input type="checkbox" aria-label={`Advance ${team.name}`} checked={selected.includes(team.id)}
            disabled={pending} onChange={() => onToggle(team.id)} />}
          <span className="hunt-selection-rank">{reportRank(ordered, index) ?? '–'}</span>
          <strong>{team.name}</strong>
          <span>{team.solved} solved{team.solveElapsedMs != null && ` · ${elapsed(team.solveElapsedMs)}`}</span>
          {data.round2OpenedAt && advanced.has(team.id) && <span className="hunt-team-joined">Advanced</span>}
        </label>
      </li>)}
    </ol>
    <button type="button" className="btn btn--ghost btn--sm" disabled={!ordered.length}
      onClick={() => downloadStandings(ordered, questionCount)}>Download standings CSV</button>
    {canSelect && <>
      <p role="status">{selected.length} of {ordered.length} teams selected</p>
      <button className="btn btn--primary" disabled={pending || !selected.length} onClick={onProceed}>Proceed to Round 2</button>
    </>}
  </section>;
}

export function HuntControls({ token, onRoundTwo }: { token: string; onRoundTwo: () => void }) {
  const { data, error, refresh } = useHuntOverview(token);
  const [problem, setProblem] = useState('');
  const [hintPosition, setHintPosition] = useState(1);
  const [hintText, setHintText] = useState('');
  const [editor, setEditor] = useState<ClueEditorState>();
  const [editing, setEditing] = useState<ClueSetup[]>();
  const [editorError, setEditorError] = useState('');
  const [setup, setSetup] = useState<Setup>();
  const [setupError, setSetupError] = useState('');
  const [busy, setBusy] = useState(false);
  const [minutes, setMinutes] = useState('');
  const [seconds, setSeconds] = useState('0');
  const [selected, setSelected] = useState<string[]>([]);
  const durationSeconds = Number(minutes) * 60 + Number(seconds);
  const validDuration = Number.isInteger(Number(minutes)) && Number(minutes) >= 0 && Number(minutes) <= 1440 &&
    Number.isInteger(Number(seconds)) && Number(seconds) >= 0 && Number(seconds) <= 59 &&
    durationSeconds > 0 && durationSeconds <= 86400;
  const remaining = useRemainingTime(data?.deadlineAt, data?.serverNow);
  useEffect(() => { if (remaining === 0 && data?.status === 'LIVE') void refresh(); },
    [remaining, data?.status, refresh]);
  const checkSetup = useCallback(async () => {
    try {
      const result = await api<Setup>('hunt/setup', token);
      setSetup(result);
      setSetupError('');
      return result;
    } catch {
      setSetup(undefined);
      setSetupError('Could not verify the roster. Check the connection and try again.');
    }
  }, [token]);
  useEffect(() => { if (data?.status === 'DRAFT') void checkSetup(); }, [checkSetup, data?.status]);
  const refreshEditor = useCallback(async () => {
    try {
      const next = await api<ClueEditorState>('hunt/admin', token, { action: 'editor' });
      if (!Array.isArray(next.clues)) return;
      setEditor(next);
      setEditorError('');
    } catch (error) {
      setEditorError((error as Error).message);
    }
  }, [token]);
  useEffect(() => { void refreshEditor(); }, [refreshEditor, data?.status]);

  async function sendHint(event: FormEvent) {
    event.preventDefault();
    if (!hintText.trim() || busy) return;
    setProblem('');
    setBusy(true);
    try {
      await api('hunt/admin', token, { action: 'hint', position: hintPosition, message: hintText.trim() });
      setHintText('');
      await refreshEditor();
    } catch (error) { setProblem((error as Error).message); }
    finally { setBusy(false); }
  }

  async function action(name: string, clues?: ClueSetup[]) {
    setProblem('');
    setBusy(true);
    try {
      if (name === 'start') {
        if (!validDuration) return;
        const current = await checkSetup();
        if (!current?.count || !confirm([...warnings(current), 'Start Round 1 and lock the roster for ' + current.count + ' teams?'].join('\n'))) return;
      }
      const payload = name === 'configure' ? { clues: validateQuestions(clues ?? []) }
        : name === 'start' ? { durationSeconds }
        : name === 'proceed' ? { teamIds: selected } : {};
      await api('hunt/admin', token, { action: name, ...payload });
      if (name === 'configure') {
        setEditing(undefined);
        await refreshEditor();
      }
      await refresh();
      if (name === 'proceed') onRoundTwo();
    } catch (err) { setProblem((err as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="hunt-admin-layout">
  <section className="panel">
    <h2 className="panel__title">Round 1 controls</h2>
    {(problem || error || editorError) && <Notice kind="err">{problem || error || editorError}</Notice>}
    {data && <>
      <p>Treasure Hunt · {data.status} · {data.clueCount} questions</p>
      {data.status === 'DRAFT' && <>
        <div aria-live="polite">
          {setupError && <Notice kind="err">{setupError}</Notice>}
          {setup && <>
            <p>{setup.count} teams · {(setup.count - setup.missingLogin.length) + ' with sign-in accounts'}</p>
            {!!warnings(setup).length && <ul>{warnings(setup).map(message => <li key={String(message)}>{message}</li>)}</ul>}
            <p className="dim">Manage teams and business content in Round 2. Starting the hunt locks the roster.</p>
          </>}
        </div>
        <button className="btn btn--ghost" disabled={busy} onClick={() => void checkSetup()}>Check setup again</button>
        {editor && <ClueEditor clues={editing ?? editor.clues} onChange={setEditing} busy={busy}
          onSave={() => void action('configure', editing ?? editor.clues)} />}
        {editing && <button type="button" className="btn btn--ghost" disabled={busy}
          onClick={() => setEditing(undefined)}>Discard editor changes</button>}
      </>}
      {data.status === 'DRAFT' && <fieldset className="hunt-duration">
        <legend>Round 1 time limit</legend>
        <label className="field">Minutes<input className="input" type="number" min="0" max="1440" step="1"
          value={minutes} onChange={event => setMinutes(event.target.value)} /></label>
        <label className="field">Seconds<input className="input" type="number" min="0" max="59" step="1"
          value={seconds} onChange={event => setSeconds(event.target.value)} /></label>
      </fieldset>}
      {data.status === 'LIVE' && <HuntClock seconds={remaining} />}
      <div className="row">
        {data.status === 'DRAFT' && <button className="btn btn--primary" disabled={busy || !validDuration || !data.clueCount || !setup?.count || !!editing} onClick={() => void action('start')}>Start Round 1</button>}
        {data.status === 'LIVE' && <button className="btn btn--danger" disabled={busy} onClick={() => {
          if (confirm('End Round 1 now? This closes submissions and opens team selection.')) void action('end');
        }}>End Round 1</button>}
        <button className="btn btn--ghost" disabled={busy} onClick={() => void action(data.published ? 'hide' : 'publish')}>
          {data.published ? 'Hide Round 1 standings' : 'Display Round 1 standings'}
        </button>
        <a className="btn btn--ghost" href="#/leaderboard" target="_blank" rel="noopener">Open leaderboard</a>
      </div>
      {data.status === 'LIVE' && editor && <section className="hunt-editor" aria-labelledby="clue-release">
        <h3 id="clue-release">Send a clue</h3>
        <p className="dim">Teams on this question get a pop-up. Teams that reach it later can still see the clue.</p>
        <form onSubmit={sendHint}>
          <label className="field">Question<select className="input" value={hintPosition}
            onChange={event => setHintPosition(Number(event.target.value))}>
            {editor.clues.map((_, index) => <option key={index} value={index + 1}>Q{index + 1}</option>)}
          </select></label>
          <p>{editor.clues[hintPosition - 1]?.question}</p>
          <label className="field">Clue message<textarea className="input" rows={3} maxLength={500} required
            value={hintText} onChange={event => setHintText(event.target.value)} /></label>
          <button className="btn btn--primary" disabled={busy || !hintText.trim()}>Send clue</button>
        </form>
        {!!editor.clues[hintPosition - 1]?.hints?.length && <section aria-label={`Sent clues for Q${hintPosition}`}>
          <h4>Sent clues</h4>
          <ul>{editor.clues[hintPosition - 1].hints?.map(hint => <li key={hint.id}>{hint.message}</li>)}</ul>
        </section>}
      </section>}
      {data.teamProgress ? <TeamProgress teams={data.teamProgress} total={data.clueCount ?? 0} />
        : !openPreview && <HuntStandings teams={data.teams} monitor />}
    </>}
  </section>
  <aside className="hunt-admin-sidebar" aria-label="Round 1 monitoring">
    {data && <Qualification data={data} pending={busy} selected={selected}
      onToggle={id => setSelected(current => current.includes(id) ? current.filter(team => team !== id) : [...current, id])}
      onProceed={() => {
        if (confirm(`Open Round 2 for ${selected.length} selected teams? Other teams will lose sign-in access.`)) void action('proceed');
      }} />}
    {openPreview && data && !data.round2OpenedAt && <JoinedTeams teams={data.joinedTeams} total={data.teams.length} error={error} />}
  </aside>
  </div>;
}
