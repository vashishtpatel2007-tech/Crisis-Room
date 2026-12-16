create table public.hunt_clue_times (
 team_id uuid not null references public.hunt_runs(team_id) on delete cascade,
 position int not null check (position>=1),
 opened_at timestamptz,
 solved_at timestamptz,
 primary key (team_id,position),
 check (solved_at is null or opened_at is null or solved_at>=opened_at)
);
alter table public.hunt_clue_times enable row level security;
revoke all on public.hunt_clue_times from public,anon,authenticated,service_role;

create function public.hunt_record_clue_solved() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 insert into public.hunt_clue_times(team_id,position,solved_at)
 values(new.team_id,new.position,clock_timestamp())
 on conflict (team_id,position) do update
   set solved_at=coalesce(hunt_clue_times.solved_at,excluded.solved_at);
 return new;
end $$;
revoke all on function public.hunt_record_clue_solved() from public,anon,authenticated,service_role;
create trigger hunt_clue_solved after insert on public.hunt_answers
 for each row when (new.correct) execute function public.hunt_record_clue_solved();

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
 insert into public.hunt_clue_times(team_id,position,opened_at)
 values(t,run.position,clock_timestamp()) on conflict (team_id,position) do nothing;
 select * into clue from hunt_clues where position=run.position;
 return jsonb_build_object('status','LIVE','position',run.position,'title',clue.title,'total',(select count(*) from hunt_clues),'question',clue.question,'resourceUrl',clue.resource_url,'hasPrivateResource',clue.resource_key is not null,'startedAt',run.started_at);
end $$;

create or replace function public.hunt_overview() returns jsonb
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
     where t.archived_at is null
   ) end) - (case when organiser then '' else 'teamProgress' end);
end $$;

