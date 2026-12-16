-- Registered names are login aliases. The underlying Auth account stays stable when renamed.
create function public.event_registration_login(p_name text) returns text
language sql stable security definer set search_path='' as $$
  select u.email::text
  from public.event_registrations r join public.teams t on t.id=r.team_id
  join public.profiles p on p.team_id=t.id and p.role='TEAM'
  join auth.users u on u.id=p.id
  where t.archived_at is null and lower(t.name)=lower(trim(p_name))
    and u.raw_app_meta_data ? 'crisis_registration_name'
$$;
revoke all on function public.event_registration_login(text) from public,anon,authenticated;
grant execute on function public.event_registration_login(text) to service_role;

create function public.event_registration_check_name(p_name text) returns void
language plpgsql stable security definer set search_path='' as $$
begin
  if exists(select 1 from auth.users where lower(email)=lower(p_name)||'@teams.crisisroom.invalid') then
    raise exception 'This team name is reserved by an existing account' using errcode='23505';
  end if;
end $$;
revoke all on function public.event_registration_check_name(text) from public,anon,authenticated,service_role;

create function public.event_registration_check_insert() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform public.event_registration_check_name((select name from public.teams where id=new.team_id));
  return new;
end $$;
revoke all on function public.event_registration_check_insert() from public,anon,authenticated,service_role;
create trigger event_registration_check_insert before insert on public.event_registrations
for each row execute function public.event_registration_check_insert();

-- Use the same lock as the signup trigger and the Round 1 start action.
create function public.event_registration_manage(p_team uuid, p_action text, p_name text default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  team_name text;
  next_name text;
  account_id uuid;
  hunt_phase public.round_status;
begin
  if not public.round2_is_organizer() then
    raise exception 'Organizer access is required' using errcode='42501';
  end if;
  select status into hunt_phase from public.hunt_state where id=true for update;
  if hunt_phase is distinct from 'DRAFT' then
    raise exception 'Registration is closed' using errcode='PT409';
  end if;
  select t.name into team_name from public.event_registrations r join public.teams t on t.id=r.team_id
    where t.id=p_team and t.archived_at is null for update of t;
  if not found then raise exception 'Team registration was removed' using errcode='PT404'; end if;

  if p_action='rename' then
    next_name := trim(p_name);
    if next_name is null or length(next_name) not between 1 and 100 or next_name ~ '[[:cntrl:]@]' then
      raise exception 'Enter a valid team name without @' using errcode='22023';
    end if;
    if exists(select 1 from public.teams where id<>p_team and lower(name)=lower(next_name)) then
      raise exception 'This team name is already registered' using errcode='23505';
    end if;
    perform public.event_registration_check_name(next_name);
    update public.teams set name=next_name where id=p_team;
    update public.profiles set display_name=next_name where team_id=p_team and role='TEAM';
  elsif p_action='delete' then
    delete from auth.users where id in (select id from public.profiles where team_id=p_team and role='TEAM');
    delete from public.teams where id=p_team;
  elsif p_action='password' then
    select u.id into account_id from auth.users u join public.profiles p on p.id=u.id
      where p.team_id=p_team and p.role='TEAM' and u.raw_app_meta_data ? 'crisis_registration_name';
    if not found then raise exception 'Team sign-in account is missing' using errcode='PT404'; end if;
    return jsonb_build_object('accountId',account_id,'name',team_name);
  else
    raise exception 'Unknown registration action' using errcode='22023';
  end if;
  insert into public.audit_logs(actor_id,action,entity_type,entity_id)
    values(actor,'registration.'||p_action,'team',p_team);
  return jsonb_build_object('name',coalesce(next_name,team_name));
end $$;
revoke all on function public.event_registration_manage(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.event_registration_manage(uuid,text,text) to authenticated;
