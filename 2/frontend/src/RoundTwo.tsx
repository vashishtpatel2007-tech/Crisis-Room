import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { io } from 'socket.io-client';
import { api, linkRoundThreeTeam, request, RequestFailure, sessionAccessToken, SignIn, openPreview, useEventSession, type Session } from '../../../EventSession';
import { useEventProgress } from '../../../EventProgress';
import { Arrow, Eyebrow, Notice } from '../../../ui';

type Round = { status: 'DRAFT' | 'LIVE' | 'PAUSED' | 'ENDED'; question_interval_minutes: number; question_limit: number; show_xp: boolean; standings_published?: boolean };
type Weights = { creativity: number; accuracy: number; conciseness: number };
type Team = { teamId: string; name: string; round2Xp: number };
type Domain = { id: string; name: string; triggered: boolean; board_slot?: number | null };
type Evaluation = {
  id: string; team: string; question: string; status: 'PENDING' | 'PROCESSING' | 'FAILED' | 'COMPLETE';
  response?: string; responseMs?: number;
  score: (Weights & { xp: number; reasoning?: Partial<Record<keyof Weights, string>>; mistakes?: string[] }) | null;
};
type ScopedPrompt = {
  scope: 'DOMAIN' | 'TEAM'; domain_id: string | null; team_id: string | null;
  generation_prompt: string | null; scoring_prompt: string | null; difficulty_instructions: string | null;
};
type Overview = {
  round: Round; domains: Domain[]; weights: Weights | null;
  prompts: { generation_prompt: string | null; scoring_prompt: string | null } | null;
  scopedPrompts?: ScopedPrompt[];
  questionQueue?: { id: string; title: string; team: string; scheduledFor: string }[];
  leaderboard: { id: string; name: string; domain: string | null; total_xp: number; waiting?: boolean }[];
  evaluations: Evaluation[]; aiConfigured: boolean;
};
type Answer = { body: string; evaluation_status: string };
type TeamState = {
  team: { name: string; domain: string | null }; round: Round;
  context: { background?: string; updates?: unknown[]; case_studies?: unknown[] } | null;
  questions: { question: { id: string; title: string; body: string; status: string }; answer: Answer | null }[];
  results: { totalXP: number } | null;
};

export async function getRoundTwoResults(signal?: AbortSignal): Promise<{ published: boolean; teams: Team[] }> {
  const response = await fetch('/api/round2/results', { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('Round 2 standings are unavailable');
  const { published, teams } = await response.json() as { published?: boolean; teams: Team[] | null };
  return { published: published ?? !!teams?.length, teams: teams ?? [] };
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
        {session?.profile.role === 'ORGANIZER'
          ? <a href="#/admin" className="btn btn--primary">Open event administration</a>
          : session ? <Dashboard key={session.profile.team_id} session={session} endSession={endSession} /> : <SignIn onLogin={signIn} />}
      </div>
    </main>
  );
}

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

export function RoundTwoControls({ session, endSession, onRoundThree }: {
  session: Session; endSession: () => void; onRoundThree: () => void;
}) {
  return <Dashboard session={session} endSession={endSession} onRoundThree={onRoundThree} />;
}

function Dashboard({ session, endSession, onRoundThree }: {
  session: Session; endSession: () => void; onRoundThree?: () => void;
}) {
  const [state, setState] = useState<TeamState | Overview>();
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const requestSequence = useRef(0);
  const token = session.accessToken;
  const admin = session.profile.role === 'ORGANIZER';
  const refresh = useCallback(async () => {
    const id = ++requestSequence.current;
    try {
      const next = admin
        ? await api<Overview>('admin/overview', token).then(overview => ({
          ...overview,
          domains: overview.domains ?? [],
          leaderboard: overview.leaderboard ?? [],
          evaluations: overview.evaluations ?? [],
        }))
        : await api<TeamState>('team/state', token);
      if (id === requestSequence.current) { setState(next); setLoadError(''); }
    } catch (err) {
      if (id !== requestSequence.current) return;
      if (err instanceof RequestFailure && err.status === 401) endSession();
      else setLoadError((err as Error).message);
    }
  }, [admin, endSession, token]);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await refresh();
      if (active) timer = setTimeout(poll, openPreview ? 1000 : 5000);
    }
    void poll();
    const socket = openPreview ? undefined : io({ path: '/round2/socket.io', transports: ['polling', 'websocket'], auth: { token } });
    socket?.on('connect', refresh);
    socket?.on('round2:changed', refresh);
    return () => { active = false; requestSequence.current++; clearTimeout(timer); socket?.disconnect(); };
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
    {(error || loadError) && <Notice kind="err">{error || loadError}</Notice>}
    {!state && <p className="dim">Loading the Round 2 dashboard…</p>}
    {state && (admin
      ? <Organizer state={state as Overview} token={token} run={run} busy={busy} onRoundThree={onRoundThree} />
      : <Participant state={state as TeamState} token={token} run={run} busy={busy} />)}
  </>;
}

