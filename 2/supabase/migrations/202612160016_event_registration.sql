create table public.event_registrations (
  position bigint generated always as identity primary key,
  team_id uuid not null unique references public.teams(id) on delete cascade
);
alter table public.event_registrations enable row level security;
revoke all on public.event_registrations from public,anon,authenticated,service_role;

create function public.event_registration_status() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.round2_is_organizer() then raise exception 'forbidden'; end if;
  return jsonb_build_object(
    'open', (select status='DRAFT' from public.hunt_state where id=true),
    'teams', (select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'name', t.name, 'position', r.position
    ) order by r.position), '[]'::jsonb)
      from public.event_registrations r join public.teams t on t.id=r.team_id
      where t.archived_at is null)
  );
end $$;
revoke execute on function public.event_registration_status() from public,anon,authenticated,service_role;
grant execute on function public.event_registration_status() to authenticated;

-- A single Auth insert creates the team, profile, membership and queue entry.
create or replace function public.crisis_attach_team_account() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  requested_team uuid;
  actor uuid;
  team_name text;
  registration_name text;
  hunt_phase public.round_status;
begin
  registration_name := new.raw_app_meta_data->>'crisis_registration_name';
  if registration_name is null and new.raw_app_meta_data->>'crisis_team_id' is null then return new; end if;
  actor := (new.raw_app_meta_data->>'crisis_organizer_id')::uuid;
  if not exists(select 1 from public.profiles where id=actor and role='ORGANIZER') then
    raise exception 'An organizer must provision a Crisis Room account';
  end if;
  if registration_name is not null then
    select status into hunt_phase from public.hunt_state where id=true for update;
    if hunt_phase is distinct from 'DRAFT' then raise exception 'Registration is closed'; end if;
    team_name := trim(registration_name);
    if length(team_name) not between 1 and 100 or team_name ~ '[[:cntrl:]@]' then
      raise exception 'Invalid team name';
    end if;
    if exists(select 1 from public.teams where lower(name)=lower(team_name)) then
      raise exception 'This team name is already registered' using errcode='23505';
    end if;
    insert into public.teams(name) values(team_name) returning id into requested_team;
    insert into public.event_registrations(team_id) values(requested_team);
  else
    requested_team := (new.raw_app_meta_data->>'crisis_team_id')::uuid;
    select name into team_name from public.teams where id=requested_team and archived_at is null for share;
    if not found then raise exception 'The Crisis Room team is unavailable'; end if;
  end if;

  insert into public.profiles(id,role,team_id,display_name) values(new.id,'TEAM',requested_team,team_name);
  insert into public.team_members(team_id,user_id) values(requested_team,new.id);
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,details)
    values(actor,'team.account_created','team',requested_team,jsonb_build_object('userId',new.id));
  return new;
end $$;

create or replace function public.round2_save_team(p_name text,p_domain uuid,p_background text,p_updates text,p_case text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid; hunt hunt_state;
begin
 if not round2_is_organizer() then raise exception 'forbidden'; end if;
 select * into hunt from hunt_state for share;
 perform 1 from rounds order by created_at desc limit 1 for update;
 if not exists(select 1 from rounds where status='DRAFT') then
   raise exception 'Team domains are fixed once Round 2 starts';
 end if;
 if length(trim(p_name)) not between 1 and 100 or not exists(select 1 from domains where id=p_domain and archived_at is null) then
   raise exception 'Choose a valid team name and domain';
 end if;
 select id into t from teams where lower(name)=lower(trim(p_name)) and archived_at is null order by id limit 1;
 if found then
   update teams set domain_id=p_domain where id=t;
 elsif hunt.status='DRAFT' then
   insert into teams(name,domain_id) values(trim(p_name),p_domain)
   on conflict(name) do update set domain_id=excluded.domain_id returning id into t;
 else
   raise exception 'The roster is fixed once the event starts';
 end if;
 insert into business_contexts(team_id,background,updates,case_studies)
  values(t,p_background,to_jsonb(regexp_split_to_array(p_updates,E'\n')),jsonb_build_array(p_case))
  on conflict(team_id) do update set background=excluded.background,updates=excluded.updates,case_studies=excluded.case_studies,updated_at=now();
end $$;
