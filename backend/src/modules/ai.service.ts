import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { LlmClient } from './llm.client';
import { calculateXp } from './scoring';
import { LiveGateway } from './live.gateway';
import { QuestionGenService } from './question-gen.service';

type Evaluated = { creativity:number; accuracy:number; conciseness:number; reasoning:{creativity:string;accuracy:string;conciseness:string}; mistakes:string[]; followUpRecommended:boolean; difficultyRecommendation:string };

export function scoringRequestPayload(input:{team:unknown;context:unknown;question:unknown;answer:string;history:unknown;runningXP:number;previousMistakes:string[];weights:unknown}) {
  return {team:input.team,context:input.context,question:input.question,answer:input.answer,history:input.history,runningXP:input.runningXP,previousMistakes:input.previousMistakes,unresolvedIssues:input.previousMistakes,rubric:{scores:'0..10',weights:input.weights}};
}

@Injectable()
export class ScoringService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ScoringService.name);
  private readonly db?: SupabaseClient;
  private worker?: NodeJS.Timeout;
  constructor(private readonly llm: LlmClient, private readonly live: LiveGateway, private readonly questionGen:QuestionGenService) {
    if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) this.db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession:false } });
  }
  onModuleInit() { if (this.db) { void this.drain(); this.worker = setInterval(() => void this.drain(), Math.max(1000,Number(process.env.SCORING_WORKER_POLL_MS||10000))); } }
  onModuleDestroy() { if (this.worker) clearInterval(this.worker); }
  private requireDb() { if (!this.db) throw new Error('Supabase service client not configured'); return this.db; }
  private async drain() {
    const db=this.db; if(!db)return;
    const {data,error}=await db.from('answers').select('id').eq('evaluation_status','PENDING').order('submitted_at').limit(5);
    if(error){this.logger.error(`Answer worker query failed: ${error.message}`);return;}
    for(const item of data??[]) try { await this.evaluate(item.id); } catch(e) {
      this.logger.error(`Evaluation ${item.id} failed: ${String(e)}`);
      const {data:answer}=await db.from('answers').select('evaluation_attempts').eq('id',item.id).single();
      const attempts=answer?.evaluation_attempts??3;
      await db.from('answers').update({evaluation_status:attempts<3?'PENDING':'FAILED',evaluation_error:String(e).slice(0,1000),evaluation_claimed_at:null}).eq('id',item.id).eq('evaluation_status','PROCESSING');
    }
    const {data:jobs,error:jobsError}=await db.from('ai_generation_jobs').select('answer_id').eq('status','PENDING').order('created_at').limit(5);
    if(jobsError)this.logger.error(`Follow-up queue query failed: ${jobsError.message}`);
    for(const job of jobs??[]) {
      const claim=await db.rpc('claim_followup_generation',{p_answer_id:job.answer_id});if(claim.error||!claim.data)continue;
      try { await this.questionGen.generate(job.answer_id);await db.rpc('complete_followup_generation',{p_answer_id:job.answer_id,p_error:null}); }
      catch(e){this.logger.error(`Follow-up generation ${job.answer_id} failed: ${String(e)}`);await db.rpc('complete_followup_generation',{p_answer_id:job.answer_id,p_error:String(e)});}
    }
    if((data?.length??0)>0||(jobs?.length??0)>0){const {data:finalized}=await db.rpc('finalize_round_if_ready'); if(finalized) this.live.everyone('round:ended',{finalized:true});}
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
      const {data:history}=await db.from('questions').select('id,parent_question_id,source,title,body,status,created_at,answers!answers_question_id_fkey(body,submitted_at,answer_scores(creativity,accuracy,conciseness,mistakes,final_xp))').eq('team_id',answer.team_id).order('created_at');
      const {data:teamXp}=await db.from('team_xp').select('total_xp').eq('team_id',answer.team_id).maybeSingle();
      const {data:scoreConfig}=await db.from('scoring_configs').select('creativity,accuracy,conciseness').order('created_at',{ascending:false}).limit(1).maybeSingle();
      const {data:prompts}=await db.from('ai_prompt_configs').select('*');
      const priorMistakes:string[]=[];
      for(const item of history??[]){const a=Array.isArray(item.answers)?item.answers[0]:item.answers;const score=Array.isArray(a?.answer_scores)?a.answer_scores[0]:a?.answer_scores;if(Array.isArray(score?.mistakes))priorMistakes.push(...score.mistakes.filter((x:unknown):x is string=>typeof x==='string'));}
      const weights=scoreConfig??{creativity:.3333,accuracy:.3333,conciseness:.3334};
      const all=prompts??[]; const teamPrompt=all.find(x=>x.scope==='TEAM'&&x.team_id===answer.team_id); const domainPrompt=all.find(x=>x.scope==='DOMAIN'&&x.domain_id===team?.domain_id); const globalPrompt=all.find(x=>x.scope==='GLOBAL');
      const system=[globalPrompt?.scoring_prompt,domainPrompt?.scoring_prompt,teamPrompt?.scoring_prompt,globalPrompt?.difficulty_instructions,domainPrompt?.difficulty_instructions,teamPrompt?.difficulty_instructions].filter(Boolean).join('\n');
      const result=await this.llm.json<Evaluated>(system||'Evaluate the answer against the supplied business and crisis context. Score creativity, accuracy, and conciseness from 0 to 10. Return JSON with those numeric fields, concise per-dimension reasoning, mistakes (string array), followUpRecommended (boolean), and difficultyRecommendation.',scoringRequestPayload({team,context,question,answer:answer.body,history,runningXP:teamXp?.total_xp??0,previousMistakes:priorMistakes,weights}));
      this.validateEvaluation(result);
      const xp=calculateXp(result,weights);
      const {error:saveError}=await db.rpc('finalize_answer_score',{p_answer_id:answerId,p_creativity:result.creativity,p_accuracy:result.accuracy,p_conciseness:result.conciseness,p_creativity_weight:weights.creativity,p_accuracy_weight:weights.accuracy,p_conciseness_weight:weights.conciseness,p_base_xp:xp,p_reasoning:result.reasoning,p_mistakes:result.mistakes,p_follow_up:result.followUpRecommended,p_difficulty:result.difficultyRecommendation});
      if(saveError) throw new Error(saveError.message);
      const {data:updatedXp}=await db.from('team_xp').select('total_xp').eq('team_id',answer.team_id).single();
      this.live.team(answer.team_id,'answer:evaluated',{questionId:answer.question_id,creativity:result.creativity,accuracy:result.accuracy,conciseness:result.conciseness});
      this.live.team(answer.team_id,'xp:updated',{totalXP:updatedXp?.total_xp});
    } catch(error) {
      throw error;
    }
  }
  private validateEvaluation(value:Evaluated) {
    if(!value||![value.creativity,value.accuracy,value.conciseness].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=10)) throw new Error('LLM returned invalid score values');
    if(!value.reasoning||!['creativity','accuracy','conciseness'].every(k=>typeof value.reasoning[k as keyof Evaluated['reasoning']]==='string')) throw new Error('LLM returned malformed reasoning');
    if(!Array.isArray(value.mistakes)||!value.mistakes.every(x=>typeof x==='string')||typeof value.followUpRecommended!=='boolean'||typeof value.difficultyRecommendation!=='string') throw new Error('LLM returned malformed evaluation metadata');
  }
}
