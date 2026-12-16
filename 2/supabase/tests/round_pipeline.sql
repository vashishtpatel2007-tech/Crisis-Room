insert into auth.users(id) values ('10000000-0000-4000-8000-000000000001'),('10000000-0000-4000-8000-000000000002');
insert into profiles(id,role,display_name) values ('10000000-0000-4000-8000-000000000001','ORGANIZER','Host');
insert into domains(id,name) values ('20000000-0000-4000-8000-000000000001','Finance'),('20000000-0000-4000-8000-000000000002','Logistics');
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
select round2_save_team('Atlas','20000000-0000-4000-8000-000000000001','Background','Update','Case');
select round2_save_team('Beacon','20000000-0000-4000-8000-000000000002','Background','Update','Case');
select round2_save_team('Cedar','20000000-0000-4000-8000-000000000002','Background','Update','Case');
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
insert into auth.users(id,raw_app_meta_data)
select '10000000-0000-4000-8000-000000000005',jsonb_build_object('crisis_team_id',id,'crisis_organizer_id','10000000-0000-4000-8000-000000000001')
from teams where name='Beacon';
set role authenticated;

select hunt_admin('configure','[{"title":"Blackout opening","question":"First clue","answer":"First answer","alternateAnswers":["First alternate"],"resourceKey":"clues/first challenge.zip"},{"question":"Final clue","answer":"Final answer","resourceKey":"clues/second.zip"}]');
select hunt_admin('start','{"durationSeconds":600}');
select hunt_admin('hint','{"position":1,"message":"Opening hint"}');
select hunt_admin('hint','{"position":2,"message":"Follow-up hint"}');
do $$
begin
 begin
  perform organizer_round_action('start',auth.uid());
  raise exception 'Round 2 started before the hunt ended';
 exception when others then
  if sqlerrm<>'Select the advancing teams from Round 1 before opening Round 2' then raise; end if;
 end;
end $$;
reset role;
insert into profiles(id,role,display_name,team_id) select '10000000-0000-4000-8000-000000000002','TEAM','Atlas',id from teams where name='Atlas';
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',false);
do $$
begin
 begin
   perform hunt_admin('editor');
   raise exception 'Team could read the organizer clue editor';
 exception when others then
   if sqlerrm<>'forbidden' then raise; end if;
 end;
 begin
   perform hunt_admin('hint','{"position":1,"message":"unauthorized"}');
   raise exception 'Team could send a hint';
 exception when others then
   if sqlerrm<>'forbidden' then raise; end if;
 end;
end $$;
do $$ begin
 if hunt_current()->>'question'<>'First clue' or hunt_current()->>'title'<>'Blackout opening'
     or (hunt_current()->>'total')::int<>2 or hunt_current() ? 'answer'
     or not (hunt_current()->>'hasPrivateResource')::boolean
     or hunt_current()::text like '%first challenge.zip%' then raise exception 'Invalid first clue'; end if;
 if hunt_current()->'hints'->0->>'message' is distinct from 'Opening hint'
      or hunt_current()::text like '%Follow-up hint%' then raise exception 'Wrong question hint served'; end if;
 begin
   perform hunt_submit(2,'final answer','40000000-0000-4000-8000-000000000003');
   raise exception 'Team skipped Q1';
 exception when others then
   if sqlerrm<>'Only your current clue can be answered' then raise; end if;
 end;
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
 if not (hunt_submit(1,'  FIRST   ALTERNATE  ','40000000-0000-4000-8000-000000000002')->>'correct')::boolean then raise exception 'Correct answer rejected'; end if;
 if hunt_current()->>'question' is distinct from 'Final clue'
   or hunt_current()->'hints'->0->>'message' is distinct from 'Follow-up hint'
   or hunt_current()::text like '%Opening hint%' then raise exception 'Q2 did not unlock with its own hint'; end if;
end $$;
reset role;
set role service_role;
do $$
declare t uuid;
begin
 select id into t from teams where name='Atlas';
 if hunt_resource_key(t,1) is not null then raise exception 'Stale clue resource served'; end if;
 if hunt_resource_key(t,2) is distinct from 'clues/second.zip' then raise exception 'Q2 resource did not unlock'; end if;
end $$;
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',false);
select hunt_submit(2,'final answer','40000000-0000-4000-8000-000000000003');
do $$begin
 if hunt_current()->>'status'<>'FINISHED' then raise exception 'Hunt did not finish'; end if;
end$$;
do $$ begin
 if hunt_overview() ? 'teamProgress' then raise exception 'Team sees organizer timing data'; end if;
