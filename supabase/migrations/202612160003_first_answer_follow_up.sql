-- Keep the existing tables unchanged. Ensure each team's first evaluated answer
-- in a round always receives one AI-generated adaptive follow-up.
create or replace function public.finalize_answer_score(p_answer_id uuid,p_creativity numeric,p_accuracy numeric,p_conciseness numeric,p_creativity_weight numeric,p_accuracy_weight numeric,p_conciseness_weight numeric,p_base_xp numeric,p_reasoning jsonb,p_mistakes jsonb,p_follow_up boolean,p_difficulty text) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare a answers; saved answer_scores; inserted_id uuid; final numeric; first_round_answer boolean; follow_up_required boolean; current_round_id uuid;
begin
 if auth.role()<>'service_role' then raise exception 'service role required'; end if;
 if p_creativity not between 0 and 10 or p_accuracy not between 0 and 10 or p_conciseness not between 0 and 10 then raise exception 'scores must be between 0 and 10'; end if;
 if abs(p_creativity_weight+p_accuracy_weight+p_conciseness_weight-1)>.001 then raise exception 'weights must be normalized'; end if;
 select * into a from answers where id=p_answer_id for update; if not found then raise exception 'answer not found'; end if;
 select * into saved from answer_scores where answer_id=p_answer_id;
 if found then return jsonb_build_object('alreadyScored',true,'xp',saved.final_xp); end if;
 -- Serialize first-answer detection per team, then select by submission order so
 -- worker timing cannot cause a later answer to be treated as the first one.
 select round_id into current_round_id from questions where id=a.question_id;
 perform pg_advisory_xact_lock(hashtextextended(a.team_id::text||current_round_id::text,0));
 select not exists(
   select 1 from answers earlier
   join questions earlier_question on earlier_question.id=earlier.question_id
   where earlier.team_id=a.team_id
     and earlier_question.round_id=current_round_id
     and (earlier.submitted_at<a.submitted_at or (earlier.submitted_at=a.submitted_at and earlier.id<a.id))
 ) into first_round_answer;
 follow_up_required:=coalesce(p_follow_up,false) or first_round_answer;
 final:=round(p_base_xp,2);
 insert into answer_scores(answer_id,creativity,accuracy,conciseness,creativity_weight,accuracy_weight,conciseness_weight,base_xp,adjustment,final_xp,reasoning,mistakes,follow_up_recommended,difficulty_recommendation)
 values(p_answer_id,p_creativity,p_accuracy,p_conciseness,p_creativity_weight,p_accuracy_weight,p_conciseness_weight,p_base_xp,0,final,p_reasoning,p_mistakes,follow_up_required,p_difficulty) returning id into inserted_id;
 update answers set evaluation_status='COMPLETE',evaluation_claimed_at=null,evaluation_error=null where id=p_answer_id;
 insert into team_xp(team_id,total_xp,last_updated) values(a.team_id,final,now()) on conflict(team_id) do update set total_xp=team_xp.total_xp+excluded.total_xp,last_updated=now();
 if follow_up_required then insert into ai_generation_jobs(answer_id,team_id,question_id) values(a.id,a.team_id,a.question_id) on conflict(answer_id) do nothing; end if;
 return jsonb_build_object('alreadyScored',false,'scoreId',inserted_id,'xp',final,'teamId',a.team_id,'firstRoundAnswer',first_round_answer,'followUpQueued',follow_up_required);
end $$;