function Participant({ state, token, run, busy }: { state: TeamState; token: string; run: Run; busy: boolean }) {
  const [draft, setDraft] = useState<{ question: string; text: string }>();
  const [acknowledged, setAcknowledged] = useState<string>();
  const [failedQuestion, setFailedQuestion] = useState<string>();
  const responseInput = useRef<HTMLTextAreaElement>(null);
  const attempt = useRef<{ question: string; body: string; key: string }>();
  const sending = useRef(false);
  const current = state.round.status === 'LIVE'
    ? state.questions.find(item => item.question.status === 'ACTIVE')?.question : undefined;
  const body = draft && draft.question === current?.id ? draft.text : '';

  function openCrisis() {
    if (!current || !responseInput.current) return;
    setAcknowledged(current.id);
    const input = responseInput.current;
    input.focus({ preventScroll: true });
    input.closest('form')?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'start',
    });
  }
  const answered = state.questions.filter(item => item.answer).length;
  const evaluated = state.questions.filter(item => item.answer?.evaluation_status === 'COMPLETE').length;
  const growth = state.results ? Number(state.results.totalXP) : evaluated * 10;
  const target = state.round.question_limit * 10;
  async function submitAnswer(event: FormEvent) {
    event.preventDefault();
    if (!current || busy || sending.current || !body.trim()) return;
    const text = body.trim();
    if (attempt.current?.question !== current.id || attempt.current.body !== text) {
      attempt.current = { question: current.id, body: text, key: crypto.randomUUID() };
    }
    const key = attempt.current.key;
    sending.current = true;
    setFailedQuestion(undefined);
    try {
      if (await run(() => api('team/answers', token, { questionId: current.id, body: text, idempotencyKey: key }))) {
        setDraft(previous => previous?.question === current.id ? undefined : previous);
        attempt.current = undefined;
      } else {
        setFailedQuestion(current.id);
      }
    } finally {
      sending.current = false;
    }
  }
  const ready = useEventProgress(state.round.status === 'ENDED')?.roundThreeReady;
  const redirect = useRef(false);
  const continueToRoundThree = useCallback(async () => {
    await linkRoundThreeTeam(token);
    location.hash = '#/round-3';
  }, [token]);
  useEffect(() => {
    if (state.round.status !== 'ENDED' || !ready || redirect.current) return;
    redirect.current = true;
    void run(continueToRoundThree);
  }, [state.round.status, ready, run, continueToRoundThree]);
  return <div className="r2-team-desk">
    <section className="r2-desk-header" aria-label="Team status">
      <h2 className="panel__title">{state.team.name} · {state.team.domain ?? 'Business team'}</h2>
      <span className={`live${state.round.status === 'LIVE' ? '' : ' is-off'}`}>{state.round.status}</span>
    </section>
    <div className="desk r2-team-cards">
      <section className="poster-card r2-context-card" aria-labelledby="business-context-heading">
        <h3 id="business-context-heading" className="panel__title">Business Context</h3>
        <p>{state.context?.background || 'Business context will appear when provided by the organizer.'}</p>
        {(['updates', 'case_studies'] as const).map(key => {
          const items = (state.context?.[key] ?? []).flatMap(entry => {
            if (typeof entry === 'string') return entry.trim() ? [entry] : [];
            if (!entry || typeof entry !== 'object') return [];
            const item = entry as Record<string, unknown>;
            const text = [item.title, item.body ?? item.summary ?? item.description].filter(part => typeof part === 'string').join(' · ');
            return text ? [text] : [];
          });
          return items.length ? <div className="r2-context-detail" key={key}>
            <h4>{key === 'updates' ? 'Current updates' : 'Case studies'}</h4>
            <ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul>
          </div> : null;
        })}
      </section>
      <section className="poster-card r2-growth-card" aria-labelledby="business-growth-heading">
        <h3 id="business-growth-heading" className="panel__title">Business Growth</h3>
        <div className="wallet__big r2-growth-value">
          {state.results ? <>{state.results.totalXP} <small>XP</small></>
            : <>{evaluated}<small> / {state.round.question_limit}</small></>}
        </div>
        <label className="r2-growth-meter">
          {state.results ? 'Business growth by earned XP' : 'Business milestones completed'}
          <progress max={target} value={growth} />
        </label>
        <dl className="wallet__facts">
          <div><dt>Answered</dt><dd>{answered} / {state.round.question_limit}</dd></div>
          <div><dt>Evaluated</dt><dd>{evaluated}</dd></div>
        </dl>
      </section>
    </div>
    {current && <>
      {acknowledged !== current.id && <aside className="r2-crisis-popup" aria-label="Crisis notification">
        <span className="r2-crisis-mark" aria-hidden="true">!</span>
        <div className="r2-crisis-message" role="status">
          <strong>Crisis alert</strong>
          <p>{current.title}</p>
        </div>
        <button type="button" className="btn btn--sm r2-crisis-open" onClick={openCrisis}>Open crisis <Arrow /></button>
        <button type="button" className="r2-crisis-dismiss" aria-label="Dismiss crisis alert"
          onClick={() => setAcknowledged(current.id)}>×</button>
      </aside>}
      <form className="panel r2-response" onSubmit={submitAnswer} aria-labelledby="active-crisis-heading">
        <p className="mono-label r2-live-crisis"><span aria-hidden="true">!</span> Live crisis</p>
        <h3 id="active-crisis-heading" className="panel__title">{current.title}</h3>
        <p className="r2-question">{current.body}</p>
        <label className="field">Your response
          <textarea ref={responseInput} className="input" rows={5} value={body} maxLength={4000} required
            placeholder="How would your team solve this?"
            onChange={event => setDraft({ question: current.id, text: event.target.value })} />
        </label>
        {failedQuestion === current.id && <Notice kind="err">Your draft is still here. Check the connection or round status, then try again.</Notice>}
        <button className="btn btn--primary" disabled={busy || !body.trim()}>{busy ? 'Submitting…' : 'Submit response'}</button>
      </form>
    </>}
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
  </div>;
}

