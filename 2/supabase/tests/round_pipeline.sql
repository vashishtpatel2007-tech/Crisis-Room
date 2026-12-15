insert into auth.users(id) values ('10000000-0000-4000-8000-000000000001'),('10000000-0000-4000-8000-000000000002');
insert into profiles(id,role,display_name) values ('10000000-0000-4000-8000-000000000001','ORGANIZER','Host');
insert into domains(id,name) values ('20000000-0000-4000-8000-000000000001','Finance'),('20000000-0000-4000-8000-000000000002','Logistics');
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
select round2_save_team('Atlas','20000000-0000-4000-8000-000000000001','Background','Update','Case');
select round2_save_team('Beacon','20000000-0000-4000-8000-000000000002','Background','Update','Case');
reset role;
do $$
declare atlas uuid;
begin
 select id into atlas from teams where name='Atlas';
 insert into auth.users(id,raw_app_meta_data)
  values('10000000-0000-4000-8000-000000000003',jsonb_build_object('crisis_team_id',atlas,'crisis_organizer_id','10000000-0000-4000-8000-000000000001'));
 if not exists(select 1 from team_members where user_id='10000000-0000-4000-8000-000000000003' and team_id=atlas)
   or not exists(select 1 from profiles where id='10000000-0000-4000-8000-000000000003' and role='TEAM' and team_id=atlas) then
  raise exception 'Organizer account provisioning missed team membership';
 end if;
 insert into auth.users(id,raw_user_meta_data)
  values('10000000-0000-4000-8000-000000000004',jsonb_build_object('crisis_team_id',atlas,'crisis_organizer_id','10000000-0000-4000-8000-000000000001'));
 if exists(select 1 from profiles where id='10000000-0000-4000-8000-000000000004') then
  raise exception 'Untrusted metadata provisioned a team account';
 end if;
end $$;
set role authenticated;

select hunt_admin('configure','[{"question":"First clue","answer":"First answer","resourceKey":"clues/first challenge.zip"},{"question":"Final clue","answer":"Final answer","resourceKey":"clues/second.zip"}]');
select hunt_admin('start');
do $$
begin
 begin
  perform organizer_round_action('start',auth.uid());
  raise exception 'Round 2 started before the hunt ended';
 exception when others then
  if sqlerrm<>'End Round 1 before opening Round 2' then raise; end if;
 end;
end $$;
reset role;
insert into profiles(id,role,display_name,team_id) select '10000000-0000-4000-8000-000000000002','TEAM','Atlas',id from teams where name='Atlas';
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',false);
do $$
begin
 if hunt_current()->>'question'<>'First clue' or hunt_current() ? 'answer'
     or not (hunt_current()->>'hasPrivateResource')::boolean
     or hunt_current()::text like '%first challenge.zip%' then raise exception 'Invalid first clue'; end if;
 if (hunt_submit(1,'wrong','40000000-0000-4000-8000-000000000001')->>'correct')::boolean then raise exception 'Wrong answer advanced'; end if;
 if has_function_privilege('authenticated','hunt_resource_key(uuid,int)','EXECUTE') then raise exception 'Raw key lookup exposed'; end if;
end $$;
reset role;
do $$
begin
 if (select public from storage.buckets where id='crisis-round1-resources') then raise exception 'Hunt bucket exposed'; end if;
end $$;
set role service_role;
do $$
declare t uuid;
begin
 select id into t from teams where name='Atlas';
 if hunt_resource_key(t,1) is distinct from 'clues/first challenge.zip' then raise exception 'Current clue download unavailable'; end if;
 if hunt_resource_key(t,2) is not null then raise exception 'Future clue resource served'; end if;
end $$;
reset role;
set role authenticated;
do $$begin
 if not (hunt_submit(1,'  FIRST   ANSWER  ','40000000-0000-4000-8000-000000000002')->>'correct')::boolean then raise exception 'Correct answer rejected'; end if;
 if hunt_current()->>'question'<>'Final clue' then raise exception 'Second clue did not unlock'; end if;
