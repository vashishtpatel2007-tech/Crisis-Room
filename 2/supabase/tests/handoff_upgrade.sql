insert into public.rounds(id,status,ends_at) values ('60000000-0000-4000-8000-000000000001','ENDED',now());
insert into public.teams(id,name) values ('60000000-0000-4000-8000-000000000002','Existing Atlas');
insert into public.team_xp(team_id,total_xp) values ('60000000-0000-4000-8000-000000000002',11.75);
insert into crisis_round3.teams(id,name,round2_xp,token_hash,starting_budget,remaining_budget)
 values ('legacy-atlas','Existing Atlas',11.75,decode('aa','hex'),40,30),
 ('legacy-beacon','Existing Beacon',10,decode('bb','hex'),30,30);
insert into crisis_round3.bids(bidder_id,target_id,amount,remaining_budget)
 values ('legacy-atlas','legacy-beacon',10,30);
update crisis_round3.round_state set leaderboard_published=1;

\ir ../migrations/202612160005_round2_final_xp_handoff.sql

do $$
begin
 if not exists(select 1 from public.round2_xp_snapshot_teams where name='Existing Atlas' and xp=11.75) then
   raise exception 'Existing final XP did not backfill';
 end if;
 if exists(select 1 from public.round2_xp_snapshots where round3_requested_at is not null) then
   raise exception 'Existing event was queued again';
 end if;
 if (select remaining_budget from crisis_round3.teams where id='legacy-atlas')<>30
   or (select sum(amount) from crisis_round3.bids)<>10 then
   raise exception 'Existing bid or wallet changed during migration';
 end if;
 if (select leaderboard_published from crisis_round3.round_state)<>1 then
   raise exception 'Existing publication flag changed during migration';
 end if;
end $$;
