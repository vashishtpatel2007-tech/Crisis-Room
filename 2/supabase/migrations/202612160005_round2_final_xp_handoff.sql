create table public.round2_xp_snapshots (
 round_id uuid primary key references public.rounds(id),
 finalized_at timestamptz not null,
 finalized_by uuid references public.profiles(id) on delete set null,
 round3_requested_at timestamptz,
 round3_initialized_at timestamptz
);
create table public.round2_xp_snapshot_teams (
 round_id uuid not null references public.round2_xp_snapshots(round_id),
 team_id uuid not null references public.teams(id),
 name text not null,
 xp numeric not null check (xp >= 0 and xp = round(xp, 2)),
 primary key (round_id,team_id),
 unique (round_id,team_id,xp)
);
alter table public.round2_xp_snapshots enable row level security;
alter table public.round2_xp_snapshot_teams enable row level security;
revoke all on public.round2_xp_snapshots, public.round2_xp_snapshot_teams from public,anon,authenticated,service_role;
grant select on public.round2_xp_snapshots, public.round2_xp_snapshot_teams to service_role;

-- Earlier versions allowed one live event per database. Backfill only its most
-- recent ended round, because running team XP was not yet keyed by round.
insert into public.round2_xp_snapshots(round_id,finalized_at)
 select id,coalesce(ends_at,created_at) from public.rounds
 where status='ENDED' order by created_at desc limit 1;
insert into public.round2_xp_snapshot_teams(round_id,team_id,name,xp)
 select s.round_id,t.id,t.name,coalesce(x.total_xp,0)
 from public.round2_xp_snapshots s cross join public.teams t
 left join public.team_xp x on x.team_id=t.id where t.archived_at is null;

create function public.round2_freeze_xp() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if old.status<>'ENDED' and new.status='ENDED' then
   insert into public.round2_xp_snapshots(round_id,finalized_at,finalized_by,round3_requested_at)
     values(new.id,new.ends_at,auth.uid(),new.ends_at);
   insert into public.round2_xp_snapshot_teams(round_id,team_id,name,xp)
     select new.id,t.id,t.name,coalesce(x.total_xp,0)
     from public.teams t left join public.team_xp x on x.team_id=t.id
     where t.archived_at is null;
 end if;
 return new;
end $$;
revoke execute on function public.round2_freeze_xp() from public,anon,authenticated,service_role;
create trigger round2_freeze_xp after update of status on public.rounds
 for each row execute function public.round2_freeze_xp();

alter table crisis_round3.round_state
 add column xp_snapshot_id text,
 add column budget_rule text,
 add column closed_at timestamptz,
 add column xp_snapshot_uuid uuid generated always as (xp_snapshot_id::uuid) stored,
 add constraint round3_state_snapshot_fk foreign key (xp_snapshot_uuid) references public.round2_xp_snapshots(round_id);

alter table crisis_round3.teams
 add column xp_snapshot_id text,
 add column xp_snapshot_uuid uuid generated always as (xp_snapshot_id::uuid) stored,
 add column canonical_team_id uuid generated always as (case when xp_snapshot_id is not null then id::uuid end) stored,
 add constraint round3_team_snapshot_fk foreign key (xp_snapshot_uuid,canonical_team_id,round2_xp)
   references public.round2_xp_snapshot_teams(round_id,team_id,xp);

-- Copy the existing scoped participant response and use the frozen XP after close.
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
  'results',case
    when r.status='ENDED' then jsonb_build_object('totalXP',coalesce((select xp from round2_xp_snapshot_teams where round_id=r.id and team_id=p_team_id),0))
    when r.show_xp then jsonb_build_object('totalXP',coalesce((select total_xp from team_xp where team_id=p_team_id),0))
    else null end);
end $$;

create function public.event_progress() returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
   'huntStatus', h.status,
   'roundTwoStatus', r.status,
   'roundThreeReady', coalesce(s.round3_initialized_at is not null,false)
 )
 from public.hunt_state h
 left join lateral (select id,status from public.rounds order by created_at desc limit 1) r on true
 left join public.round2_xp_snapshots s on s.round_id=r.id
 where h.id=true
$$;
revoke execute on function public.event_progress() from public,anon,authenticated,service_role;
grant execute on function public.event_progress() to anon,authenticated;
