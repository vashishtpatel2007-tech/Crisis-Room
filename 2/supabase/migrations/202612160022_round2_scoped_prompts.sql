create or replace function public.round2_capture_settings(p_team uuid) returns jsonb
language sql stable set search_path='' as $$
 with rubric as (
  select id,creativity,accuracy,conciseness from public.scoring_configs order by created_at desc,id desc limit 1
 ), effective_prompts as (
  select distinct on (p.scope) p.id,p.scope,p.scoring_prompt,p.generation_prompt,p.difficulty_instructions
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

create function public.round2_save_scoped_prompts(
  p_scope text, p_target uuid, p_generation text, p_scoring text, p_difficulty text
) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare current_status text;
begin
 if not round2_is_organizer() then raise exception 'forbidden'; end if;
 select status into current_status from rounds order by created_at desc limit 1 for update;
 if current_status = 'ENDED' then raise exception 'Round 2 is closed'; end if;
 if p_scope = 'DOMAIN' and exists(select 1 from domains where id=p_target and archived_at is null) then
   delete from ai_prompt_configs where scope='DOMAIN' and domain_id=p_target;
   insert into ai_prompt_configs(scope,domain_id,generation_prompt,scoring_prompt,difficulty_instructions,updated_by)
     values(p_scope,p_target,p_generation,p_scoring,p_difficulty,auth.uid());
 elsif p_scope = 'TEAM' and exists(select 1 from teams where id=p_target and archived_at is null) then
   delete from ai_prompt_configs where scope='TEAM' and team_id=p_target;
   insert into ai_prompt_configs(scope,team_id,generation_prompt,scoring_prompt,difficulty_instructions,updated_by)
     values(p_scope,p_target,p_generation,p_scoring,p_difficulty,auth.uid());
 else
   raise exception 'Choose an active domain or team';
 end if;
end
$$;

revoke execute on function public.round2_save_scoped_prompts(text,uuid,text,text,text) from public,anon;
grant execute on function public.round2_save_scoped_prompts(text,uuid,text,text,text) to authenticated;
