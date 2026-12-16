-- Live event workflow completion: retryable evaluation, scheduling, scoring and finalization.
alter table public.rounds add column if not exists finalization_complete boolean not null default false;
alter table public.rounds add column if not exists next_question_at timestamptz;
alter table public.answers add column if not exists evaluation_attempts smallint not null default 0;
alter table public.answers add column if not exists evaluation_claimed_at timestamptz;
alter table public.answers add column if not exists evaluation_error text;
alter table public.questions add column if not exists generated_from_answer_id uuid references public.answers(id);
alter table public.scoring_configs add column if not exists updated_at timestamptz not null default now();
create index if not exists answers_worker_idx on public.answers(evaluation_status,submitted_at);
create unique index if not exists question_generated_answer_unique on public.questions(generated_from_answer_id) where generated_from_answer_id is not null;
create table if not exists public.ai_generation_jobs(answer_id uuid primary key references public.answers(id) on delete cascade,team_id uuid not null references public.teams(id),question_id uuid not null references public.questions(id),status text not null default 'PENDING' check(status in ('PENDING','PROCESSING','COMPLETE','FAILED')),attempts smallint not null default 0,error text,claimed_at timestamptz,created_at timestamptz not null default now());
alter table public.ai_generation_jobs enable row level security;
create index if not exists ai_generation_worker_idx on public.ai_generation_jobs(status,created_at);
create unique index if not exists prompt_global_unique on public.ai_prompt_configs(scope) where scope='GLOBAL';
create unique index if not exists prompt_domain_unique on public.ai_prompt_configs(domain_id) where scope='DOMAIN';
create unique index if not exists prompt_team_unique on public.ai_prompt_configs(team_id) where scope='TEAM';

drop policy if exists xp_admin_or_final_self on public.team_xp;
do $$ begin
create policy xp_admin_or_final_self on public.team_xp for select using(
 (team_id=(select team_id from profiles where id=auth.uid()) and exists(select 1 from rounds where status='ENDED' and finalization_complete))
 or exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER')
);
exception when duplicate_object then null; end $$;

