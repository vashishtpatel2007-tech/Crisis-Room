import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { LlmClient } from './llm.client';
import { calculateXp } from './scoring';

type Json = Record<string, unknown>;
type Evaluated = { creativity:number; accuracy:number; conciseness:number; reasoning:{creativity:string;accuracy:string;conciseness:string}; mistakes:string[]; followUpRecommended:boolean; difficultyRecommendation:string };

@Injectable()
export class AiService implements OnModuleInit {
  private readonly logger = new Logger(AiService.name);
  private readonly db?: SupabaseClient;
  private worker?: NodeJS.Timeout;
  constructor(private readonly llm: LlmClient) {
    if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) this.db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession:false } });
  }
  onModuleInit() { if (this.db) { void this.drain(); this.worker = setInterval(() => void this.drain(), 4000); } }
  onModuleDestroy() { if (this.worker) clearInterval(this.worker); }
  private requireDb() { if (!this.db) throw new Error('Supabase service client not configured'); return this.db; }
  private async drain() {
    const db=this.db; if(!db)return;
    const {data,error}=await db.from('answers').select('id').eq('evaluation_status','PENDING').order('submitted_at').limit(5);
    if(error){this.logger.error(`Answer worker query failed: ${error.message}`);return;}
    for(const item of data??[]) try { await this.evaluate(item.id); } catch(e) { this.logger.error(`Evaluation ${item.id} failed: ${String(e)}`); await db.from('answers').update({evaluation_status:'FAILED'}).eq('id',item.id).eq('evaluation_status','PROCESSING'); }
  }
  async evaluate(answerId:string) {
    const db=this.requireDb();
    const claimed=await db.rpc('claim_answer_evaluation',{p_answer_id:answerId});
    if(claimed.error) throw new Error(claimed.error.message);
    if(!claimed.data) return; // Another worker already owns or completed this evaluation.
    try {
      const {data:answer,error}=await db.from('answers').select('id,team_id,question_id,body,submitted_at').eq('id',answerId).single();
      if(error||!answer) throw new Error('Answer could not be loaded');
      const {data:team}=await db.from('teams').select('id,name,domain_id,domains(name,prompt)').eq('id',answer.team_id).single();
      const {data:context}=await db.from('business_contexts').select('*').eq('team_id',answer.team_id).maybeSingle();
      const {data:question}=await db.from('questions').select('*').eq('id',answer.question_id).single();
      const {data:history}=await db.from('questions').select('id,parent_question_id,source,title,body,status,created_at,answers(body,submitted_at,answer_scores(creativity,accuracy,conciseness,mistakes,final_xp))').eq('team_id',answer.team_id).order('created_at');
      const {data:teamXp}=await db.from('team_xp').select('total_xp').eq('team_id',answer.team_id).maybeSingle();
      const {data:scoreConfig}=await db.from('scoring_configs').select('creativity,accuracy,conciseness').order('created_at',{ascending:false}).limit(1).maybeSingle();
      const {data:prompts}=await db.from('ai_prompt_configs').select('*').or(`scope.eq.GLOBAL,domain_id.eq.${team?.domain_id},team_id.eq.${answer.team_id}`);
      const {data:mistakes}=await db.from('answer_scores').select('mistakes').eq('answer_id',answerId).maybeSingle();
      const weights=scoreConfig??{creativity:.3333,accuracy:.3333,conciseness:.3334};
      const all=prompts??[]; const teamPrompt=all.find(x=>x.scope==='TEAM'); const domainPrompt=all.find(x=>x.scope==='DOMAIN'); const globalPrompt=all.find(x=>x.scope==='GLOBAL');
      const system=[globalPrompt?.scoring_prompt,domainPrompt?.scoring_prompt,teamPrompt?.scoring_prompt].filter(Boolean).join('\n');
      const result=await this.llm.json<Evaluated>(system||'Evaluate the answer against the supplied business and crisis context. Score creativity, accuracy, and conciseness from 0 to 10. Return JSON with those numeric fields, concise per-dimension reasoning, mistakes (string array), followUpRecommended (boolean), and difficultyRecommendation.',{
        team,context,question,answer:answer.body,history,runningXP:teamXp?.total_xp??0,previousMistakes:mistakes?.mistakes??[],rubric:{scores:'0..10',weights},
      });
      this.validateEvaluation(result);
      const xp=calculateXp(result,weights);
      const {error:saveError}=await db.rpc('finalize_answer_score',{p_answer_id:answerId,p_creativity:result.creativity,p_accuracy:result.accuracy,p_conciseness:result.conciseness,p_creativity_weight:weights.creativity,p_accuracy_weight:weights.accuracy,p_conciseness_weight:weights.conciseness,p_base_xp:xp,p_reasoning:result.reasoning,p_mistakes:result.mistakes,p_follow_up:result.followUpRecommended,p_difficulty:result.difficultyRecommendation});
      if(saveError) throw new Error(saveError.message);
      if(result.followUpRecommended) await this.generateFollowUp(answer.team_id,answer.question_id,answerId,result);
    } catch(error) {
      await db.from('answers').update({evaluation_status:'FAILED'}).eq('id',answerId).eq('evaluation_status','PROCESSING');
      throw error;
    }
  }
  private validateEvaluation(value:Evaluated) {
    if(!value||![value.creativity,value.accuracy,value.conciseness].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=10)) throw new Error('LLM returned invalid score values');
    if(!value.reasoning||!['creativity','accuracy','conciseness'].every(k=>typeof value.reasoning[k as keyof Evaluated['reasoning']]==='string')) throw new Error('LLM returned malformed reasoning');
    if(!Array.isArray(value.mistakes)||!value.mistakes.every(x=>typeof x==='string')||typeof value.followUpRecommended!=='boolean'||typeof value.difficultyRecommendation!=='string') throw new Error('LLM returned malformed evaluation metadata');
  }
  private async generateFollowUp(teamId:string,parentQuestionId:string,answerId:string,evaluation:Evaluated) {
    const db=this.requireDb();
    const {data:team}=await db.from('teams').select('id,name,domain_id,domains(name,prompt)').eq('id',teamId).single();
    const {data:context}=await db.from('business_contexts').select('*').eq('team_id',teamId).maybeSingle();
    const {data:history}=await db.from('questions').select('id,parent_question_id,source,title,body,status,answers(body,answer_scores(creativity,accuracy,conciseness,mistakes))').eq('team_id',teamId).order('created_at');
    const {data:xp}=await db.from('team_xp').select('total_xp').eq('team_id',teamId).maybeSingle();
    const {data:prompts}=await db.from('ai_prompt_configs').select('*').or(`scope.eq.GLOBAL,domain_id.eq.${team?.domain_id},team_id.eq.${teamId}`);
    const all=prompts??[]; const system=[all.find(x=>x.scope==='GLOBAL')?.generation_prompt,all.find(x=>x.scope==='DOMAIN')?.generation_prompt,all.find(x=>x.scope==='TEAM')?.generation_prompt].filter(Boolean).join('\n');
    const next=await this.llm.json<{title:string;question:string}>(system||'Generate one adaptive business-simulation follow-up question from the complete context, answer history, scores, mistakes, and unresolved issues. Never assign a team or decide timing. Do not invent business facts. Return JSON with title and question.',{team,context,history,runningXP:xp?.total_xp??0,currentEvaluation:evaluation,difficulty:evaluation.difficultyRecommendation});
    if(typeof next.title!=='string'||next.title.length<3||next.title.length>160||typeof next.question!=='string'||next.question.length<10||next.question.length>8000) throw new Error('LLM returned invalid follow-up question');
    const {error}=await db.rpc('create_ai_follow_up',{p_team_id:teamId,p_parent_question_id:parentQuestionId,p_answer_id:answerId,p_title:next.title,p_body:next.question});
    if(error) throw new Error(error.message);
  }
}
