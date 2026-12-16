import { Registration } from './Registration';
import { useRef, useState } from 'react';
import { HuntControls } from './1/RoundOne';
import { RoundTwoControls } from './2/frontend/src/RoundTwo';
import { Admin as RoundThreeControls } from './3/frontend/src/views/Admin';
import { activeRoundLink, useEventProgress } from './EventProgress';
import { api, SignIn, openPreview, useEventSession } from './EventSession';
import { Eyebrow, Notice } from './ui';

const stages = [
  { id: 0, label: 'Registration' },
  { id: 1, label: 'Round 1 · Operation Blackout' },
  { id: 2, label: 'Round 2 · Business Crisis' },
  { id: 3, label: 'Round 3 · Pitch Exchange' },
] as const;

type StageId = (typeof stages)[number]['id'];

export function EventAdmin() {
  const { session, signIn, endSession } = useEventSession();
  const [selected, setSelected] = useState<StageId>();
  const stageButtons = useRef<Partial<Record<StageId, HTMLButtonElement | null>>>({});
  const eventToken = session?.profile.role === 'ORGANIZER' ? `r2.${session.accessToken}` : undefined;
  const progress = useEventProgress(!!eventToken);
  const phase = activeRoundLink(progress);
  const active = selected ?? (phase === '#/round-3' ? 3 : phase === '#/round-2' ? 2 : 1);

  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState('');

  async function resetEvent() {
    if (!session || !window.confirm('Delete all participants and event data for every round? The admin account will be kept.')) return;
    setResetting(true);
    setResetError('');
    try {
      await api('admin/reset', session.accessToken, { confirmation: 'RESET' });
      window.location.reload();
    } catch (error) {
      setResetError((error as Error).message);
      setResetting(false);
    }
  }

  function advance(stage: StageId) {
    setSelected(stage);
    stageButtons.current[stage]?.focus();
  }

  return <main className="page"><div className="wrap">
    <div className="page-head">
      <div><Eyebrow>Crisis Room</Eyebrow><h1 className="display">Admin Page</h1></div>
      {session && <button className="btn btn--ghost" onClick={() => { endSession(); setSelected(undefined); }}>Sign out</button>}
    </div>
    {session?.profile.role === 'TEAM' && <Notice kind="err">Sign in with an organizer account to manage the event.</Notice>}
    {session && eventToken ? <>
      {openPreview && <section className="panel">
        <h2 className="panel__title">Reset event</h2>
        <p>Delete all participant accounts and data from all three rounds. Your admin account stays active.</p>
        <button type="button" className="btn btn--danger" disabled={resetting} onClick={() => void resetEvent()}>
          {resetting ? 'Resetting…' : 'Delete participants and reset event'}
        </button>
        {resetError && <Notice kind="err">{resetError}</Notice>}
      </section>}
      <nav aria-label="Event pages" className="row event-admin-tabs">
        {stages.map(stage => <button key={stage.id} type="button" ref={button => { stageButtons.current[stage.id] = button; }}
          className={`btn ${active === stage.id ? 'btn--primary' : 'btn--ghost'}`}
          aria-pressed={active === stage.id}
          onClick={() => setSelected(stage.id)}>{stage.label}</button>)}
      </nav>
      {active === 0 && <Registration token={session.accessToken} />}
      {active === 1 && <HuntControls token={session.accessToken} onRoundTwo={() => advance(2)} />}
      {active === 2 && <RoundTwoControls session={session} endSession={endSession} onRoundThree={() => advance(3)} />}
      {active === 3 && <RoundThreeControls eventToken={eventToken} />}
    </> : !session && <>
      <SignIn onLogin={signIn} organizer />
      {!openPreview && <details className="panel">
        <summary>Standalone Round 3 rehearsal</summary>
        <RoundThreeControls />
      </details>}
    </>}
  </div></main>;
}
