alter table public.hunt_state add column deadline_at timestamptz, add column ended_at timestamptz,
  add column round2_opened_at timestamptz;
alter table public.teams add column hunt_eliminated boolean not null default false;

-- Readers and the scheduler may finalize an expired hunt. The deadline is also
-- checked after locking the team's run so queued submissions cannot arrive late.
create function public.hunt_expire() returns boolean
language plpgsql security definer set search_path='' as $$
begin
  update public.hunt_state set status='ENDED',ended_at=deadline_at
    where id=true and status='LIVE' and deadline_at<=clock_timestamp();
  return found;
end $$;
revoke all on function public.hunt_expire() from public,anon,authenticated;
grant execute on function public.hunt_expire() to service_role;

create or replace function public.round2_hunt_gate() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.status='LIVE' and old.status='DRAFT' and not exists(
    select 1 from public.hunt_state where status='ENDED' and round2_opened_at is not null
  ) then
    raise exception 'Select the advancing teams from Round 1 before opening Round 2';
  end if;
  return new;
end $$;

create or replace function public.hunt_admin(p_action text,p_clues jsonb default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare h hunt_state; r rounds; requested int; hint_text text; seconds int; selected uuid[]; cutover timestamptz;
begin
 if not round2_is_organizer() then raise exception 'forbidden'; end if;
 if p_action='editor' then
   return (select jsonb_build_object('releasedThrough',state_row.released_through,'clues',coalesce((
     select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
       'question',c.question,'answer',c.answer,'title',c.title,'resourceUrl',c.resource_url,
       'resourceKey',c.resource_key,'alternateAnswers',c.alternate_answers,
       'hints',coalesce((select jsonb_agg(jsonb_build_object('id',hint.id,'message',hint.message) order by hint.id)
         from public.hunt_question_hints hint where hint.position=c.position),'[]'::jsonb))) order by c.position)
     from public.hunt_clues c), '[]'::jsonb))
     from public.hunt_state as state_row);
 end if;
 perform public.hunt_expire();
 select * into h from hunt_state for update;
 if p_action='configure' and h.status='DRAFT' then
   if p_clues is null or jsonb_array_length(p_clues) not between 1 and 100 then raise exception 'Supply between 1 and 100 clues'; end if;
   if exists(
     select 1 from jsonb_array_elements(p_clues) as c(clue)
     cross join lateral jsonb_array_elements(coalesce(c.clue->'alternateAnswers','[]'::jsonb)) as a(value)
     where jsonb_typeof(a.value)<>'string' or length(trim(a.value #>> '{}')) not between 1 and 4000
   ) then raise exception 'Alternate answers must be non-empty text'; end if;
   delete from hunt_clues;
   insert into hunt_clues(position,question,answer,resource_url,resource_key,title,alternate_answers)
     select i,value->>'question',value->>'answer',nullif(value->>'resourceUrl',''),nullif(value->>'resourceKey',''),nullif(trim(value->>'title'),''),
       array(select jsonb_array_elements_text(value->'alternateAnswers'))
     from jsonb_array_elements(p_clues) with ordinality as clues(value,i);
 elsif p_action='start' and h.status='DRAFT' then
   select * into r from rounds order by created_at desc limit 1 for update;
   if r.status<>'DRAFT' then raise exception 'Round 2 has already started'; end if;
   if not exists(select 1 from hunt_clues) then raise exception 'Configure the clues first'; end if;
   if not exists(select 1 from teams where archived_at is null) then raise exception 'Register teams first'; end if;
   seconds := (p_clues->>'durationSeconds')::int;
   if seconds is null or seconds not between 1 and 86400 then raise exception 'Enter a duration between 1 second and 24 hours'; end if;
   update hunt_state set status='LIVE', released_through=(select count(*) from hunt_clues),
     deadline_at=clock_timestamp()+make_interval(secs=>seconds);
 elsif p_action='hint' and h.status='LIVE' then
   requested:=(p_clues->>'position')::int;
   hint_text:=trim(p_clues->>'message');
   if not exists(select 1 from hunt_clues where position=requested) then
     raise exception 'Choose an existing question';
   end if;
   if hint_text is null or length(hint_text) not between 1 and 500 then
     raise exception 'Enter a clue between 1 and 500 characters';
   end if;
   insert into public.hunt_question_hints(position,message) values (requested,hint_text);
 elsif p_action ~ '^send:[1-9][0-9]{0,2}$' and h.status='LIVE' then
   requested:=split_part(p_action,':',2)::int;
   if not exists(select 1 from hunt_clues where position=requested) then raise exception 'Clue does not exist'; end if;
   if requested>h.released_through+1 then raise exception 'Send clues in order'; end if;
   if requested=h.released_through+1 then
     update hunt_state set released_through=requested;
   end if;
 elsif p_action='end' and h.status in ('LIVE','ENDED') then
   update hunt_state set status='ENDED', ended_at=least(clock_timestamp(),deadline_at) where status='LIVE';
 elsif p_action='proceed' and h.status='ENDED' then
   select * into r from rounds order by created_at desc limit 1 for update;
   if r.status is distinct from 'DRAFT' then
     raise exception 'Round 2 is already open';
   end if;
   if jsonb_typeof(p_clues->'teamIds') is distinct from 'array' or jsonb_array_length(p_clues->'teamIds')=0 then
     raise exception 'Select at least one team';
   end if;
   select array_agg(distinct id::uuid) into selected from jsonb_array_elements_text(p_clues->'teamIds') ids(id);
   if cardinality(selected)<>(select count(*) from teams t where t.id=any(selected) and t.archived_at is null
     and exists(select 1 from profiles p where p.team_id=t.id and p.role='TEAM')) then
     raise exception 'Every selected team needs an active sign-in account';
   end if;
   cutover := clock_timestamp();
   update teams set archived_at=cutover,hunt_eliminated=true where archived_at is null and not(id=any(selected));
   update hunt_state set round2_opened_at=cutover;
   update rounds set status='LIVE',starts_at=cutover where id=r.id;
   insert into audit_logs(actor_id,action,entity_type,entity_id,details)
     values(auth.uid(),'hunt.proceed','round',r.id,jsonb_build_object('teamIds',selected));
 elsif p_action in ('publish','hide') then
   update hunt_state set published=p_action='publish';
 else
   raise exception 'Hunt state does not allow %',p_action;
 end if;
 return hunt_status();
end $$;

create or replace function public.hunt_current() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid; h hunt_state; run hunt_runs; clue hunt_clues;
begin
 select team_id into t from profiles where id=auth.uid() and role='TEAM';
 if t is null then raise exception 'A team account is required'; end if;
 perform public.hunt_expire();
 select * into h from hunt_state for share;
 if h.status<>'LIVE' or h.deadline_at<=clock_timestamp() then
   return jsonb_build_object('status',case when h.status='LIVE' then 'ENDED' else h.status::text end,
     'round2OpenedAt',h.round2_opened_at);
 end if;
 if h.released_through=0 then return jsonb_build_object('status','WAITING'); end if;
 insert into hunt_runs(team_id) values(t) on conflict do nothing;
 select * into run from hunt_runs where team_id=t;
 if run.completed_at is not null then
   return jsonb_build_object('status','FINISHED','deadlineAt',h.deadline_at,'serverNow',clock_timestamp(),'elapsedMs',floor(extract(epoch from (run.completed_at-run.started_at))*1000));
 end if;
 if run.position>h.released_through then
   return jsonb_build_object('status','WAITING','position',run.position,'startedAt',run.started_at);
 end if;
 insert into public.hunt_clue_times(team_id,position,opened_at)
 values(t,run.position,clock_timestamp()) on conflict (team_id,position) do nothing;
 select * into clue from hunt_clues where position=run.position;
 return jsonb_build_object('status','LIVE','position',run.position,'title',clue.title,'deadlineAt',h.deadline_at,'serverNow',clock_timestamp(),'total',(select count(*) from hunt_clues),'question',clue.question,'resourceUrl',clue.resource_url,'hasPrivateResource',clue.resource_key is not null,'startedAt',run.started_at,
   'hints',coalesce((select jsonb_agg(jsonb_build_object('id',hint.id,'message',hint.message) order by hint.id)
     from public.hunt_question_hints hint where hint.position=run.position),'[]'::jsonb));
end $$;

create or replace function public.hunt_submit(p_position int,p_answer text,p_key uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid; h hunt_state; run hunt_runs; clue hunt_clues; prior hunt_answers; normalized text; matched boolean; accepted_at timestamptz;
begin
 select team_id into t from profiles where id=auth.uid() and role='TEAM';
 if t is null then raise exception 'A team account is required'; end if;
 select * into h from hunt_state for share;
 select * into run from hunt_runs where team_id=t for update;
 if not found then raise exception 'Open the current clue before answering'; end if;
 normalized:=trim(regexp_replace(lower(p_answer),'[[:space:]]+',' ','g'));
 if length(normalized) not between 1 and 4000 then raise exception 'Enter an answer'; end if;
 select * into prior from hunt_answers where team_id=t and submission_key=p_key;
 if found then
   if prior.position<>p_position or prior.answer<>normalized then raise exception 'Submission key already used'; end if;
   return jsonb_build_object('correct',prior.correct);
 end if;
 accepted_at:=clock_timestamp();
 if h.deadline_at<=accepted_at then raise exception 'Round 1 time is up'; end if;
 if h.status<>'LIVE' or run.completed_at is not null or run.position<>p_position or p_position>h.released_through then raise exception 'Only your current clue can be answered'; end if;
 select * into clue from hunt_clues where position=run.position;
 matched:=exists (
   select 1 from unnest(array_prepend(clue.answer,clue.alternate_answers)) as expected(value)
   where normalized=trim(regexp_replace(lower(expected.value),'[[:space:]]+',' ','g'))
 );
 insert into hunt_answers values(t,p_key,p_position,normalized,matched);
 if matched then
   if exists(select 1 from hunt_clues where position=run.position+1) then
     update hunt_runs set position=position+1 where team_id=t;
   else
     update hunt_runs set completed_at=accepted_at where team_id=t;
   end if;
 end if;
 return jsonb_build_object('correct',matched);
end $$;

create or replace function public.hunt_overview() returns jsonb
language plpgsql volatile security definer set search_path=public,pg_temp as $$
declare h hunt_state; organiser boolean;
begin
 perform public.hunt_expire();
 select * into h from hunt_state;
 organiser:=round2_is_organizer();
 return jsonb_build_object('status',h.status,'published',h.published,'deadlineAt',h.deadline_at,'serverNow',clock_timestamp(),
   'endedAt',h.ended_at,'round2OpenedAt',h.round2_opened_at,
   'advancedTeamIds',case when organiser and h.round2_opened_at is not null then
     (select coalesce(jsonb_agg(id order by id),'[]') from teams where archived_at is null) end,
   'clueCount',case when organiser then (select count(*) from hunt_clues) else null end,
   'teams',case when h.published or organiser then
     (select coalesce(jsonb_agg(to_jsonb(rows) order by rows."elapsedMs" nulls last, rows.name),'[]') from (
      select t.id,t.name,case when r.completed_at is not null then 'FINISHED' when r.team_id is not null then 'IN_PROGRESS' else 'WAITING' end as state,
      case when r.completed_at is not null then floor(extract(epoch from (r.completed_at-r.started_at))*1000) end as "elapsedMs",
      case when organiser then r.position end as position,
      case when organiser and r.started_at is not null then floor(extract(epoch from (coalesce(r.completed_at,h.ended_at,clock_timestamp())-r.started_at))*1000) end as "currentMs"
      from teams t left join hunt_runs r on r.team_id=t.id where t.archived_at is null or t.hunt_eliminated
     ) rows) else '[]' end,
   'teamProgress',case when organiser then (
     select coalesce(jsonb_agg(jsonb_build_object(
       'id',t.id,'name',t.name,
       'currentClue',case when r.completed_at is null and h.status<>'ENDED' then r.position end,
       'status',case
         when r.completed_at is not null then 'FINISHED'
         when h.status='ENDED' then 'ENDED'
         when h.status='DRAFT' then 'NOT_STARTED'
         when r.position>h.released_through or h.released_through=0 then 'WAITING_RELEASE'
         when timing.opened_at is null then 'READY'
         else 'SOLVING'
       end,
       'completed', (
         select coalesce(jsonb_agg(jsonb_build_object('position',step.position,'elapsedMs',
           floor(extract(epoch from (solved.solved_at-solved.opened_at))*1000)
         ) order by step.position),'[]'::jsonb)
         from generate_series(1, case when r.completed_at is not null then r.position
                                     else r.position-1 end) as step(position)
         left join public.hunt_clue_times solved
           on solved.team_id=t.id and solved.position=step.position
       )
     ) order by t.name),'[]'::jsonb)
     from public.teams t
     left join public.hunt_runs r on r.team_id=t.id
     left join public.hunt_clue_times timing on timing.team_id=t.id and timing.position=r.position
     where t.archived_at is null or t.hunt_eliminated
   ) end) - (case when organiser then '' else 'teamProgress' end);
end $$;

-- A refreshed JWT keeps its original Auth session ID. Only a password sign-in
-- after the cutover creates a session that qualifies for access again.
create function public.event_team_session() returns text
language sql stable security definer set search_path='' as $$
  select coalesce((
    select case
      when t.archived_at is not null then 'DISABLED'
      when h.round2_opened_at is null or exists(
        select 1 from auth.sessions s where s.user_id=p.id
          and s.id::text=(nullif(current_setting('request.jwt.claims', true),'')::jsonb->>'session_id')
          and s.created_at>=h.round2_opened_at
      ) then 'OK'
      else 'SIGN_IN_AGAIN'
    end
    from public.profiles p join public.teams t on t.id=p.team_id
    cross join public.hunt_state h where p.id=auth.uid() and p.role='TEAM'
  ), 'DISABLED')
$$;
revoke all on function public.event_team_session() from public,anon,authenticated,service_role;
grant execute on function public.event_team_session() to authenticated;

alter function public.team_current_state(uuid) rename to team_current_state_unchecked;
alter function public.submit_team_answer(uuid,uuid,text,uuid) rename to submit_team_answer_unchecked;
revoke all on function public.team_current_state_unchecked(uuid),
  public.submit_team_answer_unchecked(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;

create function public.team_current_state(p_team_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if public.event_team_session()<>'OK' then raise exception 'Sign in again to continue' using errcode='42501'; end if;
  return public.team_current_state_unchecked(p_team_id);
end $$;

create function public.submit_team_answer(p_team_id uuid,p_question_id uuid,p_body text,p_idempotency_key uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if public.event_team_session()<>'OK' then raise exception 'Sign in again to continue' using errcode='42501'; end if;
  return public.submit_team_answer_unchecked(p_team_id,p_question_id,p_body,p_idempotency_key);
end $$;
revoke all on function public.team_current_state(uuid),public.submit_team_answer(uuid,uuid,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.team_current_state(uuid),public.submit_team_answer(uuid,uuid,text,uuid) to authenticated;

-- Apply the same gate to direct participant reads governed by RLS.
do $$
declare relation text;
begin
  foreach relation in array array['teams','business_contexts','questions','answers','answer_scores','team_xp','crises','notifications']
  loop
    execute format('create policy round2_session_gate on public.%I as restrictive for select to authenticated
      using (public.round2_is_organizer() or public.event_team_session()=''OK'')',relation);
  end loop;
end $$;

create or replace function public.hunt_resource_key(p_team uuid,p_position int) returns text
language sql stable security invoker set search_path='' as $$
 select c.resource_key
 from public.hunt_clues c
 join public.hunt_runs r on r.position=c.position
 cross join public.hunt_state h
 where h.status='LIVE' and (h.deadline_at is null or clock_timestamp()<h.deadline_at)
   and r.completed_at is null and r.team_id=p_team and c.position=p_position and c.position<=h.released_through
$$;
