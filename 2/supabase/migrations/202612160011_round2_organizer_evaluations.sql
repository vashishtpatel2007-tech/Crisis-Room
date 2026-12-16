create or replace function public.admin_round_overview() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  event_round public.rounds;
  evaluations jsonb;
begin
  if not public.round2_is_organizer() then raise exception 'forbidden'; end if;
  select * into event_round from public.rounds order by created_at desc limit 1;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id,
    'team', t.name,
    'question', q.title,
    'status', a.evaluation_status,
    'score', case when s.id is not null then jsonb_build_object(
      'creativity', s.creativity,
      'accuracy', s.accuracy,
      'conciseness', s.conciseness,
      'xp', s.final_xp
    ) end
  ) order by a.submitted_at desc, a.id), '[]'::jsonb)
  into evaluations
  from public.answers a
  join public.questions q on q.id=a.question_id
  join public.teams t on t.id=a.team_id
  left join public.answer_scores s on s.answer_id=a.id
  where q.round_id=event_round.id;

  return jsonb_build_object(
    'round', to_jsonb(event_round),
    'teams', (select count(*) from public.teams where archived_at is null),
    'questions', (select count(*) from public.questions where round_id=event_round.id),
    'answers', jsonb_array_length(evaluations),
    'evaluations', evaluations,
    'leaderboard', (select coalesce(jsonb_agg(to_jsonb(row_data) order by row_data.total_xp desc, row_data.name, row_data.id), '[]'::jsonb)
      from (
        select t.id,t.name,d.name as domain,coalesce(x.total_xp,0) as total_xp
        from public.teams t
        left join public.domains d on d.id=t.domain_id
        left join public.team_xp x on x.team_id=t.id
        where t.archived_at is null
      ) row_data)
  );
end $$;
