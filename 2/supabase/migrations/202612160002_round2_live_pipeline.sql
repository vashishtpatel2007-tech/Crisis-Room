alter table rounds add column question_limit int not null default 3 check (question_limit between 1 and 30);
alter table rounds add column show_xp boolean not null default false;
alter table answers add column evaluation_claim uuid;
alter table answers add column claimed_at timestamptz;
insert into rounds(name) select 'Round 02' where not exists (select 1 from rounds);

create function public.round2_is_organizer() returns boolean language sql stable
security definer set search_path = public, pg_temp as $$
 select exists (select 1 from profiles where id=auth.uid() and role='ORGANIZER')
$$;

-- Scheduled and queued payloads stay server-side until release.
drop policy questions_self_or_admin on questions;
create policy questions_visible on questions for select to authenticated
 using (round2_is_organizer() or (
   team_id=(select team_id from profiles where id=auth.uid()) and activated_at is not null));
create or replace function public.team_current_state(p_team_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare r rounds;
begin
 if not exists (select 1 from profiles where id=auth.uid() and role='TEAM' and team_id=p_team_id) then raise exception 'forbidden'; end if;
 select * into r from rounds order by created_at desc limit 1;
 return jsonb_build_object(
  'team',(select jsonb_build_object('id',t.id,'name',t.name,'domain',d.name) from teams t left join domains d on d.id=t.domain_id where t.id=p_team_id),
  'context',(select to_jsonb(c) from business_contexts c where c.team_id=p_team_id),
  'round',to_jsonb(r),
  'questions',(select coalesce(jsonb_agg(jsonb_build_object('question',to_jsonb(q),'answer',to_jsonb(a)-'evaluation_claim'-'idempotency_key') order by q.activated_at),'[]')
    from questions q left join answers a on a.question_id=q.id where q.team_id=p_team_id and q.round_id=r.id and q.activated_at is not null),
  'results',case when r.status='ENDED' or r.show_xp then jsonb_build_object('totalXP',coalesce((select total_xp from team_xp where team_id=p_team_id),0)) else null end);
end $$;

create or replace function public.organizer_round_action(p_action text,p_actor_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare r rounds;
begin
 if not round2_is_organizer() or p_actor_id is distinct from auth.uid() then raise exception 'forbidden'; end if;
 select * into r from rounds order by created_at desc limit 1 for update;
 if p_action='start' and r.status='DRAFT' then
  update rounds set status='LIVE',starts_at=now() where id=r.id returning * into r;
 elsif p_action='pause' and r.status='LIVE' then
  update rounds set status='PAUSED' where id=r.id returning * into r;
 elsif p_action='resume' and r.status='PAUSED' then
  update rounds set status='LIVE' where id=r.id returning * into r;
 elsif p_action='end' and r.status in ('LIVE','PAUSED') then
  if exists(select 1 from answers a join questions q on q.id=a.question_id where q.round_id=r.id and a.evaluation_status<>'COMPLETE') then
   raise exception 'Resolve pending or failed evaluations before ending Round 2';
  end if;
  update rounds set status='ENDED',ends_at=now() where id=r.id returning * into r;
  update questions set status='EXPIRED' where round_id=r.id and status in ('ACTIVE','QUEUED','SCHEDULED');
 else
  raise exception 'Round state does not allow %',p_action;
 end if;
 insert into audit_logs(actor_id,action,entity_type,entity_id) values(auth.uid(),'round.'||p_action,'round',r.id);
 return to_jsonb(r);
end $$;

create or replace function public.organizer_create_question(p_title text,p_body text,p_scope text,p_actor_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare r rounds; target record; targets uuid[] := '{}';
begin
 if not round2_is_organizer() or p_actor_id is distinct from auth.uid() then raise exception 'forbidden'; end if;
 select * into r from rounds where status='LIVE' order by created_at desc limit 1 for update;
 if not found then raise exception 'Round 2 must be live'; end if;
 for target in select t.id from teams t left join domains d on d.id=t.domain_id
  where t.archived_at is null and d.archived_at is null and
    (p_scope='All teams' or p_scope='domain:'||d.id::text or p_scope='team:'||t.id::text or p_scope=d.name||' domain' or p_scope=t.name)
 loop
  if not exists(select 1 from questions where round_id=r.id and team_id=target.id) then
   insert into crises(round_id,team_id,title,body) values(r.id,target.id,p_title,p_body);
   insert into questions(round_id,team_id,source,title,body,status,created_by,activated_at)
    values(r.id,target.id,'ORGANIZER',p_title,p_body,'ACTIVE',auth.uid(),now());
   targets:=array_append(targets,target.id);
  end if;
 end loop;
 if cardinality(targets)=0 then raise exception 'No matching teams waiting for an opening crisis'; end if;
 return jsonb_build_object('created',cardinality(targets),'teamIds',targets);
end $$;

create function public.round2_release(p_domain uuid default null, p_force boolean default false)
returns uuid[] language plpgsql security definer set search_path=public,pg_temp as $$
declare r rounds; released uuid[];
begin
 select * into r from rounds where status='LIVE' order by created_at desc limit 1 for update;
 if not found then return '{}'; end if;
 with next_questions as (
   select distinct on(q.team_id) q.id from questions q join teams t on t.id=q.team_id
   where q.round_id=r.id and q.status='SCHEDULED' and (p_force or q.scheduled_for<=now())
     and (p_domain is null or t.domain_id=p_domain)
     and not exists(select 1 from questions a where a.team_id=q.team_id and a.status='ACTIVE')
   order by q.team_id,q.scheduled_for,q.id
 ), changed as (
   update questions set status='ACTIVE',activated_at=now() where id in(select id from next_questions) returning team_id
 ) select coalesce(array_agg(team_id),'{}') into released from changed;
 return released;
end $$;

create function public.round2_claim_answer(p_answer uuid) returns uuid
language sql set search_path=public,pg_temp as $$
 update answers set evaluation_status='PROCESSING',evaluation_claim=gen_random_uuid(),claimed_at=now()
 where id=p_answer and (evaluation_status='PENDING' or (evaluation_status='PROCESSING' and claimed_at < now()-interval '5 minutes'))
 returning evaluation_claim
$$;

create function public.round2_finish_answer(p_answer uuid,p_claim uuid,p_score jsonb,p_next jsonb default null)
returns uuid language plpgsql set search_path=public,pg_temp as $$
declare a answers; q questions; r rounds; score_xp numeric;
begin
 select * into r from rounds where id=(select question_row.round_id from questions question_row join answers answer_row on answer_row.question_id=question_row.id where answer_row.id=p_answer) for update;
 select * into a from answers where id=p_answer and evaluation_status='PROCESSING' and evaluation_claim=p_claim for update;
 if not found then raise exception 'Evaluation claim expired'; end if;
 if r.status not in ('LIVE','PAUSED') then raise exception 'Round is closed'; end if;
 select * into q from questions where id=a.question_id;
 score_xp:=(p_score->>'xp')::numeric;
 insert into answer_scores(answer_id,creativity,accuracy,conciseness,creativity_weight,accuracy_weight,conciseness_weight,base_xp,final_xp,reasoning,mistakes,follow_up_recommended,difficulty_recommendation)
 values(a.id,(p_score->>'creativity')::numeric,(p_score->>'accuracy')::numeric,(p_score->>'conciseness')::numeric,
   (p_score->'weights'->>'creativity')::numeric,(p_score->'weights'->>'accuracy')::numeric,(p_score->'weights'->>'conciseness')::numeric,
   score_xp,score_xp,p_score->'reasoning',p_score->'mistakes',p_next is not null,p_score->>'difficultyRecommendation');
 insert into team_xp(team_id,total_xp) values(a.team_id,score_xp)
 on conflict(team_id) do update set total_xp=team_xp.total_xp+excluded.total_xp,last_updated=now();
 if p_next is not null and (select count(*) from questions where round_id=r.id and team_id=a.team_id)<r.question_limit then
  insert into questions(round_id,team_id,parent_question_id,source,title,body,status,scheduled_for)
  values(r.id,a.team_id,q.id,'AI',p_next->>'title',p_next->>'question','SCHEDULED',
    a.submitted_at+make_interval(mins=>r.question_interval_minutes));
 end if;
 update answers set evaluation_status='COMPLETE',evaluation_claim=null where id=a.id;
 return a.team_id;
end $$;

create function public.round2_save_settings(p_interval int,p_limit int,p_show boolean,p_weights jsonb,p_generation text,p_scoring text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare r rounds;
begin
 if not round2_is_organizer() then raise exception 'forbidden'; end if;
 select * into r from rounds order by created_at desc limit 1 for update;
 if r.status='ENDED' then raise exception 'Round 2 is closed'; end if;
 update rounds set question_interval_minutes=p_interval,question_limit=p_limit,show_xp=p_show where id=r.id;
 update questions q set scheduled_for=a.submitted_at+make_interval(mins=>p_interval)
  from answers a where q.round_id=r.id and q.status='SCHEDULED' and q.parent_question_id=a.question_id;
 insert into scoring_configs(creativity,accuracy,conciseness,created_by) values(
  (p_weights->>'creativity')::numeric,(p_weights->>'accuracy')::numeric,(p_weights->>'conciseness')::numeric,auth.uid());
 delete from ai_prompt_configs where scope='GLOBAL';
 insert into ai_prompt_configs(scope,generation_prompt,scoring_prompt,updated_by) values('GLOBAL',p_generation,p_scoring,auth.uid());
end $$;

revoke execute on function round2_release(uuid,boolean),round2_claim_answer(uuid),round2_finish_answer(uuid,uuid,jsonb,jsonb)
 from public,anon,authenticated;
grant execute on function round2_release(uuid,boolean),round2_claim_answer(uuid),round2_finish_answer(uuid,uuid,jsonb,jsonb) to service_role;
revoke execute on function round2_is_organizer(),round2_save_settings(int,int,boolean,jsonb,text,text),
 team_current_state(uuid),admin_round_overview(),submit_team_answer(uuid,uuid,text,uuid),
 organizer_create_question(text,text,text,uuid),organizer_round_action(text,uuid) from public,anon;
grant execute on function round2_is_organizer(),round2_save_settings(int,int,boolean,jsonb,text,text) to authenticated;
grant select on profiles,teams,domains,business_contexts,questions,answers,answer_scores,team_xp,rounds to authenticated;
grant select,insert,update,delete on all tables in schema public to service_role;

create function public.round2_save_team(p_name text,p_domain uuid,p_background text,p_updates text,p_case text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid;
begin
 if not round2_is_organizer() then raise exception 'forbidden'; end if;
 perform 1 from rounds order by created_at desc limit 1 for update;
 if not exists(select 1 from rounds where status='DRAFT') then raise exception 'The roster is fixed once Round 2 starts'; end if;
 if length(trim(p_name)) not between 1 and 100 or not exists(select 1 from domains where id=p_domain and archived_at is null) then
   raise exception 'Choose a valid team name and domain';
 end if;
 insert into teams(name,domain_id) values(trim(p_name),p_domain)
  on conflict(name) do update set domain_id=excluded.domain_id returning id into t;
 insert into business_contexts(team_id,background,updates,case_studies)
  values(t,p_background,to_jsonb(regexp_split_to_array(p_updates,E'\\n')),jsonb_build_array(p_case))
  on conflict(team_id) do update set background=excluded.background,updates=excluded.updates,case_studies=excluded.case_studies,updated_at=now();
end $$;
revoke execute on function round2_save_team(text,uuid,text,text,text) from public,anon;
grant execute on function round2_save_team(text,uuid,text,text,text) to authenticated;
