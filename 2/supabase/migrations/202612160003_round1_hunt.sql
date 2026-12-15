create table public.hunt_state (
 id boolean primary key default true check(id),
 status round_status not null default 'DRAFT' check(status in ('DRAFT','LIVE','ENDED')),
 published boolean not null default false
);
insert into hunt_state default values;
create table public.hunt_clues (
 position int primary key check(position>=1),
 question text not null check(length(trim(question))>0),
 answer text not null check(length(trim(answer))>0),
 resource_url text check(resource_url ~ '^https?://')
);
create table public.hunt_runs (
 team_id uuid primary key references teams(id),
 position int not null default 1,
 started_at timestamptz not null default clock_timestamp(),
 completed_at timestamptz
);
create table public.hunt_answers (
 team_id uuid not null references hunt_runs(team_id),
 submission_key uuid not null,
 position int not null,
 answer text not null,
 correct boolean not null,
 primary key(team_id,submission_key)
);
alter table hunt_state enable row level security;
alter table hunt_clues enable row level security;
alter table hunt_runs enable row level security;
alter table hunt_answers enable row level security;
revoke all on hunt_state,hunt_clues,hunt_runs,hunt_answers from public,anon,authenticated;
grant select,insert,update,delete on hunt_state,hunt_clues,hunt_runs,hunt_answers to service_role;

create function public.hunt_status() returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
 select jsonb_build_object('status',status,'published',published) from hunt_state
$$;

create function public.hunt_current() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid; h hunt_state; run hunt_runs; clue hunt_clues;
begin
 select team_id into t from profiles where id=auth.uid() and role='TEAM';
 if t is null then raise exception 'A team account is required'; end if;
 select * into h from hunt_state for share;
 if h.status<>'LIVE' then return jsonb_build_object('status',h.status); end if;
 insert into hunt_runs(team_id) values(t) on conflict do nothing;
 select * into run from hunt_runs where team_id=t;
 if run.completed_at is not null then
   return jsonb_build_object('status','FINISHED','elapsedMs',floor(extract(epoch from (run.completed_at-run.started_at))*1000));
 end if;
 select * into clue from hunt_clues where position=run.position;
 return jsonb_build_object('status','LIVE','position',run.position,'question',clue.question,'resourceUrl',clue.resource_url,'startedAt',run.started_at);
end $$;

create function public.hunt_submit(p_position int,p_answer text,p_key uuid) returns jsonb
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
 if h.status<>'LIVE' or run.completed_at is not null or run.position<>p_position then raise exception 'Only your current clue can be answered'; end if;
 select * into clue from hunt_clues where position=run.position;
 matched:=normalized=trim(regexp_replace(lower(clue.answer),'[[:space:]]+',' ','g'));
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

create function public.hunt_overview() returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare h hunt_state; organiser boolean;
begin
 select * into h from hunt_state;
 organiser:=round2_is_organizer();
 return jsonb_build_object('status',h.status,'published',h.published,
   'clueCount',case when organiser then (select count(*) from hunt_clues) else null end,
   'teams',case when h.published or organiser then
     (select coalesce(jsonb_agg(to_jsonb(rows) order by rows."elapsedMs" nulls last, rows.name),'[]') from (
      select t.id,t.name,case when r.completed_at is not null then 'FINISHED' when r.team_id is not null then 'IN_PROGRESS' else 'WAITING' end as state,
      case when r.completed_at is not null then floor(extract(epoch from (r.completed_at-r.started_at))*1000) end as "elapsedMs",
      case when organiser then r.position end as position,
      case when organiser and r.started_at is not null then floor(extract(epoch from (coalesce(r.completed_at,now())-r.started_at))*1000) end as "currentMs"
      from teams t left join hunt_runs r on r.team_id=t.id where t.archived_at is null
     ) rows) else '[]' end);
end $$;

create function public.hunt_admin(p_action text,p_clues jsonb default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare h hunt_state; r rounds;
begin
 if not round2_is_organizer() then raise exception 'forbidden'; end if;
 select * into h from hunt_state for update;
 if p_action='configure' and h.status='DRAFT' then
   if p_clues is null or jsonb_array_length(p_clues) not between 1 and 100 then raise exception 'Supply between 1 and 100 clues'; end if;
   delete from hunt_clues;
   insert into hunt_clues(position,question,answer,resource_url)
     select i,value->>'question',value->>'answer',nullif(value->>'resourceUrl','')
     from jsonb_array_elements(p_clues) with ordinality as clues(value,i);
 elsif p_action='start' and h.status='DRAFT' then
   select * into r from rounds order by created_at desc limit 1 for update;
   if r.status<>'DRAFT' then raise exception 'Round 2 has already started'; end if;
   if not exists(select 1 from hunt_clues) then raise exception 'Configure the clues first'; end if;
   update hunt_state set status='LIVE';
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

revoke execute on function hunt_status(),hunt_overview(),hunt_current(),hunt_submit(int,text,uuid),hunt_admin(text,jsonb) from public,anon,authenticated;
grant execute on function hunt_status(),hunt_overview() to anon,authenticated;
grant execute on function hunt_current(),hunt_submit(int,text,uuid),hunt_admin(text,jsonb) to authenticated;

-- Round 2 can rehearse independently while the hunt is a draft.
create function public.round2_hunt_gate() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
 if new.status='LIVE' and old.status='DRAFT' and exists(select 1 from hunt_state where status='LIVE') then
   raise exception 'End Round 1 before opening Round 2';
 end if;
 return new;
end $$;
create trigger round2_hunt_gate before update of status on rounds for each row execute function round2_hunt_gate();
