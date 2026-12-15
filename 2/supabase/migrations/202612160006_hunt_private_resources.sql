insert into storage.buckets(id,name,public)
 values('crisis-round1-resources','crisis-round1-resources',false)
 on conflict (id) do nothing;

do $$
begin
 if exists(select 1 from storage.buckets where id='crisis-round1-resources' and public) then
   raise exception 'The Crisis Room clue resource bucket must be private';
 end if;
end $$;

alter table public.hunt_clues add column resource_key text
 check (length(resource_key) <= 512 and resource_key ~ '^[A-Za-z0-9][A-Za-z0-9._ /-]*$'
   and resource_key !~ '(^|/)\.{1,2}(/|$)'
   and resource_key not like '%//%' and resource_key not like '%/');
alter table public.hunt_clues add constraint hunt_one_resource_source
 check (resource_key is null or resource_url is null);

-- Only the API service can resolve an object key, using a team ID it verified.
create function public.hunt_resource_key(p_team uuid,p_position int) returns text
language sql stable security invoker set search_path='' as $$
 select c.resource_key
 from public.hunt_clues c
 join public.hunt_runs r on r.position=c.position
 cross join public.hunt_state h
 where h.status='LIVE' and r.completed_at is null and r.team_id=p_team and c.position=p_position
$$;
revoke execute on function public.hunt_resource_key(uuid,int) from public,anon,authenticated,service_role;
grant execute on function public.hunt_resource_key(uuid,int) to service_role;

create or replace function public.hunt_current() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t uuid; h hunt_state; run hunt_runs; clue hunt_clues;
begin
 select team_id into t from profiles where id=auth.uid() and role='TEAM';
 if t is null then raise exception 'A team account is required'; end if;
 select * into h from hunt_state for share;
 if h.status<>'LIVE' then return jsonb_build_object('status',h.status); end if;
 insert into hunt_runs(team_id) values(t) on conflict do nothing;
 select * into run from hunt_runs where team_id=t;
 if run.completed_at is not null then
   return jsonb_build_object('status','FINISHED','elapsedMs',floor(extract(epoch from (run.completed_at-run.started_at))*1000));
 end if;
 select * into clue from hunt_clues where position=run.position;
 return jsonb_build_object('status','LIVE','position',run.position,'question',clue.question,'resourceUrl',clue.resource_url,'hasPrivateResource',clue.resource_key is not null,'startedAt',run.started_at);
end $$;

create or replace function public.hunt_admin(p_action text,p_clues jsonb default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare h hunt_state; r rounds;
begin
 if not round2_is_organizer() then raise exception 'forbidden'; end if;
 select * into h from hunt_state for update;
 if p_action='configure' and h.status='DRAFT' then
   if p_clues is null or jsonb_array_length(p_clues) not between 1 and 100 then raise exception 'Supply between 1 and 100 clues'; end if;
   delete from hunt_clues;
   insert into hunt_clues(position,question,answer,resource_url,resource_key)
     select i,value->>'question',value->>'answer',nullif(value->>'resourceUrl',''),nullif(value->>'resourceKey','')
     from jsonb_array_elements(p_clues) with ordinality as clues(value,i);
 elsif p_action='start' and h.status='DRAFT' then
   select * into r from rounds order by created_at desc limit 1 for update;
   if r.status<>'DRAFT' then raise exception 'Round 2 has already started'; end if;
   if not exists(select 1 from hunt_clues) then raise exception 'Configure the clues first'; end if;
   update hunt_state set status='LIVE';
 elsif p_action='end' and h.status='LIVE' then
   update hunt_state set status='ENDED';
   update rounds set status='LIVE',starts_at=now() where id=(select id from rounds order by created_at desc limit 1) and status='DRAFT';
 elsif p_action in ('publish','hide') then
   update hunt_state set published=p_action='publish';
 else
   raise exception 'Hunt state does not allow %',p_action;
 end if;
 return hunt_status();
end $$;

