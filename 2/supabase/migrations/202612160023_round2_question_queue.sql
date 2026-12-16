create or replace function public.admin_round_overview() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  event_round public.rounds;
  evaluations jsonb;
begin
  if not public.round2_is_organizer() then raise exception 'forbidden'; end if;
  select * into event_round from public.rounds order by created_at desc limit 1;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id,
    'team', t.name,
    'question', q.title,
    'response', a.body,
    'responseMs', greatest(0, extract(epoch from (a.submitted_at-q.activated_at))*1000),
    'status', a.evaluation_status,
    'score', case when s.id is not null then jsonb_build_object(
      'creativity', s.creativity,
      'accuracy', s.accuracy,
      'conciseness', s.conciseness,
      'xp', s.final_xp,
      'reasoning', s.reasoning,
      'mistakes', s.mistakes
    ) end
  ) order by a.submitted_at desc, a.id), '[]'::jsonb)
  into evaluations
  from public.answers a
  join public.questions q on q.id=a.question_id
  join public.teams t on t.id=a.team_id
  left join public.answer_scores s on s.answer_id=a.id
  where q.round_id=event_round.id;

  return jsonb_build_object(
    'round', to_jsonb(event_round),
    'teams', (select count(*) from public.teams where archived_at is null),
    'questions', (select count(*) from public.questions where round_id=event_round.id),
    'answers', jsonb_array_length(evaluations),
    'evaluations', evaluations,
    'questionQueue', (select coalesce(jsonb_agg(
      jsonb_build_object('id',q.id,'title',q.title,'team',t.name,'scheduledFor',q.scheduled_for)
      order by q.scheduled_for,q.id),'[]'::jsonb)
      from public.questions q join public.teams t on t.id=q.team_id
      where q.round_id=event_round.id and q.status='SCHEDULED'),
    'leaderboard', (select coalesce(jsonb_agg(to_jsonb(row_data) order by row_data.total_xp desc, row_data.name, row_data.id), '[]'::jsonb)
      from (
        select t.id,t.name,d.name as domain,coalesce(x.total_xp,0) as total_xp,
          not exists(select 1 from public.questions q where q.round_id=event_round.id
            and q.team_id=t.id and (q.status<>'CANCELLED' or q.activated_at is not null)) as waiting
        from public.teams t
        left join public.domains d on d.id=t.domain_id
        left join public.team_xp x on x.team_id=t.id
        where t.archived_at is null
      ) row_data)
  );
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
  if not exists(select 1 from questions where round_id=r.id and team_id=target.id and (status<>'CANCELLED' or activated_at is not null)) then
   insert into crises(round_id,team_id,title,body) values(r.id,target.id,p_title,p_body);
   insert into questions(round_id,team_id,source,title,body,status,created_by,activated_at)
    values(r.id,target.id,'ORGANIZER',p_title,p_body,'ACTIVE',auth.uid(),now());
   targets:=array_append(targets,target.id);
  end if;
 end loop;
 if cardinality(targets)=0 then raise exception 'No matching teams waiting for an opening crisis'; end if;
 return jsonb_build_object('created',cardinality(targets),'teamIds',targets);
end $$;

create function public.round2_schedule_opening(p_title text,p_body text,p_scope text,p_at timestamptz)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare created jsonb; current_round uuid;
begin
 if not round2_is_organizer() then raise exception 'forbidden'; end if;
 if not isfinite(p_at) or p_at <= clock_timestamp() or p_at is null then
   raise exception 'Choose an opening time in the future';
 end if;
 select id into current_round from rounds where status='LIVE' order by created_at desc limit 1 for update;
 if not found then raise exception 'Round 2 must be live'; end if;
 created := organizer_create_question(p_title,p_body,p_scope,auth.uid());
 update questions set status='SCHEDULED', scheduled_for=p_at, activated_at=null
 where round_id=current_round and source='ORGANIZER' and status='ACTIVE' and parent_question_id is null
   and team_id in (select value::uuid from jsonb_array_elements_text(created->'teamIds'));
 return created;
end
$$;

create function public.round2_cancel_scheduled_question(p_question uuid)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare current_round rounds;
begin
 if not round2_is_organizer() then raise exception 'forbidden'; end if;
 select * into current_round from rounds order by created_at desc limit 1 for update;
 if current_round.status not in ('LIVE','PAUSED') then raise exception 'Round 2 must be open'; end if;
 update questions set status='CANCELLED' where id=p_question and round_id=current_round.id and status='SCHEDULED';
 if not found then raise exception 'This question is no longer scheduled'; end if;
 insert into audit_logs(actor_id,action,entity_type,entity_id)
 values(auth.uid(),'round2.question.cancelled','question',p_question);
end
$$;

revoke execute on function public.round2_schedule_opening(text,text,text,timestamptz),
 public.round2_cancel_scheduled_question(uuid) from public,anon;
grant execute on function public.round2_schedule_opening(text,text,text,timestamptz),
 public.round2_cancel_scheduled_question(uuid) to authenticated;

create or replace function public.round2_release(p_domain uuid default null, p_force boolean default false)
returns uuid[] language plpgsql security definer set search_path=public,pg_temp as $$
declare r rounds; released uuid[];
begin
 select * into r from rounds where status='LIVE' order by created_at desc limit 1 for update;
 if not found then return '{}'; end if;
 with next_questions as (
   select distinct on(q.team_id) q.id from questions q join teams t on t.id=q.team_id
   where q.round_id=r.id and q.status='SCHEDULED' and (q.scheduled_for<=now() or (p_force and q.parent_question_id is not null))
     and (p_domain is null or t.domain_id=p_domain)
     and not exists(select 1 from questions a where a.team_id=q.team_id and a.status='ACTIVE')
   order by q.team_id,q.scheduled_for,q.id
 ), changed as (
   update questions set status='ACTIVE',activated_at=now() where id in(select id from next_questions) returning team_id
 ) select coalesce(array_agg(team_id),'{}') into released from changed;
 return released;
end $$;

create or replace function public.round2_finish_answer(p_answer uuid,p_claim uuid,p_score jsonb,p_next jsonb default null)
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
 if p_next is not null and (select count(*) from questions where round_id=r.id and team_id=a.team_id
  and status<>'CANCELLED')<r.question_limit then
  insert into questions(round_id,team_id,parent_question_id,source,title,body,status,scheduled_for)
  values(r.id,a.team_id,q.id,'AI',p_next->>'title',p_next->>'question','SCHEDULED',
    a.submitted_at+make_interval(mins=>r.question_interval_minutes));
 end if;
 update answers set evaluation_status='COMPLETE',evaluation_claim=null where id=a.id;
 return a.team_id;
end $$;