create or replace function public.organizer_round_action(p_action text,p_actor_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare r rounds;
begin
 if auth.uid() is null or not exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER') then raise exception 'forbidden'; end if;
 select * into r from rounds order by created_at desc limit 1 for update;
 if not found then raise exception 'round not found'; end if;
 if p_action='start' and r.status='DRAFT' then
  update rounds set status='LIVE',starts_at=now(),finalization_complete=false where id=r.id returning * into r;
 elsif p_action='pause' and r.status='LIVE' then
  update rounds set status='PAUSED' where id=r.id returning * into r;
 elsif p_action='resume' and r.status='PAUSED' then
  update rounds set status='LIVE' where id=r.id returning * into r;
 elsif p_action='end' and r.status in ('LIVE','PAUSED') then
  update rounds set status='ENDED',ends_at=now() where id=r.id returning * into r;
  update questions set status='EXPIRED' where round_id=r.id and status in ('ACTIVE','QUEUED','SCHEDULED');
  update scheduled_questions sq set cancelled_at=now() from questions q where sq.question_id=q.id and q.round_id=r.id and sq.released_at is null and sq.cancelled_at is null;
 else
  raise exception 'invalid round transition';
 end if;
 insert into audit_logs(actor_id,action,entity_type,entity_id) values(p_actor_id,'round.'||p_action,'round',r.id);
 return jsonb_build_object('roundId',r.id,'status',r.status,'startsAt',r.starts_at,'endsAt',r.ends_at);
end $$;

drop function if exists public.organizer_create_question(text,text,text,uuid);
create or replace function public.organizer_create_question(p_title text,p_body text,p_scope text,p_actor_id uuid,p_scheduled_for timestamptz default null) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare target record; rid uuid; qid uuid; n int:=0; new_status public.question_status; created_rows jsonb:='[]'::jsonb;
begin
 if auth.uid() is null or not exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER') then raise exception 'forbidden'; end if;
 if p_scheduled_for is not null and p_scheduled_for<=now() then raise exception 'scheduled time must be in the future'; end if;
 select id into rid from rounds where status in ('LIVE','PAUSED') order by created_at desc limit 1; if rid is null then raise exception 'round not started'; end if;
 for target in select t.id from teams t left join domains d on d.id=t.domain_id where t.archived_at is null and (p_scope='All teams' or p_scope=t.name or p_scope=coalesce(d.name,'')||' domain') loop
  new_status:=case when p_scheduled_for is not null then 'SCHEDULED'::question_status when exists(select 1 from questions where team_id=target.id and status='ACTIVE') then 'QUEUED'::question_status else 'ACTIVE'::question_status end;
  insert into questions(round_id,team_id,source,title,body,status,scheduled_for,created_by) values(rid,target.id,'ORGANIZER',p_title,p_body,new_status,p_scheduled_for,p_actor_id) returning id into qid;
  if p_scheduled_for is not null then insert into scheduled_questions(question_id,run_at) values(qid,p_scheduled_for); end if;
  insert into notifications(team_id,kind,payload) values(target.id,'question.queued',jsonb_build_object('questionId',qid,'title',p_title));
  created_rows:=created_rows||jsonb_build_array(jsonb_build_object('teamId',target.id,'questionId',qid,'status',new_status));
  n:=n+1;
 end loop;
 if n=0 then raise exception 'recipient scope matched no teams'; end if;
 insert into audit_logs(actor_id,action,entity_type,details) values(p_actor_id,'question.created','question',jsonb_build_object('scope',p_scope,'count',n,'scheduledFor',p_scheduled_for));
 return jsonb_build_object('created',n,'scope',p_scope,'scheduledFor',p_scheduled_for,'recipients',created_rows);
end $$;

create or replace function public.claim_answer_evaluation(p_answer_id uuid) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare changed int;
begin
 if auth.role()<>'service_role' then raise exception 'service role required'; end if;
 update answers set evaluation_status='PROCESSING',evaluation_claimed_at=now(),evaluation_attempts=evaluation_attempts+1,evaluation_error=null
 where id=p_answer_id and evaluation_attempts<3 and (evaluation_status='PENDING' or (evaluation_status='PROCESSING' and evaluation_claimed_at<now()-interval '3 minutes'));
 get diagnostics changed=row_count; return changed=1;
end $$;

create or replace function public.finalize_answer_score(p_answer_id uuid,p_creativity numeric,p_accuracy numeric,p_conciseness numeric,p_creativity_weight numeric,p_accuracy_weight numeric,p_conciseness_weight numeric,p_base_xp numeric,p_reasoning jsonb,p_mistakes jsonb,p_follow_up boolean,p_difficulty text) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare a answers; saved answer_scores; inserted_id uuid; final numeric;
begin
 if auth.role()<>'service_role' then raise exception 'service role required'; end if;
 if p_creativity not between 0 and 10 or p_accuracy not between 0 and 10 or p_conciseness not between 0 and 10 then raise exception 'scores must be between 0 and 10'; end if;
 if abs(p_creativity_weight+p_accuracy_weight+p_conciseness_weight-1)>.001 then raise exception 'weights must be normalized'; end if;
 select * into a from answers where id=p_answer_id for update; if not found then raise exception 'answer not found'; end if;
 select * into saved from answer_scores where answer_id=p_answer_id;
 if found then return jsonb_build_object('alreadyScored',true,'xp',saved.final_xp); end if;
 final:=round(p_base_xp,2);
 insert into answer_scores(answer_id,creativity,accuracy,conciseness,creativity_weight,accuracy_weight,conciseness_weight,base_xp,adjustment,final_xp,reasoning,mistakes,follow_up_recommended,difficulty_recommendation)
 values(p_answer_id,p_creativity,p_accuracy,p_conciseness,p_creativity_weight,p_accuracy_weight,p_conciseness_weight,p_base_xp,0,final,p_reasoning,p_mistakes,p_follow_up,p_difficulty) returning id into inserted_id;
 update answers set evaluation_status='COMPLETE',evaluation_claimed_at=null,evaluation_error=null where id=p_answer_id;
 insert into team_xp(team_id,total_xp,last_updated) values(a.team_id,final,now()) on conflict(team_id) do update set total_xp=team_xp.total_xp+excluded.total_xp,last_updated=now();
 if p_follow_up then insert into ai_generation_jobs(answer_id,team_id,question_id) values(a.id,a.team_id,a.question_id) on conflict(answer_id) do nothing; end if;
 return jsonb_build_object('alreadyScored',false,'scoreId',inserted_id,'xp',final,'teamId',a.team_id);
end $$;

create or replace function public.create_ai_follow_up(p_team_id uuid,p_parent_question_id uuid,p_answer_id uuid,p_title text,p_body text) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare parent questions; root_id uuid; rid uuid; ai_count int; qid uuid; next_status question_status;
begin
 if auth.role()<>'service_role' then raise exception 'service role required'; end if;
 if not exists(select 1 from answer_scores where answer_id=p_answer_id and follow_up_recommended=true) then raise exception 'evaluated answer did not recommend a follow-up'; end if;
 select * into parent from questions where id=p_parent_question_id and team_id=p_team_id; if not found then raise exception 'parent question not found'; end if;
 with recursive lineage(id,parent_question_id) as (select id,parent_question_id from questions where id=p_parent_question_id union all select q.id,q.parent_question_id from questions q join lineage l on q.id=l.parent_question_id where q.team_id=p_team_id) select id into root_id from lineage where parent_question_id is null limit 1;
 if exists(select 1 from rounds where id=parent.round_id and status not in ('LIVE','PAUSED')) then return jsonb_build_object('created',false,'reason','round is closed'); end if;
 perform pg_advisory_xact_lock(hashtextextended(p_team_id::text||root_id::text,0));
 if exists(select 1 from questions where generated_from_answer_id=p_answer_id) then return jsonb_build_object('created',true,'duplicate',true,'questionId',(select id from questions where generated_from_answer_id=p_answer_id)); end if;
 with recursive tree(id) as (select root_id union all select q.id from questions q join tree t on q.parent_question_id=t.id where q.team_id=p_team_id) select count(*) into ai_count from questions where id in(select id from tree) and source='AI';
 if ai_count>=3 then return jsonb_build_object('created',false,'reason','follow-up limit reached'); end if;
 select round_id into rid from questions where id=p_parent_question_id;
 if exists(select 1 from questions where team_id=p_team_id and status='ACTIVE') or exists(select 1 from questions where team_id=p_team_id and source='ORGANIZER' and status in ('QUEUED','SCHEDULED') and (scheduled_for is null or scheduled_for<=now())) then next_status:='QUEUED'; else next_status:='ACTIVE'; end if;
 insert into questions(round_id,team_id,parent_question_id,generated_from_answer_id,source,title,body,status,follow_up_count) values(rid,p_team_id,p_parent_question_id,p_answer_id,'AI',p_title,p_body,next_status,ai_count+1) returning id into qid;
 insert into notifications(team_id,kind,payload) values(p_team_id,'question.ai_follow_up',jsonb_build_object('questionId',qid,'title',p_title));
 return jsonb_build_object('created',true,'questionId',qid,'status',next_status);
end $$;

create or replace function public.release_due_questions() returns table(team_id uuid,question_id uuid,title text) language plpgsql security definer set search_path=public,pg_temp as $$
declare q record;
begin
 if auth.role()<>'service_role' then raise exception 'service role required'; end if;
 for q in select x.id,x.team_id,x.title,x.source from questions x join rounds r on r.id=x.round_id where r.status='LIVE' and not r.scheduler_paused and x.status in ('QUEUED','SCHEDULED') and (x.scheduled_for is null or x.scheduled_for<=now()) order by x.team_id,(x.source='ORGANIZER') desc,x.created_at for update of x skip locked loop
  if exists(select 1 from questions active where active.team_id=q.team_id and active.status='ACTIVE') then continue; end if;
  update questions set status='ACTIVE',activated_at=now() where id=q.id and status in ('QUEUED','SCHEDULED');
  if not found then continue; end if;
  update scheduled_questions set released_at=now() where scheduled_questions.question_id=q.id and released_at is null and cancelled_at is null;
  team_id:=q.team_id; question_id:=q.id; title:=q.title; return next;
 end loop;
 return;
end $$;

create or replace function public.organizer_set_scheduler(p_interval int,p_paused boolean,p_actor_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare r rounds;
begin
 if auth.uid() is null or not exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER') then raise exception 'forbidden'; end if;
 if p_interval not between 2 and 20 then raise exception 'interval must be between 2 and 20 minutes'; end if;
 update rounds set question_interval_minutes=p_interval,scheduler_paused=p_paused where id=(select id from rounds where status in ('LIVE','PAUSED') order by created_at desc limit 1) returning * into r;
 if not found then raise exception 'no active round'; end if;
 insert into audit_logs(actor_id,action,entity_type,entity_id,details) values(p_actor_id,'scheduler.updated','round',r.id,jsonb_build_object('intervalMinutes',p_interval,'paused',p_paused));
 return jsonb_build_object('intervalMinutes',r.question_interval_minutes,'paused',r.scheduler_paused,'nextQuestionAt',r.next_question_at);
end $$;

create or replace function public.finalize_round_if_ready() returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare rid uuid; pending int;
begin
 if auth.role()<>'service_role' then raise exception 'service role required'; end if;
 select id into rid from rounds where status='ENDED' and not finalization_complete order by ends_at desc limit 1 for update;
 if rid is null then return false; end if;
 select count(*) into pending from answers a join questions q on q.id=a.question_id where q.round_id=rid and a.evaluation_status<>'COMPLETE';
 if pending>0 then return false; end if;
 update rounds set finalization_complete=true where id=rid;
 insert into team_xp(team_id,total_xp) select id,0 from teams on conflict(team_id) do nothing;
 insert into audit_logs(action,entity_type,entity_id,details) values('round.finalized','round',rid,jsonb_build_object('pendingEvaluations',0));
 return true;
end $$;

create or replace function public.admin_retry_evaluation(p_answer_id uuid,p_actor_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null or not exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER') then raise exception 'forbidden'; end if;
 update answers set evaluation_status='PENDING',evaluation_attempts=0,evaluation_error=null,evaluation_claimed_at=null where id=p_answer_id and evaluation_status='FAILED';
 if not found then raise exception 'answer is not in failed state'; end if;
 insert into audit_logs(actor_id,action,entity_type,entity_id) values(p_actor_id,'answer.evaluation_retry','answer',p_answer_id);
 return jsonb_build_object('queued',true,'answerId',p_answer_id);
end $$;

create or replace function public.claim_followup_generation(p_answer_id uuid) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare changed int;
begin
 if auth.role()<>'service_role' then raise exception 'service role required'; end if;
 update ai_generation_jobs set status='PROCESSING',attempts=attempts+1,claimed_at=now(),error=null where answer_id=p_answer_id and attempts<3 and (status='PENDING' or (status='PROCESSING' and claimed_at<now()-interval '3 minutes'));
 get diagnostics changed=row_count;return changed=1;
end $$;
create or replace function public.complete_followup_generation(p_answer_id uuid,p_error text default null) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare job ai_generation_jobs;
begin
 if auth.role()<>'service_role' then raise exception 'service role required'; end if;
 select * into job from ai_generation_jobs where answer_id=p_answer_id for update;
 if not found then return; end if;
 update ai_generation_jobs set status=case when p_error is null then 'COMPLETE' when attempts<3 then 'PENDING' else 'FAILED' end,error=left(p_error,1000),claimed_at=null where answer_id=p_answer_id;
end $$;

create or replace function public.organizer_create_team(p_name text,p_domain_id uuid,p_user_id uuid,p_email text,p_context jsonb default '{}'::jsonb) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid; bid uuid;
begin
 if auth.uid() is null or not exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER') then raise exception 'forbidden'; end if;
 if not exists(select 1 from domains where id=p_domain_id and archived_at is null) then raise exception 'active domain required'; end if;
 if not exists(select 1 from auth.users where id=p_user_id) then raise exception 'auth account missing'; end if;
 insert into teams(name,domain_id) values(trim(p_name),p_domain_id) returning id into tid;
 insert into profiles(id,role,team_id,display_name) values(p_user_id,'TEAM',tid,trim(p_name));
 insert into team_members(team_id,user_id) values(tid,p_user_id);
 insert into team_xp(team_id,total_xp) values(tid,0);
 insert into business_contexts(team_id,company_name,industry,background,business_model,financial_position,operational_position,market_conditions,competitors,challenges,updates,case_studies,additional_info)
 values(tid,p_context->>'company_name',p_context->>'industry',p_context->>'background',p_context->>'business_model',coalesce(p_context->'financial_position','{}'),coalesce(p_context->'operational_position','{}'),coalesce(p_context->'market_conditions','{}'),coalesce(p_context->'competitors','[]'),coalesce(p_context->'challenges','[]'),coalesce(p_context->'updates','[]'),coalesce(p_context->'case_studies','[]'),coalesce(p_context->'additional_info','{}')) returning id into bid;
 insert into audit_logs(actor_id,action,entity_type,entity_id,details) values(auth.uid(),'team.created','team',tid,jsonb_build_object('email',p_email,'domainId',p_domain_id));
 return jsonb_build_object('teamId',tid,'contextId',bid,'userId',p_user_id);
end $$;

create or replace function public.organizer_save_prompts(p_scope text,p_domain_id uuid,p_team_id uuid,p_generation text,p_scoring text,p_difficulty text,p_actor_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare pid uuid;
begin
 if auth.uid() is null or not exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER') then raise exception 'forbidden'; end if;
 if p_scope not in ('GLOBAL','DOMAIN','TEAM') or (p_scope='DOMAIN' and p_domain_id is null) or (p_scope='TEAM' and p_team_id is null) then raise exception 'invalid prompt scope'; end if;
 if p_scope='GLOBAL' then select id into pid from ai_prompt_configs where scope='GLOBAL'; elsif p_scope='DOMAIN' then select id into pid from ai_prompt_configs where scope='DOMAIN' and domain_id=p_domain_id; else select id into pid from ai_prompt_configs where scope='TEAM' and team_id=p_team_id; end if;
 if pid is null then insert into ai_prompt_configs(scope,domain_id,team_id,generation_prompt,scoring_prompt,difficulty_instructions,updated_by) values(p_scope,case when p_scope='DOMAIN' then p_domain_id end,case when p_scope='TEAM' then p_team_id end,p_generation,p_scoring,p_difficulty,p_actor_id) returning id into pid;
 else update ai_prompt_configs set generation_prompt=p_generation,scoring_prompt=p_scoring,difficulty_instructions=p_difficulty,updated_by=p_actor_id,updated_at=now() where id=pid; end if;
 insert into audit_logs(actor_id,action,entity_type,entity_id) values(p_actor_id,'prompts.updated','ai_prompt_config',pid);
 return jsonb_build_object('id',pid,'scope',p_scope);
end $$;

create or replace function public.organizer_schedule_next(p_actor_id uuid,p_interval int) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare q questions; scheduled_at timestamptz;
begin
 if auth.uid() is null or not exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER') then raise exception 'forbidden'; end if;
 if p_interval not between 2 and 20 then raise exception 'interval must be between 2 and 20'; end if;
 select x.* into q from questions x join rounds r on r.id=x.round_id where r.status='LIVE' and x.source='ORGANIZER' and x.status='QUEUED' and x.scheduled_for is null order by x.created_at limit 1 for update of x skip locked;
 if not found then raise exception 'no unscheduled organizer question in queue'; end if;
 scheduled_at:=now()+make_interval(mins=>p_interval);
 update questions set status='SCHEDULED',scheduled_for=scheduled_at where id=q.id;
 insert into scheduled_questions(question_id,run_at) values(q.id,scheduled_at) on conflict(question_id) do update set run_at=excluded.run_at,released_at=null,cancelled_at=null;
 update rounds set next_question_at=scheduled_at,question_interval_minutes=p_interval where id=q.round_id;
 insert into audit_logs(actor_id,action,entity_type,entity_id,details) values(p_actor_id,'question.scheduled','question',q.id,jsonb_build_object('runAt',scheduled_at));
 return jsonb_build_object('questionId',q.id,'runAt',scheduled_at);
end $$;

create or replace function public.organizer_cancel_question(p_question_id uuid,p_actor_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null or not exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER') then raise exception 'forbidden'; end if;
 update questions set status='CANCELLED' where id=p_question_id and status in ('SCHEDULED','QUEUED');
 if not found then raise exception 'question cannot be cancelled in its current state'; end if;
 update scheduled_questions set cancelled_at=now() where question_id=p_question_id and released_at is null;
 insert into audit_logs(actor_id,action,entity_type,entity_id) values(p_actor_id,'question.cancelled','question',p_question_id);
 return jsonb_build_object('cancelled',true,'questionId',p_question_id);
end $$;

create or replace function public.organizer_update_team(p_team_id uuid,p_name text,p_domain_id uuid,p_archive boolean,p_actor_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null or not exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER') then raise exception 'forbidden'; end if;
 update teams set name=trim(p_name),domain_id=p_domain_id,archived_at=case when p_archive then now() else null end where id=p_team_id;
 if not found then raise exception 'team not found'; end if;
 update profiles set display_name=trim(p_name) where team_id=p_team_id;
 insert into audit_logs(actor_id,action,entity_type,entity_id) values(p_actor_id,case when p_archive then 'team.archived' else 'team.updated' end,'team',p_team_id);
 return jsonb_build_object('teamId',p_team_id,'name',trim(p_name),'archived',p_archive);
end $$;

create or replace function public.organizer_update_domain(p_domain_id uuid,p_name text,p_archive boolean,p_actor_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null or not exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER') then raise exception 'forbidden'; end if;
 if p_archive and exists(select 1 from teams where domain_id=p_domain_id and archived_at is null) then raise exception 'reassign or archive teams before archiving this domain'; end if;
 update domains set name=trim(p_name),archived_at=case when p_archive then now() else null end where id=p_domain_id;
 if not found then raise exception 'domain not found'; end if;
 insert into audit_logs(actor_id,action,entity_type,entity_id) values(p_actor_id,case when p_archive then 'domain.archived' else 'domain.updated' end,'domain',p_domain_id);
 return jsonb_build_object('domainId',p_domain_id,'name',trim(p_name),'archived',p_archive);
end $$;

create or replace view public.round3_budget_export as
 select t.id as team_id,t.name as team_name,d.name as domain,coalesce(x.total_xp,0) as total_xp,r.id as round_id,r.ends_at as finalized_at
 from teams t left join domains d on d.id=t.domain_id left join team_xp x on x.team_id=t.id
 cross join lateral (select id,ends_at from rounds where status='ENDED' and finalization_complete order by ends_at desc limit 1) r;
alter view public.round3_budget_export set (security_invoker=true);
grant select on public.round3_budget_export to authenticated;

grant execute on function public.claim_answer_evaluation(uuid) to service_role;
grant execute on function public.claim_followup_generation(uuid) to service_role;
grant execute on function public.complete_followup_generation(uuid,text) to service_role;
grant execute on function public.finalize_answer_score(uuid,numeric,numeric,numeric,numeric,numeric,numeric,numeric,jsonb,jsonb,boolean,text) to service_role;
grant execute on function public.create_ai_follow_up(uuid,uuid,uuid,text,text) to service_role;
grant execute on function public.release_due_questions() to service_role;
grant execute on function public.finalize_round_if_ready() to service_role;
grant execute on function public.organizer_set_scheduler(int,boolean,uuid) to authenticated;
grant execute on function public.admin_retry_evaluation(uuid,uuid) to authenticated;
grant execute on function public.organizer_create_team(text,uuid,uuid,text,jsonb) to authenticated;
grant execute on function public.organizer_save_prompts(text,uuid,uuid,text,text,text,uuid) to authenticated;
grant execute on function public.organizer_schedule_next(uuid,int) to authenticated;
grant execute on function public.organizer_cancel_question(uuid,uuid) to authenticated;
grant execute on function public.organizer_update_team(uuid,text,uuid,boolean,uuid) to authenticated;
grant execute on function public.organizer_update_domain(uuid,text,boolean,uuid) to authenticated;
