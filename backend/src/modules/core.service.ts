import { Injectable, UnauthorizedException, ForbiddenException, ServiceUnavailableException, BadRequestException } from '@nestjs/common';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { LiveGateway } from './live.gateway';

export interface SessionRequest { headers: { authorization?: string }; params?: Record<string,string>; }
type AnswerDto = { questionId: string; body: string; idempotencyKey: string };
type QuestionDto = { title: string; body: string; scope: string; scheduledFor?: string };
type TeamDto = { name:string; domainId:string; email:string; password:string; context?:Record<string,unknown> };

@Injectable()
export class CoreService {
  private readonly admin?: SupabaseClient;
  private readonly public?: SupabaseClient;
  constructor(private readonly live:LiveGateway) {
    const url = process.env.SUPABASE_URL; const anon = process.env.SUPABASE_ANON_KEY; const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (url && anon) this.public = createClient(url, anon, { auth: { persistSession: false } });
    if (url && key) this.admin = createClient(url, key, { auth: { persistSession: false } });
  }
  bearer(req: SessionRequest) { const token = req.headers.authorization?.replace(/^Bearer\s+/i, ''); if (!token) throw new UnauthorizedException(); return token; }
  private clients() { if (!this.admin || !this.public) throw new ServiceUnavailableException('Supabase is not configured'); return { admin: this.admin, public: this.public }; }
  // RPC calls carry the verified user's JWT so SECURITY DEFINER routines can enforce auth.uid().
  private userClient(token: string) { const { public: client } = this.clients(); return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } }); }
  private async identity(token: string) {
    const { public: client } = this.clients(); const { data, error } = await client.auth.getUser(token);
    if (error || !data.user) throw new UnauthorizedException('Invalid or expired session');
    const { data: profile, error: e } = await this.admin!.from('profiles').select('id,role,team_id').eq('id', data.user.id).single();
    if (e || !profile) throw new ForbiddenException('Profile is not provisioned'); return { user: data.user, profile };
  }
  async login(loginId: string, password: string) {
    const { public: client } = this.clients(); const { data, error } = await client.auth.signInWithPassword({ email: loginId, password });
    if (error || !data.session) throw new UnauthorizedException('Invalid login credentials');
    const { data: profile, error: e } = await this.admin!.from('profiles').select('role,team_id,display_name').eq('id', data.user.id).single();
    if (e || !profile) throw new ForbiddenException('Account is not provisioned by an organizer');
    return { accessToken: data.session.access_token, refreshToken: data.session.refresh_token, profile };
  }
  async refresh(refreshToken:string) {
    const {public:client}=this.clients(); const {data,error}=await client.auth.refreshSession({refresh_token:refreshToken});
    if(error||!data.session) throw new UnauthorizedException('Session expired');
    return {accessToken:data.session.access_token,refreshToken:data.session.refresh_token};
  }
  async teamState(token: string) {
    const { profile } = await this.identity(token); if (profile.role !== 'TEAM' || !profile.team_id) throw new ForbiddenException();
    const { data, error } = await this.userClient(token).rpc('team_current_state', { p_team_id: profile.team_id });
    if (error) throw new ServiceUnavailableException('Could not load team state'); return data;
  }
  async submitAnswer(token: string, dto: AnswerDto) {
    const { profile } = await this.identity(token); if (profile.role !== 'TEAM' || !profile.team_id) throw new ForbiddenException();
    const { data, error } = await this.userClient(token).rpc('submit_team_answer', { p_team_id: profile.team_id, p_question_id: dto.questionId, p_body: dto.body.trim(), p_idempotency_key: dto.idempotencyKey });
    if (error) throw new BadRequestException(error.message);
    this.live.team(profile.team_id,'answer:submitted',{questionId:dto.questionId,submittedAt:new Date().toISOString()});
    const {data:active}=await this.admin!.from('questions').select('id,title,body,source,status').eq('team_id',profile.team_id).eq('status','ACTIVE').maybeSingle();if(active)this.live.team(profile.team_id,'question:new',active);
    return data;
  }
  async adminOverview(token: string) {
    const { profile } = await this.identity(token); if (profile.role !== 'ORGANIZER') throw new ForbiddenException();
    const { data, error } = await this.userClient(token).rpc('admin_round_overview'); if (error) throw new ServiceUnavailableException(error.message); return data;
  }
  async getSettings(token:string) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const [scoring,prompts]=await Promise.all([this.admin!.from('scoring_configs').select('creativity,accuracy,conciseness,created_at').order('created_at',{ascending:false}).limit(1).maybeSingle(),this.admin!.from('ai_prompt_configs').select('scope,domain_id,team_id,generation_prompt,scoring_prompt,difficulty_instructions,updated_at')]);if(scoring.error||prompts.error)throw new ServiceUnavailableException(scoring.error?.message||prompts.error?.message);return {scoring:scoring.data,prompts:prompts.data}; }
  async createQuestion(token: string, dto: QuestionDto) {
    const { profile } = await this.identity(token); if (profile.role !== 'ORGANIZER') throw new ForbiddenException();
    const { data, error } = await this.userClient(token).rpc('organizer_create_question', { p_title: dto.title, p_body: dto.body, p_scope: dto.scope, p_actor_id: profile.id, p_scheduled_for:dto.scheduledFor??null });
    if (error) throw new BadRequestException(error.message);
    this.live.organizers('question:updated',data);
    for(const recipient of data?.recipients??[])if(recipient.status==='ACTIVE')this.live.team(recipient.teamId,'question:new',recipient);
    return data;
  }
  async roundAction(token: string, action: string) {
    const { profile } = await this.identity(token); if (profile.role !== 'ORGANIZER') throw new ForbiddenException();
    const { data, error } = await this.userClient(token).rpc('organizer_round_action', { p_action: action, p_actor_id: profile.id });
    if (error) throw new BadRequestException(error.message);
    if (action === 'end') {
      const { error: finalizeError } = await this.admin!.rpc('finalize_round_if_ready');
      if (finalizeError) throw new ServiceUnavailableException('Round ended, but finalization could not be checked');
    }
    this.live.everyone(`round:${action==='end'?'ended':action==='start'?'started':action==='pause'?'paused':'resumed'}`,data);
    return data;
  }
  async listTeams(token:string) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const {data,error}=await this.admin!.from('teams').select('id,name,domain_id,domains(id,name),team_xp(total_xp),questions(id,status,activated_at,answers!answers_question_id_fkey(submitted_at))').is('archived_at',null).order('name');if(error)throw new ServiceUnavailableException(error.message);return data; }
  async listDomains(token:string) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const {data,error}=await this.admin!.from('domains').select('id,name,prompt,archived_at,teams(id,name)').is('archived_at',null).order('name');if(error)throw new ServiceUnavailableException(error.message);return data; }
  async createDomain(token:string,name:string) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const {data,error}=await this.admin!.from('domains').insert({name:name.trim()}).select().single();if(error)throw new BadRequestException(error.message);await this.audit(profile.id,'domain.created','domain',data.id);this.live.organizers('admin:updated',data);return data; }
  async saveScoring(token:string,weights:{creativity:number;accuracy:number;conciseness:number}) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const sum=weights.creativity+weights.accuracy+weights.conciseness;if(Object.values(weights).some(x=>!Number.isFinite(x)||x<0)||sum<=0)throw new BadRequestException('Weights must be finite, non-negative and have a positive total');const normalized={creativity:weights.creativity/sum,accuracy:weights.accuracy/sum,conciseness:weights.conciseness/sum,created_by:profile.id};const {data,error}=await this.admin!.from('scoring_configs').insert(normalized).select().single();if(error)throw new BadRequestException(error.message);await this.audit(profile.id,'scoring.updated','scoring_config',data.id);return data; }
  async savePrompts(token:string,body:{scope:'GLOBAL'|'DOMAIN'|'TEAM';domainId?:string;teamId?:string;generationPrompt?:string;scoringPrompt?:string;difficultyInstructions?:string}) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const {data,error}=await this.userClient(token).rpc('organizer_save_prompts',{p_scope:body.scope,p_domain_id:body.domainId??null,p_team_id:body.teamId??null,p_generation:body.generationPrompt??null,p_scoring:body.scoringPrompt??null,p_difficulty:body.difficultyInstructions??null,p_actor_id:profile.id});if(error)throw new BadRequestException(error.message);return data; }
  async setScheduler(token:string,interval:number,paused:boolean) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const {data,error}=await this.userClient(token).rpc('organizer_set_scheduler',{p_interval:interval,p_paused:paused,p_actor_id:profile.id});if(error)throw new BadRequestException(error.message);return data; }
  async createTeam(token:string,dto:TeamDto) {
    const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();
    if(dto.password.length<10)throw new BadRequestException('Team password must be at least 10 characters');
    const {data:user,error:userError}=await this.admin!.auth.admin.createUser({email:dto.email,password:dto.password,email_confirm:true});if(userError||!user.user)throw new BadRequestException(userError?.message??'Could not provision account');
    const {data,error}=await this.userClient(token).rpc('organizer_create_team',{p_name:dto.name,p_domain_id:dto.domainId,p_user_id:user.user.id,p_email:dto.email,p_context:dto.context??{}});
    if(error){await this.admin!.auth.admin.deleteUser(user.user.id);throw new BadRequestException(error.message);}
    this.live.organizers('admin:updated',{type:'team',teamId:data.teamId});return {...data,loginId:dto.email};
  }
  async updateTeam(token:string,teamId:string,body:{name:string;domainId:string;archived:boolean}) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const {data,error}=await this.userClient(token).rpc('organizer_update_team',{p_team_id:teamId,p_name:body.name,p_domain_id:body.domainId,p_archive:body.archived,p_actor_id:profile.id});if(error)throw new BadRequestException(error.message);this.live.organizers('admin:updated',data);return data; }
  async updateDomain(token:string,domainId:string,name:string,archived:boolean) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const {data,error}=await this.userClient(token).rpc('organizer_update_domain',{p_domain_id:domainId,p_name:name,p_archive:archived,p_actor_id:profile.id});if(error)throw new BadRequestException(error.message);this.live.organizers('admin:updated',data);return data; }
  async scheduleNext(token:string,interval:number) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const {data,error}=await this.userClient(token).rpc('organizer_schedule_next',{p_actor_id:profile.id,p_interval:interval});if(error)throw new BadRequestException(error.message);this.live.organizers('question:updated',data);return data; }
  async cancelQuestion(token:string,questionId:string) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const {data,error}=await this.userClient(token).rpc('organizer_cancel_question',{p_question_id:questionId,p_actor_id:profile.id});if(error)throw new BadRequestException(error.message);this.live.everyone('question:cancelled',data);return data; }
  async resetTeamPassword(token:string,userId:string,password:string) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();if(password.length<10)throw new BadRequestException('Password must be at least 10 characters');const {error}=await this.admin!.auth.admin.updateUserById(userId,{password});if(error)throw new BadRequestException(error.message);await this.audit(profile.id,'team.password_reset','profile',userId);return {reset:true}; }
  async getTeamDetail(token:string,teamId:string) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const {data,error}=await this.admin!.from('teams').select('*,domains(*),business_contexts(*),team_members(user_id,profiles(id,display_name,role)),team_xp(*),questions(*,answers!answers_question_id_fkey(*,answer_scores(*)))').eq('id',teamId).single();if(error)throw new BadRequestException(error.message);return data; }
  async saveContext(token:string,teamId:string,context:Record<string,unknown>) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const {data,error}=await this.admin!.from('business_contexts').upsert({...context,team_id:teamId,updated_at:new Date().toISOString()},{onConflict:'team_id'}).select().single();if(error)throw new BadRequestException(error.message);await this.audit(profile.id,'business_context.updated','business_context',data.id);return data; }
  async retryEvaluation(token:string,answerId:string) { const {profile}=await this.identity(token);if(profile.role!=='ORGANIZER')throw new ForbiddenException();const {data,error}=await this.userClient(token).rpc('admin_retry_evaluation',{p_answer_id:answerId,p_actor_id:profile.id});if(error)throw new BadRequestException(error.message);return data; }
  private async audit(actorId:string,action:string,entityType:string,entityId:string) { await this.admin!.from('audit_logs').insert({actor_id:actorId,action,entity_type:entityType,entity_id:entityId}); }
}
