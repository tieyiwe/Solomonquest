-- standalone-enrollment.sql
-- Run in the Supabase SQL editor AFTER notifications-delivery.sql (the last file
-- before it). Idempotent: safe to run more than once. Until it has run, the
-- school page lists its stand-alone courses but "Enroll" answers "not set up
-- yet"; applying works exactly as before.
--
-- ENROLLING IN A STAND-ALONE COURSE
-- =================================
-- A course outside any program can be enrolled in straight from the school's
-- public page, without an admissions review. How people pay is the course's
-- own price (tuition_plans) and its enrollment fee (the course's
-- registration_fees override, fees-and-tuition.sql):
--   free          no price and no fee: enrolled at once
--   one price     pay the whole price to enroll
--   fee + rest    pay the enrollment fee to secure the seat; the rest of the
--                 tuition is billed in fixed installments or flexibly
--
-- An enrollment is a row of student_applications with kind = 'enrollment':
-- the same email-code verification, private status link, card / Zelle
-- payment ("Mark Zelle payment received") and Admissions list as a guest
-- application. What it costs to enroll is its fee_amount_cents; once that is
-- paid (or nothing is due) the student is enrolled in that one course and the
-- money is recorded in the tuition ledger against the course's charges.
--
-- 1. student_applications.kind          'application' (every existing row) or 'enrollment'
-- 2. student_applications.enroll_course_id   the stand-alone course of an enrollment
-- 3. one live enrollment per person and course: a double click, a second tab
--    or a guest and a signed-in request for the same person all land on the
--    same row (a declined one doesn't count, so they can try again).

-- ─── 1. What a row is ────────────────────────────────────────────────────────
alter table public.student_applications add column if not exists kind text not null default 'application';
alter table public.student_applications add column if not exists enroll_course_id uuid references public.courses(id) on delete set null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'student_applications_kind_check') then
    alter table public.student_applications
      add constraint student_applications_kind_check check (kind in ('application', 'enrollment'));
  end if;
  -- An enrollment is for one stand-alone course, never a program.
  if not exists (select 1 from pg_constraint where conname = 'student_applications_enrollment_shape_check') then
    alter table public.student_applications
      add constraint student_applications_enrollment_shape_check check (
        (kind = 'enrollment' and program_id is null) or (kind = 'application' and enroll_course_id is null)
      );
  end if;
end $$;

create index if not exists student_applications_enroll_course_idx
  on public.student_applications (enroll_course_id) where enroll_course_id is not null;

-- ─── 2. One live enrollment per person and course ───────────────────────────
create unique index if not exists student_applications_one_enrollment_per_account
  on public.student_applications (enroll_course_id, applicant_id)
  where kind = 'enrollment' and status <> 'rejected' and applicant_id is not null and enroll_course_id is not null;
create unique index if not exists student_applications_one_enrollment_per_email
  on public.student_applications (enroll_course_id, applicant_email)
  where kind = 'enrollment' and status <> 'rejected' and applicant_email is not null and enroll_course_id is not null;

-- PostgREST: pick up the new columns now.
notify pgrst, 'reload schema';
