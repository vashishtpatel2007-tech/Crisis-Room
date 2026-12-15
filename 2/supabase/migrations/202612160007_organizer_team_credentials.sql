-- Only accounts created with privileged app metadata enter this provisioning path.
-- The Auth insert and the team's event profile commit together.
create function public.crisis_attach_team_account() returns trigger
language plpgsql security definer set search_path='' as $$
declare
 requested_team uuid;
 actor uuid;
 team_name text;
begin
 if new.raw_app_meta_data->>'crisis_team_id' is null then return new; end if;
 requested_team := (new.raw_app_meta_data->>'crisis_team_id')::uuid;
 actor := (new.raw_app_meta_data->>'crisis_organizer_id')::uuid;
 if not exists(select 1 from public.profiles where id=actor and role='ORGANIZER') then
   raise exception 'An organizer must provision a Crisis Room account';
 end if;
 select name into team_name from public.teams where id=requested_team and archived_at is null for share;
 if not found then raise exception 'The Crisis Room team is unavailable'; end if;

 insert into public.profiles(id,role,team_id,display_name)
  values(new.id,'TEAM',requested_team,team_name);
 insert into public.team_members(team_id,user_id) values(requested_team,new.id);
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,details)
  values(actor,'team.account_created','team',requested_team,jsonb_build_object('userId',new.id));
 return new;
end $$;
revoke execute on function public.crisis_attach_team_account() from public,anon,authenticated,service_role;
create trigger attach_crisis_team_account after insert on auth.users
 for each row execute function public.crisis_attach_team_account();
