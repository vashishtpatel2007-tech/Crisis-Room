import { useEffect, useState } from 'react';
import type { TeamRun } from '../shared/leaderboard-contract';
export function DemoPanel({token}:{token:string}){
  const [runs,setRuns]=useState<TeamRun[]>([]); const [error,setError]=useState(''); const [busy,setBusy]=useState(false);
  async function request(path:string,body?:object){
    const res=await fetch('/api/demo/'+path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
    if(!res.ok) throw new Error(`Request failed (${res.status})`);
    return res.json();
  }
  useEffect(()=>{let active=true;request('runs').then(v=>{if(active)setRuns(v)}).catch(e=>{if(active)setError(e.message)});return()=>{active=false}},[token]);
  async function emit(run:TeamRun,action:'start'|'advance'){
    setBusy(true);setError('');try{const updated:TeamRun=await request('event',{teamId:run.teamId,action,expectedSolved:run.solvedClues});setRuns(current=>current.map(r=>r.teamId===updated.teamId?updated:r));}catch(e){setError(String(e));try{setRuns(await request('runs'))}catch{}}finally{setBusy(false)}
  }
  return <section className="demo-panel"><p className="shell-kicker">LOCAL QA / NOT THE PARTICIPANT HUNT</p><h2>Simulate clue events</h2><p>These controls stand in for IIC-81. Advance simulates an already validated correct answer.</p>{error&&<p role="alert">{error}</p>}<div className="demo-grid">{runs.map(run=><article key={run.teamId}><strong>{run.teamName}</strong><span>{run.solvedClues}/{run.totalClues} clues</span><button disabled={busy||!!run.completedAt} onClick={()=>emit(run,run.startedAt?'advance':'start')}>{run.completedAt?'Finished':run.startedAt?'Correct answer +1':'Start run'}</button></article>)}</div></section>
}
