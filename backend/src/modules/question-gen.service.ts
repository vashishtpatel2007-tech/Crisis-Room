import { Injectable, Logger } from '@nestjs/common';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { LlmClient } from './llm.client';
import { LiveGateway } from './live.gateway';

/** Builds follow-ups from complete context; database logic owns routing and the three-question cap. */
@Injectable()
export class QuestionGenService {
  private readonly logger=new Logger(QuestionGenService.name);
  private readonly db?:SupabaseClient;
  constructor(private readonly llm:LlmClient,private readonly live:LiveGateway){if(process.env.SUPABASE_URL&&process.env.SUPABASE_SERVICE_ROLE_KEY)this.db=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false}});}
  async generate(answerId:string){
    if(!this.db)throw new Error('Supabase service client not configured');const db=this.db;
    const {data:job,error:jobError}=await db.from('ai_generation_jobs').select('team_id,question_id').eq('answer_id',answerId).single();if(jobError||!job)throw new Error(jobError?.message??'Follow-up job unavailable');
    const teamId=job.team_id;
    const [teamResult,contextResult,historyResult,xpResult,promptResult,evaluationResult]=await Promise.all([
      db.from('teams').select('id,name,domain_id,domains(name,prompt)').eq('id',teamId).single(),
      db.from('business_contexts').select('*').eq('team_id',teamId).maybeSingle(),
      db.from('questions').select('id,parent_question_id,source,title,body,status,created_at,answers!answers_question_id_fkey(body,submitted_at,answer_scores(creativity,accuracy,conciseness,mistakes))').eq('team_id',teamId).order('created_at'),
      db.from('team_xp').select('total_xp').eq('team_id',teamId).maybeSingle(),
      db.from('ai_prompt_configs').select('*'),
      db.from('answer_scores').select('creativity,accuracy,conciseness,reasoning,mistakes,difficulty_recommendation').eq('answer_id',answerId).single(),
    ]);
    for(const result of [teamResult,contextResult,historyResult,xpResult,promptResult,evaluationResult])if(result.error)throw new Error(result.error.message);
    const team=teamResult.data;if(!team||!evaluationResult.data)throw new Error('Team or answer evaluation is unavailable');const evaluation=evaluationResult.data;const all=promptResult.data??[];const global=all.find(x=>x.scope==='GLOBAL');const domain=all.find(x=>x.scope==='DOMAIN'&&x.domain_id===team.domain_id);const scoped=all.find(x=>x.scope==='TEAM'&&x.team_id===teamId);
    const system=[global?.generation_prompt,domain?.generation_prompt,scoped?.generation_prompt,global?.difficulty_instructions,domain?.difficulty_instructions,scoped?.difficulty_instructions].filter(Boolean).join('\n');
    const next=await this.llm.json<{title:string;question:string}>(system||'Generate one relevant, adaptive business follow-up from the complete business context, crisis, question-answer history, scores, mistakes, unresolved issues, and team XP. Strong answers get harder strategic constraints; poor answers get an understated challenge or hint. Never invent business facts. Do not assign recipients or release timing. Return JSON with title and question.',{team,context:contextResult.data,history:historyResult.data,runningXP:xpResult.data?.total_xp??0,currentEvaluation:evaluation,difficulty:evaluation.difficulty_recommendation});
    if(typeof next.title!=='string'||next.title.trim().length<3||next.title.length>160||typeof next.question!=='string'||next.question.trim().length<10||next.question.length>8000)throw new Error('LLM returned invalid follow-up question');
    const {data,error}=await db.rpc('create_ai_follow_up',{p_team_id:teamId,p_parent_question_id:job.question_id,p_answer_id:answerId,p_title:next.title.trim(),p_body:next.question.trim()});if(error)throw new Error(error.message);
    if(data?.created)this.live.team(teamId,data.status==='ACTIVE'?'question:new':'question:updated',{...data,teamId});
    return data;
  }
}
