-- Run in the Supabase SQL editor AFTER final-fixes.sql (and after
-- bulk-import.sql, which this file extends). Safe to run more than once.
--
-- ONBOARD EXISTING STUDENTS AND THEIR PAST GRADES
-- ===============================================
-- Schools that already have students before they start on SolomonQuest
-- import them (Admin -> Bulk import -> Students) and their past grades
-- (Admin -> Bulk import -> Past grades), or add a transfer student's grades
-- one by one on the student's transcript page. Transcripts (the student's,
-- the admin's, print and share-code verification) show these "prior
-- records" with every other course and count them in the GPA.
--
--   prior_course_grades       one row per student, course and term: course
--                             name / code, term, school year, final percent
--                             and/or letter grade, credits, completed, the
--                             institution it came from and a note. Written
--                             only by the API (service role).
--     student_id              the student's account. NULL while the student
--                             only has a pending invitation: the row then
--                             waits under pending_email and is attached to
--                             the account when that person joins the school
--                             (the API does this on accept, and again
--                             whenever the transcript is read).
--     student_key / course_key / term_key
--                             normalised copies the unique key is built on,
--                             so re-importing the same file updates the rows
--                             instead of adding them twice. Kept in step by
--                             the trigger below whatever the writer sends.
--   invitations.email_status  'sent' (default, every existing invitation) or
--                             'held': created by an import with "send
--                             invitations later"; Admin -> Users ->
--                             Invitations -> Send invitations emails them.
--   invitations.parent_emails parent / guardian emails from the students
--                             import, linked or invited when the student
--                             accepts.
--
-- What removes the rows: deleting the student (purge_user, or the profile
-- row: ON DELETE CASCADE) and deleting the school (purge_school: CASCADE on
-- school_id). Cancelling a pending invitation does NOT remove grades waiting
-- under that email: inviting the same address again picks them up.
--
-- RLS is on with no policies and anon/authenticated have no grants: only the
-- API reads or writes it.

-- ---------------------------------------------------------------------------
-- 1. Invitations: held invitations and parent emails (students import).
alter table public.invitations
  add column if not exists email_status text not null default 'sent';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'invitations_email_status_check') then
    alter table public.invitations
      add constraint invitations_email_status_check check (email_status in ('sent', 'held'));
  end if;
end $$;

alter table public.invitations
  add column if not exists parent_emails jsonb;

create index if not exists invitations_school_held_idx
  on public.invitations (school_id) where email_status = 'held' and status = 'pending';

-- ---------------------------------------------------------------------------
-- 2. Prior course grades.
create table if not exists public.prior_course_grades (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  student_id uuid references public.profiles(id) on delete cascade,
  pending_email text,
  student_key text not null,
  course_title text not null,
  course_code text,
  course_key text not null,
  term_name text not null,
  school_year text,
  term_key text not null,
  term_start_date date,
  final_percent numeric,
  letter_grade text,
  credits numeric,
  completed boolean not null default true,
  source_institution text,
  note text,
  source text not null default 'import',
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint prior_course_grades_who check (student_id is not null or pending_email is not null),
  constraint prior_course_grades_grade check (final_percent is not null or letter_grade is not null),
  constraint prior_course_grades_percent check (final_percent is null or (final_percent >= 0 and final_percent <= 100)),
  constraint prior_course_grades_credits check (credits is null or credits >= 0),
  constraint prior_course_grades_source check (source in ('import', 'manual')),
  constraint prior_course_grades_one_per_term unique (school_id, student_key, course_key, term_key)
);

create index if not exists prior_course_grades_student_idx on public.prior_course_grades (student_id);
create index if not exists prior_course_grades_pending_idx
  on public.prior_course_grades (school_id, pending_email) where student_id is null;
create index if not exists prior_course_grades_created_by_idx on public.prior_course_grades (created_by);
create index if not exists prior_course_grades_updated_by_idx on public.prior_course_grades (updated_by);

alter table public.prior_course_grades enable row level security;
revoke all on table public.prior_course_grades from anon, authenticated;
grant all on table public.prior_course_grades to service_role;

-- ---------------------------------------------------------------------------
-- 3. Keys. Same normalisation as the API (lib/priorGrades.ts): lower case,
--    single spaces; course by code when there is one, else by title; term
--    plus school year. ON CONFLICT is checked after BEFORE triggers, so an
--    upsert matches on these values whatever the writer sent.
create or replace function public.prior_course_grades_keys()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.pending_email := nullif(lower(btrim(new.pending_email)), '');
  new.student_key := coalesce(new.student_id::text, 'email:' || new.pending_email);
  new.course_key := lower(regexp_replace(btrim(coalesce(nullif(btrim(new.course_code), ''), new.course_title)), '\s+', ' ', 'g'));
  new.term_key := lower(regexp_replace(btrim(new.term_name), '\s+', ' ', 'g'))
               || '|' || lower(regexp_replace(btrim(coalesce(new.school_year, '')), '\s+', ' ', 'g'));
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function public.prior_course_grades_keys() from public, anon, authenticated;

drop trigger if exists prior_course_grades_keys on public.prior_course_grades;
create trigger prior_course_grades_keys
  before insert or update on public.prior_course_grades
  for each row execute function public.prior_course_grades_keys();
