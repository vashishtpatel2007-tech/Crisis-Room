create table public.round2_evaluation_inputs (
 answer_id uuid primary key references public.answers(id) on delete cascade,
 settings jsonb not null,
 captured_at timestamptz not null default clock_timestamp()
);
alter table public.round2_evaluation_inputs enable row level security;
revoke all on public.round2_evaluation_inputs from public,anon,authenticated,service_role;
grant select on public.round2_evaluation_inputs to service_role;

create function public.round2_capture_settings(p_team uuid) returns jsonb
language sql stable set search_path='' as $$
 with rubric as (
  select id,creativity,accuracy,conciseness from public.scoring_configs order by created_at desc,id desc limit 1
 ), effective_prompts as (
  select distinct on (p.scope) p.id,p.scope,p.scoring_prompt,p.generation_prompt
  from public.ai_prompt_configs p join public.teams t on t.id=p_team
  where p.scope='GLOBAL' or (p.scope='DOMAIN' and p.domain_id=t.domain_id)
    or (p.scope='TEAM' and p.team_id=t.id)
  order by p.scope,p.updated_at desc,p.id desc
 )
 select jsonb_build_object(
  'rubricId',(select id from rubric),
  'weights',(select to_jsonb(r)-'id' from rubric r),
  'prompts',(select coalesce(jsonb_agg(to_jsonb(p)
    order by case p.scope when 'GLOBAL' then 1 when 'DOMAIN' then 2 else 3 end),'[]'::jsonb) from effective_prompts p)
 )
$$;
revoke execute on function public.round2_capture_settings(uuid) from public,anon,authenticated,service_role;

-- Older queued answers had no recorded settings. Capture their current settings once.
insert into public.round2_evaluation_inputs(answer_id,settings)
 select id,public.round2_capture_settings(team_id)
 from public.answers where evaluation_status<>'COMPLETE';

create function public.round2_pin_evaluation() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 insert into public.round2_evaluation_inputs(answer_id,settings)
  values(new.id,public.round2_capture_settings(new.team_id));
 return new;
end $$;
revoke execute on function public.round2_pin_evaluation() from public,anon,authenticated,service_role;
create trigger round2_pin_evaluation after insert on public.answers
 for each row execute function public.round2_pin_evaluation();
