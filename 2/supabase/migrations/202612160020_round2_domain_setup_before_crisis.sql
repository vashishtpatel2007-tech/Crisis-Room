create or replace function public.round2_save_team(p_name text,p_domain uuid,p_background text,p_updates text,p_case text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid; hunt hunt_state; active_round rounds;
begin
 if not round2_is_organizer() then raise exception 'forbidden'; end if;
 select * into hunt from hunt_state for share;
 select * into active_round from rounds order by created_at desc limit 1 for update;
 if active_round.id is null or active_round.status='ENDED'
   or exists(select 1 from questions where round_id=active_round.id) then
   raise exception 'Team domains are fixed after the first crisis or when Round 2 ends';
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