end $$;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
do $$
declare atlas jsonb;
begin
 select item into atlas from jsonb_array_elements(hunt_overview()->'teamProgress') item where item->>'name'='Atlas';
 if atlas->>'status' is distinct from 'FINISHED'
   or jsonb_array_length(atlas->'completed') is distinct from 2
   or exists(select 1 from jsonb_array_elements(atlas->'completed') step
             where (step->>'elapsedMs') is null or (step->>'elapsedMs')::numeric<0) then
   raise exception 'Per-clue timing was not recorded';
 end if;
end $$;
select hunt_admin('end');
do $$ begin
 if (select status from rounds order by created_at desc limit 1)<>'DRAFT' then raise exception 'Cutoff opened Round 2'; end if;
end $$;
select hunt_admin('proceed',jsonb_build_object('teamIds',(select jsonb_agg(id) from teams where name in ('Atlas','Beacon'))));
reset role;
insert into auth.sessions(id,user_id) values('50000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002');
set role authenticated;
select round2_save_team('Atlas','20000000-0000-4000-8000-000000000001','Background','Update','Case');
-- Rehearse scheduling and cancellation without changing the fixture for the rest of the round.
begin;
select round2_schedule_opening('Scheduled crisis','Which costs will you cut first?','domain:20000000-0000-4000-8000-000000000001',now()+interval '30 minutes');
do $$ declare queued jsonb := admin_round_overview()->'questionQueue'; begin
 if jsonb_array_length(queued)<>1 or queued->0->>'team' is distinct from 'Atlas'
 then raise exception 'Opening was not scheduled for the intended domain'; end if;
 perform round2_cancel_scheduled_question((queued->0->>'id')::uuid);
 if jsonb_array_length(admin_round_overview()->'questionQueue')<>0
 then raise exception 'Cancelled opening remained queued'; end if;
 perform organizer_create_question('Replacement opening','Which suppliers will you prioritize?','domain:20000000-0000-4000-8000-000000000001',auth.uid());
end $$;
rollback;
select round2_save_scoped_prompts('DOMAIN','20000000-0000-4000-8000-000000000001','Explore the supply chain','','Use the team history');
select organizer_create_question('Cash crunch','Which costs will you cut first?','domain:20000000-0000-4000-8000-000000000001',auth.uid());
do $$ begin
  begin
    perform round2_save_team('Atlas','20000000-0000-4000-8000-000000000002','Background','Update','Case');
    raise exception 'Domain changed after a crisis was triggered';
  exception when others then
    if sqlerrm<>'Team domains are fixed after the first crisis or when Round 2 ends' then raise; end if;
  end;
end $$;
reset role;
do $$begin if (select count(*) from questions)<>1 then raise exception 'Domain isolation failed'; end if; end$$;
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',false);
do $$ begin
 if event_team_session()<>'SIGN_IN_AGAIN' or (select count(*) from questions)<>0 then
   raise exception 'Old Round 1 session could read private questions';
 end if;
end $$;
select set_config('request.jwt.claims','{"session_id":"50000000-0000-4000-8000-000000000001"}',false);
select submit_team_answer(team_id,id,'Cut discretionary spend first.','30000000-0000-4000-8000-000000000001') from questions;
select submit_team_answer(team_id,id,'Cut discretionary spend first.','30000000-0000-4000-8000-000000000001') from questions;
do $$begin
 begin
  perform admin_round_overview();
  raise exception 'Team was able to read organizer evaluations';
 exception when others then
  if sqlerrm<>'forbidden' then raise; end if;
 end;
end$$;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
do $$
declare evaluations jsonb := admin_round_overview()->'evaluations';
begin
 if jsonb_array_length(evaluations)<>1 or evaluations->0->>'team' is distinct from 'Atlas'
   or evaluations->0->>'status' is distinct from 'PENDING' then raise exception 'Pending evaluation missing'; end if;
 begin
  perform organizer_round_action('end',auth.uid());
  raise exception 'Round 2 ended with a pending evaluation';
 exception when others then
  if sqlerrm<>'Resolve pending or failed evaluations before ending Round 2' then raise; end if;
 end;
end$$;
reset role;
set role service_role;
do $$ begin
 if not exists(select 1 from round2_evaluation_inputs i,jsonb_array_elements(i.settings->'prompts') p
   where p->>'scope'='DOMAIN' and p->>'difficulty_instructions'='Use the team history')
 then raise exception 'Scoped difficulty instructions were not pinned'; end if;
end $$;
select round2_claim_answer(id) as claim from answers \gset
do $$begin
 if (select round2_claim_answer(id) from answers) is not null then raise exception 'Duplicate claim'; end if;
