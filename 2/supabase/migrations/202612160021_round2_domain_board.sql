alter table public.domains add column board_slot smallint check (board_slot between 1 and 3);
create unique index domains_active_board_slot on public.domains(board_slot)
 where archived_at is null and board_slot is not null;

with ordered as (
 select id,row_number() over(order by created_at,id) as slot from public.domains where archived_at is null
)
update public.domains d set board_slot=o.slot from ordered o where d.id=o.id and o.slot<=3;

create function public.round2_domain_board_change(p_action text,p_domain uuid,p_slot int,p_name text,p_team uuid)
returns void language plpgsql security definer set search_path='' as $$
declare active_round public.rounds; destination uuid; label text;
begin
 if not public.round2_is_organizer() then raise exception 'forbidden'; end if;
 if p_action not in ('rename','assign','unassign') or p_action is null then
  raise exception 'Unknown domain board action';
 end if;
 select * into active_round from public.rounds order by created_at desc limit 1 for update;
 if active_round.id is null or active_round.status='ENDED' then raise exception 'Round 2 is closed'; end if;

 if p_action in ('assign','unassign') then
  if active_round.status='DRAFT' then raise exception 'Confirm the advancing teams in Round 1 first'; end if;
  if exists(select 1 from public.questions where round_id=active_round.id) then
   raise exception 'Team assignments are fixed after the first crisis';
  end if;
  if not exists(select 1 from public.teams where id=p_team and archived_at is null) then
   raise exception 'Select a team that advanced to Round 2';
  end if;
 end if;

 if p_action<>'unassign' then
  if p_domain is not null then
   select id into destination from public.domains where id=p_domain and archived_at is null;
   if not found then raise exception 'That domain no longer exists'; end if;
  else
   if p_slot is null or p_slot not between 1 and 3 then raise exception 'Choose a domain card'; end if;
   select id into destination from public.domains where board_slot=p_slot and archived_at is null;
  end if;
 end if;

 if p_action='rename' then
  label:=trim(p_name);
  if label is null or length(label) not between 1 and 100 then raise exception 'Enter a domain name'; end if;
  if exists(select 1 from public.domains where lower(name)=lower(label) and id is distinct from destination) then
   raise exception 'That domain name is already in use';
  end if;
  if destination is null then
   insert into public.domains(name,board_slot) values(label,p_slot);
  else
   update public.domains set name=label where id=destination;
  end if;
 else
  if p_action='assign' and destination is null then
   label:='Domain '||p_slot;
   if exists(select 1 from public.domains where lower(name)=lower(label)) then
    raise exception 'Name this domain before assigning a team';
   end if;
   insert into public.domains(name,board_slot) values(label,p_slot) returning id into destination;
  end if;
  update public.teams set domain_id=destination where id=p_team and archived_at is null;
 end if;
end $$;
revoke all on function public.round2_domain_board_change(text,uuid,int,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.round2_domain_board_change(text,uuid,int,text,uuid) to authenticated;

-- Existing organizer tools can still create domains. Fill a free card first.
create function public.round2_insert_domain_slot() returns trigger
language plpgsql set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(2857241);
 if new.board_slot is null then
  select slot into new.board_slot from generate_series(1,3) slots(slot)
  where not exists(select 1 from public.domains where board_slot=slot and archived_at is null)
  order by slot limit 1;
 end if;
 return new;
end $$;
create trigger round2_insert_domain_slot before insert on public.domains
for each row execute function public.round2_insert_domain_slot();