function DomainBoard({ state, post, push, busy }: {
  state: Overview;
  post: (path: string, body?: object) => Promise<boolean>;
  push: (domain: Domain) => void;
  busy: boolean;
}) {
  const status = state.round.status;
  const canAssign = status !== 'DRAFT' && status !== 'ENDED' && !state.domains.some(domain => domain.triggered);
  const primary = [1, 2, 3].map(slot => ({
    slot, domain: state.domains.find(domain => domain.board_slot === slot),
  }));
  const cards = [...primary, ...state.domains.filter(domain => !domain.board_slot).map(domain => ({ slot: undefined, domain }))];
  function move(teamId: string, cardKey: string) {
    if (!canAssign || busy || !state.leaderboard.some(team => team.id === teamId)) return;
    if (!cardKey) { void post('admin/domain-board', { action: 'unassign', teamId }); return; }
    const card = cards.find(({ slot, domain }) => cardKey === (domain?.id ?? String(slot)));
    if (card) void post('admin/domain-board', {
      action: 'assign', teamId, domainId: card.domain?.id, slot: card.slot,
    });
  }

  return <section className="panel">
    <h2 className="panel__title">Domain crisis controls</h2>
    <div className="r2-domain-layout">
      <div className="r2-domain-cards">
        {cards.map(({ slot, domain }) => {
          const key = domain?.id ?? String(slot);
          const name = domain?.name ?? `Domain ${slot}`;
          const teams = domain ? state.leaderboard.filter(team => team.domain === domain.name) : [];
          return <details key={slot ?? key} className="r2-domain-card"
            onDragOver={event => {
              if (canAssign && !busy && event.dataTransfer.types.includes('application/x-crisis-team')) {
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
              }
            }}
            onDrop={event => {
              event.preventDefault();
              const teamId = event.dataTransfer.getData('application/x-crisis-team');
              if (teamId) move(teamId, key);
            }}>
            <summary><strong>{name}</strong><span>{teams.length} {teams.length === 1 ? 'team' : 'teams'} · {domain?.triggered ? 'Crisis triggered' : 'Ready to set up'}</span></summary>
            <section aria-label={name}>
              {status !== 'ENDED' && <form onSubmit={event => {
                event.preventDefault();
                const fields = new FormData(event.currentTarget);
                void post('admin/domain-board', { action: 'rename', domainId: domain?.id, slot, name: fields.get('name') });
              }}>
                <label className="field">Domain name<input key={name} className="input" name="name" defaultValue={name} maxLength={100} required /></label>
                <button className="btn btn--ghost btn--sm" disabled={busy}>Save name</button>
              </form>}
              <h3>Assigned teams</h3>
              {teams.length ? <ul>{teams.map(team => <li key={team.id}>{team.name} · {team.total_xp} XP</li>)}</ul>
                : <p className="dim">No teams assigned.</p>}
              {status !== 'ENDED' && domain && <>
                {domain.triggered
                ? <button className="btn btn--ghost" type="button" disabled={busy || status !== 'LIVE'}
                  onClick={() => push(domain)}>Push Next Question</button> : null}
                {(!domain.triggered || teams.some(team => team.waiting)) && <form onSubmit={event => {
                  event.preventDefault();
                  const fields = new FormData(event.currentTarget);
                  const scheduledFor = fields.get('openingAt');
                  void post('admin/questions', { scope: `domain:${domain.id}`, title: fields.get('title'), body: fields.get('body'),
                    scheduledFor: scheduledFor ? new Date(String(scheduledFor)).toISOString() : undefined });
                }}>
                  <label className="field">Crisis title<input className="input" name="title" minLength={3} maxLength={160} required /></label>
                  <label className="field">Opening question<textarea className="input" name="body" minLength={10} maxLength={8000} required /></label>
                  <label className="field">Opening time (optional)<input className="input" name="openingAt" type="datetime-local" /></label>
                  <button className="btn btn--primary" disabled={busy || status !== 'LIVE' || !teams.length}>Trigger Crisis</button>
                </form>}
              </>}
            </section>
          </details>;
        })}
      </div>
      <aside className="r2-roster" aria-labelledby="r2-roster-title">
        <h3 id="r2-roster-title">Advancing teams</h3>
        {status === 'DRAFT' ? <p className="dim">Teams appear after you confirm who advances from Round 1.</p>
          : !state.leaderboard.length ? <p className="dim">No advancing teams.</p>
          : <>
            <p className="dim">{canAssign ? 'Drag a team onto a domain card or choose its domain below.' : 'Team assignments are locked.'}</p>
            <ul>
              {state.leaderboard.map(team => {
                const assigned = state.domains.find(domain => domain.name === team.domain);
                return <li key={team.id} draggable={canAssign && !busy}
                  onDragStart={event => {
                    event.dataTransfer.setData('application/x-crisis-team', team.id);
                    event.dataTransfer.effectAllowed = 'move';
                  }}>
                  <strong>{team.name}</strong>
                  {canAssign ? <select className="input" aria-label={`Domain for ${team.name}`}
                    value={assigned?.id ?? ''} disabled={busy} onChange={event => move(team.id, event.target.value)}>
                    <option value="">Unassigned</option>
                    {cards.map(({ domain, slot }) => <option key={domain?.id ?? slot} value={domain?.id ?? String(slot)}>
                      {domain?.name ?? `Domain ${slot}`}
                    </option>)}
                  </select> : <span>{team.domain ?? 'Unassigned'}</span>}
                </li>;
              })}
            </ul>
          </>}
      </aside>
    </div>
  </section>;
}

