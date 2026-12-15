import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { io } from 'socket.io-client';
import { ADMIN_TOKEN } from '../../../3/frontend/src/lib/session';
import { api, linkRoundThreeTeam, request, RequestFailure, SignIn, useEventSession, type Session } from '../../../EventSession';
import { HuntControls } from '../../../1/RoundOne';
import { useEventProgress } from '../../../EventProgress';
import { Eyebrow, Notice } from '../../../ui';

type Round = { status: 'DRAFT' | 'LIVE' | 'PAUSED' | 'ENDED'; question_interval_minutes: number; question_limit: number; show_xp: boolean };
type Weights = { creativity: number; accuracy: number; conciseness: number };
type Team = { teamId: string; name: string; round2Xp: number };
type Domain = { id: string; name: string };
type Overview = {
  round: Round; domains: Domain[]; weights: Weights | null;
  prompts: { generation_prompt: string | null; scoring_prompt: string | null } | null;
  leaderboard: { id: string; name: string; domain: string | null; total_xp: number }[];
  failed: { id: string; team_id: string }[]; aiConfigured: boolean;
};
type Answer = { body: string; evaluation_status: string };
type TeamState = {
  team: { name: string; domain: string | null }; round: Round;
  context: { background?: string; updates?: unknown[]; case_studies?: unknown[] } | null;
  questions: { question: { id: string; title: string; body: string; status: string }; answer: Answer | null }[];
  results: { totalXP: number } | null;
};

