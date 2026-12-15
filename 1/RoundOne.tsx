import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, RequestFailure, SignIn, useEventSession } from '../EventSession';
import { Eyebrow, Notice } from '../ui';

type Result = { id: string; name: string; state: 'FINISHED' | 'IN_PROGRESS' | 'WAITING'; elapsedMs: number | null; currentMs: number | null; position: number | null };
export type HuntOverview = { status: 'DRAFT' | 'LIVE' | 'ENDED'; published: boolean; clueCount: number | null; teams: Result[] };
type Clue = { status: 'DRAFT' | 'LIVE' | 'ENDED' | 'FINISHED'; question?: string; position?: number; resourceUrl?: string; hasPrivateResource?: boolean; elapsedMs?: number };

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
    void refresh();
    const interval = setInterval(refresh, 2000);
    return () => { latest.current++; clearInterval(interval); };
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
    {finished.length > 0 && <ol>{finished.map(team => <li key={team.id}>{team.name} · {elapsed(team.elapsedMs ?? 0)}</li>)}</ol>}
    {waiting.length > 0 && <>
      <h3>Unfinished teams</h3>
      <ul>{waiting.map(team => <li key={team.id}>
        {team.name} · {team.state === 'IN_PROGRESS' ? 'In progress' : 'Waiting'}
        {monitor && team.position !== null && ` · Clue ${team.position} · ${elapsed(team.currentMs ?? 0)}`}
      </li>)}</ul>
    </>}
  </>;
}

export function RoundOne() {
  const { session, signIn, endSession } = useEventSession();
  return <main className="page"><div className="wrap">
    <div className="page-head">
      <div><Eyebrow>Round 01</Eyebrow><h1 className="display">Treasure Hunt</h1></div>
      {session && <button className="btn btn--ghost" onClick={endSession}>Sign out</button>}
    </div>
    {!session ? <SignIn onLogin={signIn} /> : session.profile.role === 'ORGANIZER'
      ? <HuntControls token={session.accessToken} />
      : <Hunt key={session.accessToken} token={session.accessToken} endSession={endSession} />}
  </div></main>;
}

function Hunt({ token, endSession }: { token: string; endSession: () => void }) {
  const [clue, setClue] = useState<Clue>();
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
    void refresh();
    const timer = setInterval(refresh, 2000);
    return () => { clearInterval(timer); ++nextRequest.current; };
  }, [refresh]);
  useEffect(() => {
    if (clue?.status === 'ENDED') location.hash = '#/round-2';
  }, [clue?.status]);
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
    if (!clue?.position || busy || !answer.trim()) return;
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
  return <section className="panel">
    {message && <Notice kind="err">{message}</Notice>}
    {!clue && <p>Checking Round 1 status…</p>}
    {clue?.status === 'DRAFT' && <p>Waiting for the organizer to open the treasure hunt.</p>}
    {clue?.status === 'LIVE' && <form onSubmit={submit}>
      {clue.hasPrivateResource && <button type="button" className="btn btn--ghost" disabled={downloading} onClick={() => void downloadResource()}>
        {downloading ? 'Preparing download…' : 'Download Resources'}
      </button>}
      {clue.resourceUrl && <a className="btn btn--ghost" href={clue.resourceUrl} target="_blank" rel="noopener noreferrer" download>Download Resources</a>}
      <h2>Clue {clue.position}</h2>
      <p>{clue.question}</p>
      <label className="field">Your answer<input className="input" type="text" maxLength={4000} required value={answer} onChange={event => setAnswer(event.target.value)} /></label>
      <button className="btn btn--primary" disabled={busy || !answer.trim()}>Submit answer</button>
    </form>}
    {clue?.status === 'FINISHED' && <p>Hunt complete · {elapsed(clue.elapsedMs ?? 0)}</p>}
    {clue?.status === 'ENDED' && <><p>Round 1 has closed.</p><a className="btn btn--primary" href="#/round-2">Continue to Round 2</a></>}
  </section>;
}

export function HuntControls({ token }: { token: string }) {
  const { data, error, refresh } = useHuntOverview(token);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  async function action(name: string, source?: string) {
    setProblem('');
    setBusy(true);
    try {
      await api('hunt/admin', token, { action: name, ...(source ? { clues: JSON.parse(source) } : {}) });
      await refresh();
      if (name === 'end') location.hash = '#/round-2';
    } catch (err) { setProblem((err as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="panel">
    <h2 className="panel__title">Round 1 controls</h2>
    {(problem || error) && <Notice kind="err">{problem || error}</Notice>}
    {data && <>
      <p>Treasure Hunt · {data.status} · {data.clueCount} clues</p>
      {data.status === 'DRAFT' && <form onSubmit={event => {
        event.preventDefault();
        const text = new FormData(event.currentTarget).get('clues');
        void action('configure', String(text));
      }}>
        <label className="field">Clues JSON<textarea className="input" name="clues" rows={5} required
          placeholder={'[{"question":"…","answer":"…","resourceKey":"clues/one.zip"}]'} /></label>
        <button className="btn btn--ghost" disabled={busy}>Save clues</button>
      </form>}
      <div className="row">
        {data.status === 'DRAFT' && <button className="btn btn--primary" disabled={busy || !data.clueCount} onClick={() => void action('start')}>Start Round 1</button>}
        {data.status === 'LIVE' && <button className="btn btn--danger" disabled={busy} onClick={() => {
          if (confirm('End the treasure hunt and open Round 2?')) void action('end');
        }}>End Round 1 and open Round 2</button>}
        <button className="btn btn--ghost" disabled={busy} onClick={() => void action(data.published ? 'hide' : 'publish')}>
          {data.published ? 'Hide Round 1 standings' : 'Display Round 1 standings'}
        </button>
      </div>
      <HuntStandings teams={data.teams} monitor />
    </>}
  </section>;
}
