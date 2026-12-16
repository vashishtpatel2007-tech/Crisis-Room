-- Enforce the current question limit even when a follow-up was queued under an older limit.
create or replace function public.round2_release(p_domain uuid default null, p_force boolean default false)
returns uuid[] language plpgsql security definer set search_path=public,pg_temp as $$
declare r rounds; released uuid[];
begin
 select * into r from rounds where status='LIVE' order by created_at desc limit 1 for update;
 if not found then return '{}'; end if;
 with next_questions as (
   select distinct on(q.team_id) q.id from questions q join teams t on t.id=q.team_id
   where q.round_id=r.id and q.status='SCHEDULED' and t.archived_at is null
     and (q.scheduled_for<=now() or (p_force and q.parent_question_id is not null))
     and (select count(*) from questions shown
          where shown.round_id=r.id and shown.team_id=q.team_id and shown.activated_at is not null)<r.question_limit
     and (p_domain is null or t.domain_id=p_domain)
     and not exists(select 1 from questions a where a.round_id=r.id and a.team_id=q.team_id and a.status='ACTIVE')
   order by q.team_id,q.scheduled_for,q.id
 ), changed as (
   update questions set status='ACTIVE',activated_at=now() where id in(select id from next_questions) returning team_id
 ) select coalesce(array_agg(team_id),'{}') into released from changed;
 return released;
end $$;
