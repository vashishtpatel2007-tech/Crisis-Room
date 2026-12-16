-- Crisis Rooms Round 2: authoritative event state and access policies.
create extension if not exists pgcrypto;
do $$ begin create type public.app_role as enum ('ORGANIZER','TEAM'); exception when duplicate_object then null; end $$;
do $$ begin create type public.question_source as enum ('ORGANIZER','AI'); exception when duplicate_object then null; end $$;
do $$ begin create type public.question_status as enum ('SCHEDULED','QUEUED','ACTIVE','ANSWERED','EXPIRED','CANCELLED'); exception when duplicate_object then null; end $$;
do $$ begin create type public.round_status as enum ('DRAFT','LIVE','PAUSED','ENDED'); exception when duplicate_object then null; end $$;

create table if not exists public.profiles(id uuid primary key references auth.users(id) on delete cascade, role public.app_role not null, team_id uuid, display_name text not null, created_at timestamptz not null default now());
create table if not exists public.domains(id uuid primary key default gen_random_uuid(), name text not null unique, prompt text, archived_at timestamptz, created_at timestamptz not null default now());
create table if not exists public.teams(id uuid primary key default gen_random_uuid(), name text not null unique, domain_id uuid references public.domains(id), archived_at timestamptz, created_at timestamptz not null default now());
do $$ begin alter table public.profiles add constraint profiles_team_fk foreign key(team_id) references public.teams(id); exception when duplicate_object then null; end $$;
create table if not exists public.team_members(team_id uuid not null references public.teams(id) on delete cascade, user_id uuid not null unique references public.profiles(id) on delete cascade, created_at timestamptz not null default now(), primary key(team_id,user_id));
create table if not exists public.business_contexts(id uuid primary key default gen_random_uuid(), team_id uuid not null unique references public.teams(id) on delete cascade, company_name text, industry text, background text, business_model text, financial_position jsonb not null default '{}'::jsonb, operational_position jsonb not null default '{}'::jsonb, market_conditions jsonb not null default '[]'::jsonb, competitors jsonb not null default '[]'::jsonb, challenges jsonb not null default '[]'::jsonb, updates jsonb not null default '[]'::jsonb, case_studies jsonb not null default '[]'::jsonb, additional_info jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
create table if not exists public.rounds(id uuid primary key default gen_random_uuid(), name text not null default 'Round 02', status public.round_status not null default 'DRAFT', starts_at timestamptz, ends_at timestamptz, question_interval_minutes int not null default 5 check(question_interval_minutes between 2 and 20), scheduler_paused boolean not null default false, created_at timestamptz not null default now());
create table if not exists public.crises(id uuid primary key default gen_random_uuid(), round_id uuid not null references public.rounds(id), team_id uuid not null references public.teams(id), title text not null, body text not null, created_at timestamptz not null default now(), unique(id,team_id));
create table if not exists public.questions(id uuid primary key default gen_random_uuid(), round_id uuid not null references public.rounds(id), team_id uuid not null references public.teams(id), parent_question_id uuid, source public.question_source not null, title text not null, body text not null, status public.question_status not null default 'QUEUED', scheduled_for timestamptz, activated_at timestamptz, answered_at timestamptz, follow_up_count smallint not null default 0 check(follow_up_count between 0 and 3), created_by uuid references public.profiles(id), created_at timestamptz not null default now(), unique(id,team_id), foreign key(parent_question_id,team_id) references public.questions(id,team_id));
do $$ begin create unique index one_active_question_per_team on public.questions(team_id) where status='ACTIVE'; exception when duplicate_table then null; end $$;
create index if not exists questions_queue_idx on public.questions(team_id,status,source,scheduled_for,created_at);
create table if not exists public.answers(id uuid primary key default gen_random_uuid(), question_id uuid not null unique references public.questions(id), team_id uuid not null references public.teams(id), body text not null check(length(trim(body)) between 1 and 4000), idempotency_key uuid not null unique, submitted_at timestamptz not null default now(), evaluation_status text not null default 'PENDING' check(evaluation_status in ('PENDING','PROCESSING','COMPLETE','FAILED')), foreign key(question_id,team_id) references public.questions(id,team_id));
create table if not exists public.scoring_configs(id uuid primary key default gen_random_uuid(), creativity numeric not null default .3333 check(creativity>=0), accuracy numeric not null default .3333 check(accuracy>=0), conciseness numeric not null default .3334 check(conciseness>=0), created_by uuid references public.profiles(id), created_at timestamptz not null default now(), check(abs(creativity+accuracy+conciseness-1)<.0001));
create table if not exists public.answer_scores(id uuid primary key default gen_random_uuid(), answer_id uuid not null unique references public.answers(id), creativity numeric not null check(creativity between 0 and 10), accuracy numeric not null check(accuracy between 0 and 10), conciseness numeric not null check(conciseness between 0 and 10), creativity_weight numeric not null, accuracy_weight numeric not null, conciseness_weight numeric not null, base_xp numeric not null, adjustment numeric not null default 0, final_xp numeric not null, reasoning jsonb not null default '{}'::jsonb, mistakes jsonb not null default '[]'::jsonb, follow_up_recommended boolean not null default false, difficulty_recommendation text, created_at timestamptz not null default now());
create table if not exists public.team_xp(team_id uuid primary key references public.teams(id) on delete cascade, total_xp numeric not null default 0, last_updated timestamptz not null default now());
create table if not exists public.ai_prompt_configs(id uuid primary key default gen_random_uuid(), scope text not null check(scope in ('GLOBAL','DOMAIN','TEAM')), domain_id uuid references public.domains(id), team_id uuid references public.teams(id), generation_prompt text, scoring_prompt text, difficulty_instructions text, updated_by uuid references public.profiles(id), updated_at timestamptz not null default now(), check((scope='GLOBAL' and domain_id is null and team_id is null) or (scope='DOMAIN' and domain_id is not null and team_id is null) or (scope='TEAM' and team_id is not null and domain_id is null)));
create table if not exists public.scheduled_questions(id uuid primary key default gen_random_uuid(), question_id uuid not null unique references public.questions(id), run_at timestamptz not null, released_at timestamptz, cancelled_at timestamptz, created_at timestamptz not null default now());
create index if not exists scheduled_questions_due on public.scheduled_questions(run_at) where released_at is null and cancelled_at is null;
create table if not exists public.notifications(id uuid primary key default gen_random_uuid(), team_id uuid not null references public.teams(id), kind text not null, payload jsonb not null default '{}'::jsonb, read_at timestamptz, created_at timestamptz not null default now());
create table if not exists public.audit_logs(id uuid primary key default gen_random_uuid(), actor_id uuid references public.profiles(id), action text not null, entity_type text, entity_id uuid, details jsonb not null default '{}'::jsonb, created_at timestamptz not null default now());

-- All security-definer routines fix search_path and independently verify actor role.
create or replace function public.submit_team_answer(p_team_id uuid,p_question_id uuid,p_body text,p_idempotency_key uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare q public.questions; a public.answers;
begin
 if auth.uid() is null or not exists(select 1 from profiles where id=auth.uid() and role='TEAM' and team_id=p_team_id) then raise exception 'forbidden'; end if;
 select * into a from answers where idempotency_key=p_idempotency_key and team_id=p_team_id;
 if found then
  if a.question_id<>p_question_id then raise exception 'idempotency key was already used for a different question'; end if;
  return jsonb_build_object('answerId',a.id,'submittedAt',a.submitted_at,'status',a.evaluation_status,'duplicate',true);
 end if;
 select * into q from questions where id=p_question_id and team_id=p_team_id for update;
 if not found or q.status<>'ACTIVE' then raise exception 'question is not active'; end if;
 if not exists(select 1 from rounds where id=q.round_id and status='LIVE') then raise exception 'round is not accepting answers'; end if;
 insert into answers(question_id,team_id,body,idempotency_key) values(p_question_id,p_team_id,trim(p_body),p_idempotency_key) on conflict(question_id) do update set question_id=excluded.question_id returning * into a;
 update questions set status='ANSWERED',answered_at=now() where id=q.id;
 update questions set status='ACTIVE',activated_at=now() where id=(select id from questions where team_id=p_team_id and status in ('QUEUED','SCHEDULED') and (scheduled_for is null or scheduled_for<=now()) order by (source='ORGANIZER') desc,created_at limit 1);
 return jsonb_build_object('answerId',a.id,'submittedAt',a.submitted_at,'status',a.evaluation_status);
end $$;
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
create or replace function public.team_current_state(p_team_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null or not exists(select 1 from profiles where id=auth.uid() and role='TEAM' and team_id=p_team_id) then raise exception 'forbidden'; end if;
 return jsonb_build_object('team',(select to_jsonb(t)||jsonb_build_object('domain',d.name) from teams t left join domains d on d.id=t.domain_id where t.id=p_team_id),'context',(select to_jsonb(c) from business_contexts c where c.team_id=p_team_id),'round',(select to_jsonb(r) from rounds r where r.status in ('LIVE','PAUSED','ENDED') order by created_at desc limit 1),'questions',(select coalesce(jsonb_agg(jsonb_build_object('question',to_jsonb(q),'answer',to_jsonb(a),'score',case when exists(select 1 from rounds rr where rr.id=q.round_id and rr.status='ENDED' and rr.finalization_complete) then (select to_jsonb(s) from answer_scores s where s.answer_id=a.id) else null end) order by q.created_at),'[]') from questions q left join answers a on a.question_id=q.id where q.team_id=p_team_id),'results',case when exists(select 1 from rounds where status='ENDED' and finalization_complete) then jsonb_build_object('totalXP',(select total_xp from team_xp where team_id=p_team_id),'rank',(select rank from (select team_id,rank() over(order by total_xp desc) as rank from team_xp) standings where team_id=p_team_id)) else null end);
end $$;
create or replace function public.admin_round_overview() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null or not exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER') then raise exception 'forbidden'; end if;
 return jsonb_build_object('round',(select to_jsonb(r) from rounds r order by created_at desc limit 1),'teams',(select count(*) from teams where archived_at is null),'questions',(select count(*) from questions),'answers',(select count(*) from answers),'leaderboard',(select coalesce(jsonb_agg(to_jsonb(x) order by x.total_xp desc),'[]') from (select t.id,t.name,d.name as domain,coalesce(x.total_xp,0) as total_xp from teams t left join domains d on d.id=t.domain_id left join team_xp x on x.team_id=t.id where t.archived_at is null) x));
end $$;

alter table profiles enable row level security; alter table domains enable row level security; alter table teams enable row level security; alter table team_members enable row level security; alter table business_contexts enable row level security; alter table rounds enable row level security; alter table crises enable row level security; alter table questions enable row level security; alter table answers enable row level security; alter table answer_scores enable row level security; alter table team_xp enable row level security; alter table scoring_configs enable row level security; alter table ai_prompt_configs enable row level security; alter table scheduled_questions enable row level security; alter table notifications enable row level security; alter table audit_logs enable row level security;
do $$ begin create policy profile_self on profiles for select using(id=auth.uid()); exception when duplicate_object then null; end $$;
do $$ begin create policy teams_self_or_admin on teams for select using(id=(select team_id from profiles where id=auth.uid()) or exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER')); exception when duplicate_object then null; end $$;
do $$ begin create policy domains_authenticated on domains for select using(auth.uid() is not null); exception when duplicate_object then null; end $$;
do $$ begin create policy context_self_or_admin on business_contexts for select using(team_id=(select team_id from profiles where id=auth.uid()) or exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER')); exception when duplicate_object then null; end $$;
do $$ begin create policy questions_self_or_admin on questions for select using(team_id=(select team_id from profiles where id=auth.uid()) or exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER')); exception when duplicate_object then null; end $$;
do $$ begin create policy answers_self_or_admin on answers for select using(team_id=(select team_id from profiles where id=auth.uid()) or exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER')); exception when duplicate_object then null; end $$;
do $$ begin create policy score_admin_or_final_self on answer_scores for select using(exists(select 1 from profiles p join answers a on a.team_id=p.team_id join questions q on q.id=a.question_id join rounds r on r.id=q.round_id where p.id=auth.uid() and p.role='TEAM' and r.status='ENDED' and a.id=answer_id) or exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER')); exception when duplicate_object then null; end $$;
do $$ begin create policy xp_admin_or_final_self on team_xp for select using(team_id=(select team_id from profiles where id=auth.uid()) and exists(select 1 from rounds where status='ENDED' and finalization_complete) or exists(select 1 from profiles where id=auth.uid() and role='ORGANIZER')); exception when duplicate_object then null; end $$;
do $$ begin create policy round_authenticated_read on rounds for select using(auth.uid() is not null); exception when duplicate_object then null; end $$;
grant execute on function public.submit_team_answer(uuid,uuid,text,uuid) to authenticated;
grant execute on function public.organizer_create_question(text,text,text,uuid,timestamptz) to authenticated;
grant execute on function public.organizer_round_action(text,uuid) to authenticated;
grant execute on function public.team_current_state(uuid) to authenticated;
grant execute on function public.admin_round_overview() to authenticated;