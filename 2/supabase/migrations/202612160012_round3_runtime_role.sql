create role crisis_round3_runtime nologin;

grant usage on schema public, crisis_round3 to crisis_round3_runtime;
grant select on
  crisis_round3.teams, crisis_round3.bids, crisis_round3.round_state, crisis_round3.voided_bids
  to crisis_round3_runtime;
grant insert on crisis_round3.teams, crisis_round3.bids, crisis_round3.voided_bids
  to crisis_round3_runtime;
grant update (remaining_budget) on crisis_round3.teams to crisis_round3_runtime;
grant update (pitch_team_id, pitch_version, leaderboard_published, xp_snapshot_id,
  budget_rule, closed_at, configured_coins_per_xp)
  on crisis_round3.round_state to crisis_round3_runtime;
grant usage on sequence crisis_round3.bids_id_seq to crisis_round3_runtime;

grant select on public.round2_xp_snapshots, public.round2_xp_snapshot_teams to crisis_round3_runtime;
grant update (round3_initialized_at) on public.round2_xp_snapshots to crisis_round3_runtime;

create policy round3_runtime_read_handoff on public.round2_xp_snapshots
  for select to crisis_round3_runtime using (true);
create policy round3_runtime_initialize_handoff on public.round2_xp_snapshots
  for update to crisis_round3_runtime
  using (round3_initialized_at is null)
  with check (round3_initialized_at is not null);
create policy round3_runtime_read_handoff_roster on public.round2_xp_snapshot_teams
  for select to crisis_round3_runtime using (
    exists (
      select 1 from public.round2_xp_snapshots
      where round_id = round2_xp_snapshot_teams.round_id
    )
  );
