-- Publish progress and the last solve time without exposing questions or answers.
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
   'questionCount',case when h.published or organiser then (select count(*) from hunt_clues) else null end,
   'teams',case when h.published or organiser then
     (select coalesce(jsonb_agg(to_jsonb(rows) order by rows.solved desc, rows."solveElapsedMs" nulls last, rows.name),'[]') from (
      select t.id,t.name,case when r.completed_at is not null then 'FINISHED' when r.team_id is not null then 'IN_PROGRESS' else 'WAITING' end as state,
      case when r.completed_at is not null then floor(extract(epoch from (r.completed_at-r.started_at))*1000) end as "elapsedMs",
      greatest(coalesce(r.position - case when r.completed_at is null then 1 else 0 end,0),0) as solved,
      floor(extract(epoch from (coalesce(r.completed_at,last_solve.solved_at)-r.started_at))*1000) as "solveElapsedMs",
      case when organiser then r.position end as position,
      case when organiser and r.started_at is not null then floor(extract(epoch from (coalesce(r.completed_at,h.ended_at,clock_timestamp())-r.started_at))*1000) end as "currentMs"
      from teams t left join hunt_runs r on r.team_id=t.id
      left join hunt_clue_times last_solve on last_solve.team_id=r.team_id and last_solve.position=r.position-1
      where t.archived_at is null or t.hunt_eliminated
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