function ScopedPrompts({ state, busy, post }: {
  state: Overview; busy: boolean; post: (path: string, body: unknown) => Promise<boolean>;
}) {
  const [selection, setSelection] = useState('');
  const [scope, target] = selection.split(':');
  const saved = state.scopedPrompts?.find(prompt => prompt.scope === scope &&
    (scope === 'DOMAIN' ? prompt.domain_id : prompt.team_id) === target);

  return <details className="panel">
    <summary className="panel__title">Domain and team AI prompts</summary>
    <label className="field">Prompt recipient<select className="input" value={selection}
      onChange={event => setSelection(event.target.value)}>
      <option value="">Choose a domain or team</option>
      <optgroup label="Domains">{state.domains.map(domain => <option key={domain.id}
        value={`DOMAIN:${domain.id}`}>{domain.name}</option>)}</optgroup>
      <optgroup label="Teams">{state.leaderboard.map(team => <option key={team.id}
        value={`TEAM:${team.id}`}>{team.name}</option>)}</optgroup>
    </select></label>
    {target && <form key={selection} onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      void post('admin/scoped-prompts', { ...Object.fromEntries(fields), scope, target });
    }}>
      <label className="field">Question generation prompt<textarea className="input" name="generationPrompt"
        maxLength={12000} defaultValue={saved?.generation_prompt ?? ''} /></label>
      <label className="field">Scoring prompt<textarea className="input" name="scoringPrompt"
        maxLength={12000} defaultValue={saved?.scoring_prompt ?? ''} /></label>
      <label className="field">Difficulty instructions<textarea className="input" name="difficulty"
        maxLength={12000} defaultValue={saved?.difficulty_instructions ?? ''} /></label>
      <button className="btn btn--ghost" disabled={busy}>Save prompts</button>
    </form>}
  </details>;
}

