-- =============================================================
-- SolomonQuest: prerequisites (owner's request, 2026-12-27)
--
-- A program can require another program of the school to be completed first,
-- and a stand-alone course another course. "prerequisite_approval" = the
-- school may let in someone who hasn't completed it, after talking to them.
-- lib/prerequisites.ts (API) applies it on every way in.
--
-- prerequisite_state on a course enrollment request: 'waiting' for the
-- school's approval, then 'approved' (by whom and when).
--
-- Run in the Supabase SQL editor. Safe to run more than once.
-- =============================================================
alter table public.programs add column if not exists prerequisite_program_id uuid references public.programs(id) on delete set null;
alter table public.programs add column if not exists prerequisite_approval boolean not null default true;
alter table public.courses add column if not exists prerequisite_course_id uuid references public.courses(id) on delete set null;
alter table public.courses add column if not exists prerequisite_approval boolean not null default true;
create index if not exists programs_prerequisite_idx on public.programs (prerequisite_program_id) where prerequisite_program_id is not null;
create index if not exists courses_prerequisite_idx on public.courses (prerequisite_course_id) where prerequisite_course_id is not null;

alter table public.student_applications add column if not exists prerequisite_state text;
alter table public.student_applications add column if not exists prerequisite_approved_by uuid references public.profiles(id) on delete set null;
alter table public.student_applications add column if not exists prerequisite_approved_at timestamptz;
create index if not exists student_applications_prerequisite_by_idx on public.student_applications (prerequisite_approved_by) where prerequisite_approved_by is not null;
alter table public.student_applications drop constraint if exists student_applications_prerequisite_state_check;
alter table public.student_applications add constraint student_applications_prerequisite_state_check check (prerequisite_state in ('waiting', 'approved'));

notify pgrst, 'reload schema';