export async function getRoundTwoResults(signal?: AbortSignal): Promise<Team[]> {
  const response = await fetch('/api/round2/results', { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('Round 2 standings are unavailable');
  return (await response.json() as { teams: Team[] }).teams;
}

export function RoundTwo() {
  const { session, endSession, signIn } = useEventSession();
  return (
    <main className="page">
      <div className="wrap">
        <div className="page-head">
          <div><Eyebrow>Round 02</Eyebrow><h1 className="display">Business Crisis</h1></div>
          {session && <button className="btn btn--ghost" onClick={endSession}>Sign out</button>}
        </div>
        {session ? <Dashboard key={session.accessToken} session={session} endSession={endSession} /> : <SignIn onLogin={signIn} />}
      </div>
    </main>
  );
}

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

function Dashboard({ session, endSession }: { session: Session; endSession: () => void }) {
  const [state, setState] = useState<TeamState | Overview>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const requestSequence = useRef(0);
  const token = session.accessToken;
  const admin = session.profile.role === 'ORGANIZER';
  const refresh = useCallback(async () => {
    const id = ++requestSequence.current;
    try {
      const state = await api<TeamState | Overview>(admin ? 'admin/overview' : 'team/state', token);
      if (id === requestSequence.current) setState(state);
    } catch (err) {
      if (id !== requestSequence.current) return;
      if (err instanceof RequestFailure && err.status === 401) endSession();
      else setError((err as Error).message);
    }
  }, [admin, endSession, token]);

  useEffect(() => {
    void refresh();
    const socket = io({ path: '/round2/socket.io', transports: ['polling'], auth: { token } });
    socket.on('connect', refresh);
    socket.on('round2:changed', refresh);
    const interval = setInterval(refresh, 5000);
    return () => { requestSequence.current++; clearInterval(interval); socket.disconnect(); };
  }, [refresh, token]);

  const run: Run = async action => {
    setBusy(true);
    setError('');
    try { await action(); await refresh(); return true; }
    catch (err) {
      if (err instanceof RequestFailure && err.status === 401) endSession();
      else { setError((err as Error).message); await refresh(); }
      return false;
    } finally { setBusy(false); }
  };
  return <>
    {error && <Notice kind="err">{error}</Notice>}
    {!state && <p className="dim">Loading the Round 2 dashboard…</p>}
    {state && (admin
      ? <Organizer state={state as Overview} token={token} run={run} busy={busy} />
      : <Participant state={state as TeamState} token={token} run={run} busy={busy} />)}
  </>;
}

function Participant({ state, token, run, busy }: { state: TeamState; token: string; run: Run; busy: boolean }) {
  const [tab, setTab] = useState<'context' | 'growth'>('context');
  const [body, setBody] = useState('');
  const attempt = useRef<{ question: string; body: string; key: string }>();
  const current = state.questions.find(item => item.question.status === 'ACTIVE')?.question;
  useEffect(() => { setBody(''); }, [current?.id]);
  const answered = state.questions.filter(item => item.answer).length;
  async function submitAnswer(event: FormEvent) {
    event.preventDefault();
    if (!current || !body.trim()) return;
    const text = body.trim();
    if (attempt.current?.question !== current.id || attempt.current.body !== text) {
      attempt.current = { question: current.id, body: text, key: crypto.randomUUID() };
    }
    const key = attempt.current.key;
    if (await run(() => api('team/answers', token, { questionId: current.id, body: text, idempotencyKey: key }))) {
      setBody('');
      attempt.current = undefined;
    }
  }
  const ready = useEventProgress(state.round.status === 'ENDED')?.roundThreeReady;
  const redirect = useRef(false);
  const continueToRoundThree = useCallback(async () => {
    await linkRoundThreeTeam(token);
    location.hash = '#/invest';
  }, [token]);
  useEffect(() => {
    if (state.round.status !== 'ENDED' || !ready || redirect.current) return;
    redirect.current = true;
    void run(continueToRoundThree);
  }, [state.round.status, ready, run, continueToRoundThree]);
  return <>
    <section className="panel">
      <h2 className="panel__title">{state.team.name} · {state.team.domain ?? 'Business team'}</h2>
      <p>{state.round.status}</p>
      <div className="row">
        <button type="button" className="btn btn--ghost" aria-pressed={tab === 'context'} onClick={() => setTab('context')}>Business Context</button>
        <button type="button" className="btn btn--ghost" aria-pressed={tab === 'growth'} onClick={() => setTab('growth')}>Business Growth</button>
      </div>
      {tab === 'context' ? <>
        <p>{state.context?.background || 'Business context will appear when provided by the organizer.'}</p>
        {(['updates', 'case_studies'] as const).map(key => {
          const items = (state.context?.[key] ?? []).flatMap(entry => {
            if (typeof entry === 'string') return entry.trim() ? [entry] : [];
            if (!entry || typeof entry !== 'object') return [];
            const item = entry as Record<string, unknown>;
            const text = [item.title, item.body ?? item.summary ?? item.description].filter(part => typeof part === 'string').join(' · ');
            return text ? [text] : [];
          });
          return items.length ? <div key={key}><h3>{key === 'updates' ? 'Current updates' : 'Case studies'}</h3><ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul></div> : null;
        })}
      </> : <>
        <p>{answered} of {state.round.question_limit} questions answered</p>
        <progress max={state.round.question_limit} value={answered} />
        {state.results && <p>Round 2 XP <strong>{state.results.totalXP}</strong></p>}
      </>}
    </section>
    {state.round.status === 'LIVE' && current && <form className="panel" onSubmit={submitAnswer}>
      <h2 className="panel__title">{current.title}</h2>
      <p>{current.body}</p>
      <label className="field">Your response<textarea className="input" value={body} maxLength={4000} required onChange={e => setBody(e.target.value)} /></label>
      <button className="btn btn--primary" disabled={busy || !body.trim()}>Submit response</button>
    </form>}
    {state.round.status !== 'ENDED' && (state.round.status !== 'LIVE' || !current) && <section className="panel">
      {state.round.status === 'PAUSED' ? 'The organizer has paused Round 2.' :
        state.round.status === 'DRAFT' ? 'Waiting for the organizer to start Round 2.' :
          'Waiting for the next crisis question or for the organizer to end Round 2.'}
    </section>}
    {state.questions.some(item => item.answer) && <section className="panel">
      <h2 className="panel__title">Submitted responses</h2>
      {state.questions.filter(item => item.answer).map(({ question, answer }) => (
        <details key={question.id}><summary>{question.title} · {answer?.evaluation_status}</summary><p>{answer?.body}</p></details>
      ))}
    </section>}
    {state.round.status === 'ENDED' && <section className="panel">
      <p>Final XP <strong>{state.results?.totalXP ?? 0}</strong></p>
      <button className="btn btn--primary" disabled={busy} onClick={() => void run(continueToRoundThree)}>Continue to Round 3</button>
    </section>}
  </>;
}

function Organizer({ state, token, run, busy }: { state: Overview; token: string; run: Run; busy: boolean }) {
  const [domain, setDomain] = useState('');
  const [accountMessage, setAccountMessage] = useState('');
  const post = (path: string, body: unknown = {}) => run(() => api(path, token, body));
  const status = state.round.status;
  const scopeId = domain || state.domains[0]?.id || '';
  async function startRoundThree() {
    await request('/api/round/start-from-round2', token, {});
    openRoundThree();
  }
  function openRoundThree() {
    sessionStorage.setItem(ADMIN_TOKEN, `r2.${token}`);
    location.hash = '#/admin';
  }
  return <>
    <HuntControls token={token} />
    <section className="panel">
      <h2 className="panel__title">Organizer dashboard</h2>
      <p>Round 2 · {status}</p>
      {!state.aiConfigured && <Notice kind="err">The AI provider is unconfigured. Submitted answers will wait for evaluation.</Notice>}
      <div className="row">
        {status === 'DRAFT' && <button className="btn btn--primary" disabled={busy} onClick={() => void post('admin/round/start')}>Start Round 2</button>}
        {status === 'LIVE' && <button className="btn btn--ghost" disabled={busy} onClick={() => void post('admin/round/pause')}>Pause</button>}
        {status === 'PAUSED' && <button className="btn btn--ghost" disabled={busy} onClick={() => void post('admin/round/resume')}>Resume</button>}
        {(status === 'LIVE' || status === 'PAUSED') && <button className="btn btn--danger" disabled={busy} onClick={() => {
          if (confirm('End Round 2 and start Round 3 from final XP?')) {
            void run(async () => {
              await api('admin/round/end', token, {});
              await startRoundThree();
            });
          }
        }}>End Round 2</button>}
        {status === 'ENDED' && <>
          <button className="btn btn--primary" disabled={busy} onClick={() => void run(startRoundThree)}>Start Round 3 from final XP</button>
          <button className="btn btn--ghost" onClick={openRoundThree}>Round 3 controls</button>
        </>}
      </div>
    </section>
    {status !== 'ENDED' && <section className="panel">
      <h2 className="panel__title">Domain crisis controls</h2>
      <form onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void post('admin/questions', { scope: `domain:${scopeId}`, title: data.get('title'), body: data.get('body') });
      }}>
        <label className="field">Domain<select className="input" value={scopeId} onChange={e => setDomain(e.target.value)} required>
          {!state.domains.length && <option value="">Add a domain first</option>}
          {state.domains.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select></label>
        <label className="field">Crisis title<input className="input" name="title" minLength={3} maxLength={160} required /></label>
        <label className="field">Opening question<textarea className="input" name="body" minLength={10} maxLength={8000} required /></label>
        <div className="row">
          <button className="btn btn--primary" disabled={busy || !scopeId || status !== 'LIVE'}>Trigger Crisis</button>
          <button className="btn btn--ghost" type="button" disabled={busy || !scopeId || status !== 'LIVE'}
            onClick={() => void run(async () => {
              const result = await api<{ released: number }>(`admin/push/${scopeId}`, token, {});
              if (!result.released) throw new Error('This domain has no follow-up ready to reveal yet.');
            })}>Push Next Question</button>
        </div>
      </form>
    </section>}
    {status !== 'ENDED' && <form className="panel" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      void post('admin/settings', { interval: Number(data.get('interval')), limit: Number(data.get('limit')),
        showXp: data.has('showXp'), weights: { creativity: Number(data.get('creativity')), accuracy: Number(data.get('accuracy')),
          conciseness: Number(data.get('conciseness')) }, generationPrompt: data.get('generationPrompt'), scoringPrompt: data.get('scoringPrompt'),
      });
    }}>
      <h2 className="panel__title">Reveal, scoring and AI settings</h2>
      <label className="field">Reveal delay in minutes<input className="input" type="number" name="interval" min={2} max={20} defaultValue={state.round.question_interval_minutes} required /></label>
      <label className="field">Questions per team<input className="input" type="number" name="limit" min={1} max={30} defaultValue={state.round.question_limit} required /></label>
      {(['creativity', 'accuracy', 'conciseness'] as const).map(dimension => (
        <label className="field" key={dimension}>{dimension} weight<input className="input" type="number" name={dimension} min={0} step="any" defaultValue={state.weights?.[dimension] ?? 1 / 3} required /></label>
      ))}
      <label className="field">Question generation prompt<textarea className="input" name="generationPrompt" defaultValue={state.prompts?.generation_prompt ?? ''} /></label>
      <label className="field">Scoring prompt<textarea className="input" name="scoringPrompt" defaultValue={state.prompts?.scoring_prompt ?? ''} /></label>
      <p><label><input type="checkbox" name="showXp" defaultChecked={state.round.show_xp} /> Show XP live to teams and on the event leaderboard</label></p>
      <button className="btn btn--primary" disabled={busy}>Save settings</button>
    </form>}
    {status === 'DRAFT' && <section className="panel">
      <h2 className="panel__title">Domains and teams</h2>
      <form onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        void post('admin/domains', { name: data.get('name') }).then(ok => { if (ok) form.reset(); });
      }}>
        <label className="field">New domain name<input className="input" name="name" maxLength={100} required /></label>
        <button className="btn btn--ghost" disabled={busy}>Add domain</button>
      </form>
      <form onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        void post('admin/teams', Object.fromEntries(data)).then(ok => { if (ok) form.reset(); });
      }}>
        <label className="field">Team name<input className="input" name="name" maxLength={100} required /></label>
        <label className="field">Business domain<select className="input" name="domainId" required defaultValue="">
          <option value="">Choose a domain</option>
          {state.domains.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select></label>
        <label className="field">Background<textarea className="input" name="background" /></label>
        <label className="field">Updates, one per line<textarea className="input" name="updates" /></label>
        <label className="field">Case study<textarea className="input" name="caseStudy" /></label>
        <button className="btn btn--primary" disabled={busy || !state.domains.length}>Save team and context</button>
      </form>
    </section>}
    {status === 'DRAFT' && state.leaderboard.length > 0 && <section className="panel">
      <h2 className="panel__title">Team sign-in accounts</h2>
      <form onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = Object.fromEntries(new FormData(form));
        setAccountMessage('');
        void run(async () => {
          const account = await api<{ teamName: string; email: string }>('admin/team-accounts', token, data);
          setAccountMessage(`Created ${account.email} for ${account.teamName}.`);
          form.reset();
        });
      }}>
        <label className="field">Team<select className="input" name="teamId" required defaultValue="">
          <option value="">Choose a team</option>
          {state.leaderboard.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
        </select></label>
        <label className="field">Sign-in email<input className="input" type="email" name="email" maxLength={320} autoComplete="off" required /></label>
        <label className="field">Initial password<input className="input" type="password" name="password" minLength={12} maxLength={72} autoComplete="new-password" required /></label>
        <button className="btn btn--primary" disabled={busy}>Create team account</button>
      </form>
      {accountMessage && <Notice kind="ok">{accountMessage}</Notice>}
    </section>}
    <section className="panel">
      <h2 className="panel__title">XP standings</h2>
      <ol>{state.leaderboard.map(row => <li key={row.id}>{row.name} · {row.domain || 'Unassigned'} · {row.total_xp} XP</li>)}</ol>
      {state.failed.map(answer => <p key={answer.id}>
        Evaluation failed for {state.leaderboard.find(team => team.id === answer.team_id)?.name ?? 'team'}{' '}
        <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void post(`admin/retry/${answer.id}`)}>Retry evaluation</button>
      </p>)}
    </section>
  </>;
}