function Organizer({ state, token, run, busy, onRoundThree }: {
  state: Overview; token: string; run: Run; busy: boolean; onRoundThree?: () => void;
}) {
  const [accountMessage, setAccountMessage] = useState('');
  const post = (path: string, body: unknown = {}) => run(() => api(path, token, body));
  const status = state.round.status;
  const canConfigureDomains = status !== 'ENDED' && !state.domains.some(domain => domain.triggered);
  const outstanding = state.evaluations.filter(evaluation => evaluation.status !== 'COMPLETE').length;
  async function startRoundThree() {
    await request('/api/round/start-from-round2', await sessionAccessToken(token), {});
    onRoundThree?.();
  }
  return <>
    <section className="panel">
      <h2 className="panel__title">Organizer dashboard</h2>
      <p>Round 2 · {status}</p>
      {!state.aiConfigured && <Notice kind="err">The AI provider is unconfigured. Submitted answers will wait for evaluation.</Notice>}
      <div className="row">
        {status === 'DRAFT' && <p className="dim">To open Round 2, confirm the advancing teams in the Round 1 admin tab.</p>}
        {status === 'LIVE' && <button className="btn btn--ghost" disabled={busy} onClick={() => void post('admin/round/pause')}>Pause</button>}
        {status === 'PAUSED' && <button className="btn btn--ghost" disabled={busy} onClick={() => void post('admin/round/resume')}>Resume</button>}
        {(status === 'LIVE' || status === 'PAUSED') && <button className="btn btn--danger" disabled={busy || outstanding > 0} onClick={() => {
          if (confirm('End Round 2 and start Round 3 from final XP?')) {
            void run(async () => {
              await api('admin/round/end', token, {});
              await startRoundThree();
            });
          }
        }}>End Round 2</button>}
        {status === 'ENDED' && <>
          <button className="btn btn--primary" disabled={busy} onClick={() => void run(startRoundThree)}>Start Round 3 from final XP</button>
          <button className="btn btn--ghost" onClick={onRoundThree}>Round 3 controls</button>
        </>}
      </div>
      {outstanding > 0 && <p>Finish {outstanding} outstanding {outstanding === 1 ? 'evaluation' : 'evaluations'} before ending Round 2.</p>}
    </section>
    <DomainBoard state={state} post={post} busy={busy} push={domain => {
      void run(async () => {
        const result = await api<{ released: number }>(`admin/push/${domain.id}`, token, {});
        if (!result.released) throw new Error(`No follow-up is ready for ${domain.name} yet.`);
      });
    }} />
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
      <p><label><input type="checkbox" name="showXp" defaultChecked={state.round.show_xp} /> Show live XP to each team</label></p>
      <button className="btn btn--primary" disabled={busy}>Save settings</button>
    </form>}
    {status !== 'ENDED' && <ScopedPrompts state={state} busy={busy} post={post} />}
    {canConfigureDomains && <section className="panel">
      <h2 className="panel__title">Team business context</h2>
      <p className="dim">Add the team’s background, updates, and case study before the first crisis.</p>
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
        <label className="field">Email or team code<input className="input" type="text" name="email" maxLength={320} autoComplete="off" required /></label>
        <label className="field">Initial password<input className="input" type="password" name="password" minLength={openPreview ? 1 : 12} maxLength={72} autoComplete="new-password" required /></label>
        <button className="btn btn--primary" disabled={busy}>Create team account</button>
      </form>
      {accountMessage && <Notice kind="ok">{accountMessage}</Notice>}
    </section>}
    <section className="panel">
      <h2 className="panel__title">XP standings</h2>
      <button className="btn btn--ghost" disabled={busy}
        onClick={() => void post('admin/publication', { published: !state.round.standings_published })}>
        {state.round.standings_published ? 'Hide Round 2 standings' : 'Display Round 2 standings'}
      </button>
      <a className="btn btn--ghost" href="#/leaderboard" target="_blank" rel="noopener">Open leaderboard</a>
      <ol>{state.leaderboard.map(row => <li key={row.id}>{row.name} · {row.domain || 'Unassigned'} · {row.total_xp} XP</li>)}</ol>
    </section>
    {!!state.questionQueue?.length && <section className="panel">
      <h2 className="panel__title">Scheduled questions</h2>
      <ul>{state.questionQueue.map(question => <li key={question.id}>
        <strong>{question.team}</strong> · {question.title} · {new Date(question.scheduledFor).toLocaleString()}
        <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() =>
          void post(`admin/cancel-question/${question.id}`)}>Cancel scheduled question</button>
      </li>)}</ul>
    </section>}
    <section className="panel">
      <h2 className="panel__title">Answer evaluations</h2>
      {!state.evaluations.length && <p className="dim">No answers have been submitted.</p>}
      {state.evaluations.length > 0 && <ul>{state.evaluations.map(evaluation => (
        <li key={evaluation.id}>
          <strong>{evaluation.team}</strong> · {evaluation.question} · {evaluation.status.toLowerCase()}
          {evaluation.score && <div>
            {evaluation.score.xp} XP · Creativity {evaluation.score.creativity}/10 · Accuracy {evaluation.score.accuracy}/10 · Conciseness {evaluation.score.conciseness}/10
          </div>}
          {evaluation.response && <details>
            <summary>Review response{evaluation.responseMs != null && ` · ${Math.round(evaluation.responseMs / 1000)} seconds`}</summary>
            <p className="r2-copy">{evaluation.response}</p>
            {Object.entries(evaluation.score?.reasoning ?? {}).map(([dimension, reasoning]) =>
              <p key={dimension}><strong>{dimension}</strong> · {reasoning}</p>)}
            {!!evaluation.score?.mistakes?.length && <ul>{evaluation.score.mistakes.map((mistake, index) =>
              <li key={index}>{mistake}</li>)}</ul>}
          </details>}
          {evaluation.status === 'FAILED' && <button className="btn btn--ghost btn--sm" disabled={busy}
            onClick={() => void post(`admin/retry/${evaluation.id}`)}>Retry evaluation</button>}
        </li>
      ))}</ul>}
    </section>
  </>;
}