end $$;
reset role;
set role service_role;
do $$
declare t uuid;
begin
 select id into t from teams where name='Atlas';
 if hunt_resource_key(t,1) is not null then raise exception 'Stale clue resource served'; end if;
 if hunt_resource_key(t,2) is distinct from 'clues/second.zip' then raise exception 'Second clue resource unavailable'; end if;
end $$;
reset role;
set role authenticated;
select hunt_submit(2,'final answer','40000000-0000-4000-8000-000000000003');
do $$begin
 if hunt_current()->>'status'<>'FINISHED' then raise exception 'Hunt did not finish'; end if;
end$$;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
select hunt_admin('end');
select organizer_create_question('Cash crunch','Which costs will you cut first?','domain:20000000-0000-4000-8000-000000000001',auth.uid());
reset role;
do $$begin if (select count(*) from questions)<>1 then raise exception 'Domain isolation failed'; end if; end$$;
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',false);
select submit_team_answer(team_id,id,'Cut discretionary spend first.','30000000-0000-4000-8000-000000000001') from questions;
select submit_team_answer(team_id,id,'Cut discretionary spend first.','30000000-0000-4000-8000-000000000001') from questions;
reset role;
set role service_role;
select round2_claim_answer(id) as claim from answers \gset
do $$begin
 if (select round2_claim_answer(id) from answers) is not null then raise exception 'Duplicate claim'; end if;
end$$;
select round2_finish_answer(id,:'claim','{"creativity":8,"accuracy":8,"conciseness":9,"weights":{"creativity":0.3333,"accuracy":0.3333,"conciseness":0.3334},"xp":8.33,"reasoning":{},"mistakes":[]}','{"title":"Supplier risk","question":"How will you keep suppliers on side?"}') from answers;
do $$begin if cardinality(round2_release(null,false))<>0 then raise exception 'Released early'; end if; end$$;
reset role;
set role authenticated;
do $$begin if (select count(*) from questions)<>1 then raise exception 'Unreleased content visible'; end if; end$$;
reset role;
set role service_role;
do $$begin if cardinality(round2_release('20000000-0000-4000-8000-000000000001',true))<>1 then raise exception 'Push failed'; end if; end$$;
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
select organizer_round_action('end',auth.uid());
select hunt_admin('publish');
reset role;
set role anon;
do $$begin
 if not (hunt_overview()->>'published')::boolean then raise exception 'Public board did not publish'; end if;
 if (hunt_overview()->'teams'->0->>'state')<>'FINISHED' then raise exception 'Finishers did not rank first'; end if;
end$$;
reset role;
do $$begin if (select total_xp from team_xp)<>8.33 then raise exception 'Wrong XP'; end if; end$$;

do $$
declare snapshot uuid;
begin
 select round_id into snapshot from round2_xp_snapshots;
 if (select count(*) from round2_xp_snapshot_teams where round_id=snapshot)<>2 then raise exception 'Snapshot missed a roster team'; end if;
 if (select xp from round2_xp_snapshot_teams where round_id=snapshot and name='Beacon')<>0 then raise exception 'Snapshot missed zero XP'; end if;
 update team_xp set total_xp=9 where team_id=(select id from teams where name='Atlas');
 if (select xp from round2_xp_snapshot_teams where round_id=snapshot and name='Atlas')<>8.33 then raise exception 'Snapshot changed with running XP'; end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',false);
do $$
begin
 if (team_current_state((select team_id from profiles where id=auth.uid()))->'results'->>'totalXP')::numeric<>8.33 then
  raise exception 'Team dashboard did not use frozen XP';
 end if;
 if has_table_privilege('authenticated','round2_xp_snapshot_teams','SELECT') then
  raise exception 'Raw snapshot exposed to teams';
 end if;
end $$;
reset role;
