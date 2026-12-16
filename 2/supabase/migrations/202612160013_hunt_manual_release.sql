alter table public.hunt_state add column released_through int not null default 0
 check (released_through between 0 and 100);

-- Preserve visibility for rounds that were already started before manual release.
update public.hunt_state set released_through=(select count(*) from public.hunt_clues)
where status<>'DRAFT';

create or replace function public.hunt_current() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid; h hunt_state; run hunt_runs; clue hunt_clues;
begin
 select team_id into t from profiles where id=auth.uid() and role='TEAM';
 if t is null then raise exception 'A team account is required'; end if;
 select * into h from hunt_state for share;
 if h.status<>'LIVE' then return jsonb_build_object('status',h.status); end if;
 if h.released_through=0 then return jsonb_build_object('status','WAITING'); end if;
 insert into hunt_runs(team_id) values(t) on conflict do nothing;
 select * into run from hunt_runs where team_id=t;
 if run.completed_at is not null then
   return jsonb_build_object('status','FINISHED','elapsedMs',floor(extract(epoch from (run.completed_at-run.started_at))*1000));
 end if;
 if run.position>h.released_through then
   return jsonb_build_object('status','WAITING','position',run.position,'startedAt',run.started_at);
 end if;
 select * into clue from hunt_clues where position=run.position;
 return jsonb_build_object('status','LIVE','position',run.position,'title',clue.title,'total',(select count(*) from hunt_clues),'question',clue.question,'resourceUrl',clue.resource_url,'hasPrivateResource',clue.resource_key is not null,'startedAt',run.started_at);
end $$;

create or replace function public.hunt_submit(p_position int,p_answer text,p_key uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid; h hunt_state; run hunt_runs; clue hunt_clues; prior hunt_answers; normalized text; matched boolean;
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
     update hunt_runs set completed_at=clock_timestamp() where team_id=t;
   end if;
 end if;
 return jsonb_build_object('correct',matched);
end $$;

create or replace function public.hunt_admin(p_action text,p_clues jsonb default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare h hunt_state; r rounds; requested int;
begin
 if not round2_is_organizer() then raise exception 'forbidden'; end if;
 if p_action='editor' then
   return (select jsonb_build_object('releasedThrough',state_row.released_through,'clues',coalesce((
     select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
       'question',c.question,'answer',c.answer,'title',c.title,'resourceUrl',c.resource_url,
       'resourceKey',c.resource_key,'alternateAnswers',c.alternate_answers)) order by c.position)
     from public.hunt_clues c), '[]'::jsonb))
     from public.hunt_state as state_row);
 end if;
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
   update hunt_state set status='LIVE',released_through=0;
 elsif p_action ~ '^send:[1-9][0-9]{0,2}$' and h.status='LIVE' then
   requested:=split_part(p_action,':',2)::int;
   if not exists(select 1 from hunt_clues where position=requested) then raise exception 'Clue does not exist'; end if;
   if requested>h.released_through+1 then raise exception 'Send clues in order'; end if;
   if requested=h.released_through+1 then
     update hunt_state set released_through=requested;
   end if;
 elsif p_action='end' and h.status='LIVE' then
   update hunt_state set status='ENDED';
   update rounds set status='LIVE',starts_at=now() where id=(select id from rounds order by created_at desc limit 1) and status='DRAFT';
 elsif p_action in ('publish','hide') then
   update hunt_state set published=p_action='publish';
 else
   raise exception 'Hunt state does not allow %',p_action;
 end if;
 return hunt_status();
end $$;


create or replace function public.hunt_resource_key(p_team uuid,p_position int) returns text
language sql stable security invoker set search_path='' as $$
 select c.resource_key
 from public.hunt_clues c
 join public.hunt_runs r on r.position=c.position
 cross join public.hunt_state h
 where h.status='LIVE' and r.completed_at is null and r.team_id=p_team and c.position=p_position and c.position<=h.released_through
$$;
