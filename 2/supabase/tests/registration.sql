begin;
insert into auth.users(id) values ('10000000-0000-4000-8000-000000000001');
insert into profiles(id,role,display_name) values ('10000000-0000-4000-8000-000000000001','ORGANIZER','Host');
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',true);

insert into auth.users(id,raw_app_meta_data) values
('10000000-0000-4000-8000-000000000002','{"crisis_registration_name":"Zone Three","crisis_organizer_id":"10000000-0000-4000-8000-000000000001"}'),
('10000000-0000-4000-8000-000000000003','{"crisis_registration_name":"Alpha Five","crisis_organizer_id":"10000000-0000-4000-8000-000000000001"}');

do $$ begin
 if event_registration_status()->'teams'->0->>'name' is distinct from 'Zone Three' then
  raise exception 'Registration did not preserve arrival order';
 end if;
 if (select count(*) from team_members)<>2 or (select count(*) from profiles where role='TEAM')<>2 then
  raise exception 'Auth transaction did not provision event membership';
 end if;
 begin
  insert into auth.users(id,raw_app_meta_data) values
  ('10000000-0000-4000-8000-000000000004','{"crisis_registration_name":"zone three","crisis_organizer_id":"10000000-0000-4000-8000-000000000001"}');
  raise exception 'Duplicate team accepted';
 exception when unique_violation then null;
 end;
end $$;

update auth.users set email='existing-auth-alias@example.invalid'
where id='10000000-0000-4000-8000-000000000002';
do $$
declare team uuid := (event_registration_status()->'teams'->0->>'id')::uuid;
begin
 if event_registration_login('ZONE THREE') is distinct from 'existing-auth-alias@example.invalid' then
  raise exception 'Existing Auth account was not found';
 end if;
 begin
  perform event_registration_manage(team,'rename','alpha five');
  raise exception 'Duplicate rename accepted';
 exception when unique_violation then null;
 end;
 perform event_registration_manage(team,'rename','New Zone');
 if event_registration_login('zone three') is not null
    or event_registration_login('new zone') is distinct from 'existing-auth-alias@example.invalid'
    or event_registration_status()->'teams'->0->>'name' is distinct from 'New Zone'
    or (select team_id from profiles where id='10000000-0000-4000-8000-000000000002') is distinct from team
 then raise exception 'Rename changed identity, order, or did not update the login'; end if;
 if event_registration_manage(team,'password')->>'accountId' is distinct from '10000000-0000-4000-8000-000000000002'
 then raise exception 'Password reset resolved the wrong account'; end if;
 perform event_registration_manage((event_registration_status()->'teams'->1->>'id')::uuid,'delete');
 if jsonb_array_length(event_registration_status()->'teams') <> 1
    or exists(select 1 from auth.users where id='10000000-0000-4000-8000-000000000003')
    or exists(select 1 from teams where name='Alpha Five')
 then raise exception 'Deletion left a roster row or login'; end if;
end $$;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',true);
do $$ begin
 if hunt_current()->>'status' is distinct from 'DRAFT' then raise exception 'Team entered before the start'; end if;
 begin
  perform event_registration_status();
  raise exception 'Team had access to registration';
 exception when others then
  if sqlerrm<>'forbidden' then raise; end if;
 end;
end $$;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',true);
select hunt_admin('configure','[{"question":"Opening challenge","answer":"alpha","resourceUrl":"https://example.invalid/bundle.zip"}]');
select hunt_admin('start','{"durationSeconds":600}');
do $$ begin
 if (event_registration_status()->>'open')::boolean then raise exception 'Registration stayed open'; end if;
 begin
  perform event_registration_manage((event_registration_status()->'teams'->0->>'id')::uuid,'delete');
  raise exception 'Live registration deletion accepted';
 exception when sqlstate 'PT409' then null;
 end;
 begin
  insert into auth.users(id,raw_app_meta_data) values
  ('10000000-0000-4000-8000-000000000004','{"crisis_registration_name":"Late Team","crisis_organizer_id":"10000000-0000-4000-8000-000000000001"}');
  raise exception 'Late team accepted';
 exception when others then
  if sqlerrm<>'Registration is closed' then raise; end if;
 end;
 if exists(select 1 from auth.users where id='10000000-0000-4000-8000-000000000004') then
  raise exception 'A failed registration left an Auth account';
 end if;
end $$;
rollback;