end$$;
select round2_finish_answer(id,:'claim','{"creativity":8,"accuracy":8,"conciseness":9,"weights":{"creativity":0.3333,"accuracy":0.3333,"conciseness":0.3334},"xp":8.33,"reasoning":{},"mistakes":[]}','{"title":"Supplier risk","question":"How will you keep suppliers on side?"}') from answers;
do $$begin if cardinality(round2_release(null,false))<>0 then raise exception 'Released early'; end if; end$$;
reset role;
-- Lowering the question limit during play must also govern questions already in the queue.
begin;
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',true);
select round2_save_settings(2,1,true,'{"creativity":0.5,"accuracy":0.3,"conciseness":0.2}','','');
reset role;
set role service_role;
do $$begin
 if cardinality(round2_release('20000000-0000-4000-8000-000000000001',true))<>0 then
   raise exception 'Forced release exceeded the updated question limit';
 end if;
end$$;
rollback;

set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',false);
do $$begin if (select count(*) from questions)<>1 then raise exception 'Unreleased content visible'; end if; end$$;
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
select round2_save_settings(2,3,true,'{"creativity":0.5,"accuracy":0.3,"conciseness":0.2}','Ask about tradeoffs','Score the response');
reset role;
do $$begin
 if not exists(select 1 from questions q join answers a on a.question_id=q.parent_question_id
    where q.status='SCHEDULED' and q.scheduled_for=a.submitted_at+interval '2 minutes')
 then raise exception 'Updated reveal interval did not reschedule the follow-up'; end if;
 update questions set scheduled_for=clock_timestamp()-interval '1 second' where status='SCHEDULED';
end$$;
set role service_role;
do $$begin if cardinality(round2_release(null,false))<>1 then raise exception 'Due question did not release automatically'; end if; end$$;
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
select organizer_round_action('end',auth.uid());
do $$
declare evaluation jsonb := admin_round_overview()->'evaluations'->0;
begin
 if evaluation->>'status' is distinct from 'COMPLETE' or (evaluation->'score'->>'xp')::numeric is distinct from 8.33
   or (evaluation->'score'->>'conciseness')::numeric is distinct from 9 then raise exception 'Organizer score missing'; end if;
end$$;
do $$begin
 if (select standings_published from rounds order by created_at desc limit 1) then raise exception 'Round 2 published unexpectedly'; end if;
 perform round2_publish_standings(true);
 if not (select standings_published from rounds order by created_at desc limit 1) then raise exception 'Round 2 publication did not persist'; end if;
end$$;
select hunt_admin('publish');
reset role;
set role anon;
select set_config('request.jwt.claim.sub','',false);
do $$begin
 if not (hunt_overview()->>'published')::boolean then raise exception 'Public board did not publish'; end if;
 if (hunt_overview()->'teams'->0->>'state')<>'FINISHED' then raise exception 'Finishers did not rank first'; end if;
 if (hunt_overview()->'teams'->0->>'solved')::int<>2 or (hunt_overview()->>'questionCount')::int<>2
    or hunt_overview()->'teams'->0->>'solveElapsedMs' is null
    or hunt_overview()->'teams'->0->>'position' is not null then
   raise exception 'Public standings did not expose only aggregate progress and elapsed time';
 end if;
 if jsonb_array_length(hunt_overview()->'teams')<>3 then raise exception 'Elimination erased Round 1 standings'; end if;
end$$;
reset role;
do $$begin if (select total_xp from team_xp)<>8.33 then raise exception 'Wrong XP'; end if; end$$;

do $$
declare snapshot uuid;
begin
 select round_id into snapshot from round2_xp_snapshots;
 if (select count(*) from round2_xp_snapshot_teams where round_id=snapshot)<>2 then raise exception 'Snapshot did not restrict the roster to advancing teams'; end if;
 if exists(select 1 from round2_xp_snapshot_teams where round_id=snapshot and name='Cedar') then raise exception 'Eliminated team received a wallet'; end if;
 if (select xp from round2_xp_snapshot_teams where round_id=snapshot and name='Beacon')<>0 then raise exception 'Snapshot missed zero XP'; end if;
 update team_xp set total_xp=20 where team_id=(select id from teams where name='Atlas');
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

set role crisis_round3_runtime;
do $$
begin
 if (select count(*) from public.round2_xp_snapshot_teams)<>2 then
  raise exception 'Round 3 runtime cannot read the frozen roster';
 end if;
 if has_column_privilege(current_user,'public.round2_xp_snapshot_teams','xp','UPDATE')
   or has_column_privilege(current_user,'public.round2_xp_snapshots','finalized_at','UPDATE')
   or has_table_privilege(current_user,'crisis_round3.teams','DELETE')
   or has_table_privilege(current_user,'public.hunt_clues','SELECT') then
  raise exception 'Round 3 runtime role has privileges beyond the investment workflow';
 end if;
end $$;
reset role;
