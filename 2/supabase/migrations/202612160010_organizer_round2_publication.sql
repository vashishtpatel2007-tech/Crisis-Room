alter table public.rounds add column standings_published boolean not null default false;

create function public.round2_publish_standings(p_published boolean) returns void
language plpgsql security definer set search_path='' as $$
declare active_round uuid;
begin
 if not public.round2_is_organizer() then raise exception 'forbidden'; end if;
 update public.rounds set standings_published=p_published
 where id=(select id from public.rounds order by created_at desc limit 1)
 returning id into active_round;
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,details)
 values(auth.uid(),'round2.standings.published','round',active_round,jsonb_build_object('published',p_published));
end $$;
revoke execute on function public.round2_publish_standings(boolean) from public,anon,authenticated,service_role;
grant execute on function public.round2_publish_standings(boolean) to authenticated;

alter table crisis_round3.round_state add column configured_coins_per_xp bigint
 check (configured_coins_per_xp between 1 and 1000000000000);

create or replace function public.round2_hunt_gate() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
 if new.status='LIVE' and old.status='DRAFT' and not exists(select 1 from hunt_state where status='ENDED') then
   raise exception 'End Round 1 before opening Round 2';
 end if;
 return new;
end $$;

create or replace function public.round2_save_team(p_name text,p_domain uuid,p_background text,p_updates text,p_case text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid; hunt hunt_state;
begin
 if not round2_is_organizer() then raise exception 'forbidden'; end if;
 select * into hunt from hunt_state for share;
 perform 1 from rounds order by created_at desc limit 1 for update;
 if hunt.status<>'DRAFT' or not exists(select 1 from rounds where status='DRAFT') then
   raise exception 'The roster is fixed once the event starts';
 end if;
 if length(trim(p_name)) not between 1 and 100 or not exists(select 1 from domains where id=p_domain and archived_at is null) then
   raise exception 'Choose a valid team name and domain';
 end if;
 insert into teams(name,domain_id) values(trim(p_name),p_domain)
  on conflict(name) do update set domain_id=excluded.domain_id returning id into t;
 insert into business_contexts(team_id,background,updates,case_studies)
  values(t,p_background,to_jsonb(regexp_split_to_array(p_updates,E'\\n')),jsonb_build_array(p_case))
  on conflict(team_id) do update set background=excluded.background,updates=excluded.updates,case_studies=excluded.case_studies,updated_at=now();
end $$;
