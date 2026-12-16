-- dev_reset.sql: wipe all event data, keep organizers & domains, insert one DRAFT Round 02

-- Delete in FK-safe order (leaf to root)
DELETE FROM public.answers;
DELETE FROM public.answer_scores;
DELETE FROM public.ai_generation_jobs;
DELETE FROM public.notifications;
DELETE FROM public.scheduled_questions;
DELETE FROM public.questions;
DELETE FROM public.team_xp;
DELETE FROM public.business_contexts;
DELETE FROM public.team_members;
DELETE FROM public.profiles WHERE role = 'TEAM';
DELETE FROM public.teams;
DELETE FROM public.rounds;

-- Reinsert one DRAFT 'Round 02'
INSERT INTO public.rounds (name, status, question_interval_minutes, scheduler_paused)
VALUES ('Round 02', 'DRAFT', 5, false);