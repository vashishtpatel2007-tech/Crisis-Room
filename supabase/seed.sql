-- Safe base configuration for a new project. No team or company information is fabricated.
insert into public.rounds(name,status,question_interval_minutes,scheduler_paused)
select 'Round 02','DRAFT',5,false
where not exists(select 1 from public.rounds where name='Round 02');

insert into public.scoring_configs(creativity,accuracy,conciseness)
select 0.3333,0.3333,0.3334
where not exists(select 1 from public.scoring_configs);
