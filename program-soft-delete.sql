-- Deleted programs: a 10-day "recycle bin" for programs that have people
-- or records in them.
--
-- Run in the Supabase SQL editor AFTER purge-tools.sql (uses sq_purge_rows)
-- and scheduled-work.sql (this file replaces run_db_maintenance() with a
-- version that also purges expired programs; scheduled-work.sql has the same
-- call, guarded, so running either file last is fine).
-- Safe to run more than once.
--
-- How it works
-- ------------
-- * An admin deletes a program that has students, teachers or records
--   (applications, tuition, chat, grades, ...). The API asks for their
--   password, then sets programs.deleted_at / deleted_by / purge_after
--   (now + 10 days). Nothing else changes: enrollments, submissions, grades,
--   tuition, applications and chat all stay in the database. The API hides
--   the program, its courses and everything in them from everyone
--   (lib/deletedPrograms.ts). Restoring clears the three columns and
--   everyone who had access has it again.
-- * An empty program (no people, no records) is deleted straight away by the
--   API; its courses, if any (none of them have students), are kept as
--   standalone courses.
-- * purge_deleted_programs() permanently deletes programs whose 10 days are
--   over. It runs from run_db_maintenance() (the hourly "Scheduled jobs"
--   GitHub Action) and from the API's scheduler.
--
-- What a permanent purge removes and keeps
-- ----------------------------------------
-- Removed: the program, its courses and everything in them (modules,
--   lessons, assignments, quizzes, submissions, quiz attempts, attendance,
--   per-assignment grade rows, announcements, resources, course and program
--   chat channels with their messages, program forum topics, enrollments,
--   reminders), the program's admission settings, and tuition plans that
--   never charged anyone.
-- Kept (money and records):
--   * each student's final grade in each course (archived_course_grades,
--     from final-fixes.sql once that file is run), so transcripts keep them.
--   * tuition_payments (charges), their installments, ledger entries,
--     receipts and Zelle reports. Their program/course link is cleared, so
--     statements show the line as "Tuition". A tuition plan that has charges
--     is kept too, detached from the program/course (the plan check below
--     is relaxed to allow that one case).
--   * student_applications: program_id is cleared and the program's name is
--     kept in student_applications.program_name_snapshot.
--   * certificates already issued (they carry their own program/course
--     name); their links are cleared.
--   * invitations: the program link is cleared.

-- ---------------------------------------------------------------------------
-- Columns
alter table public.programs add column if not exists deleted_at timestamptz;
alter table public.programs add column if not exists deleted_by uuid references public.profiles(id) on delete set null;
alter table public.programs add column if not exists purge_after timestamptz;

create index if not exists programs_deleted_at_idx on public.programs (school_id, deleted_at) where deleted_at is not null;
create index if not exists programs_purge_after_idx on public.programs (purge_after) where deleted_at is not null;
create index if not exists programs_deleted_by_idx on public.programs (deleted_by) where deleted_by is not null;

alter table public.student_applications add column if not exists program_name_snapshot text;

-- A tuition plan targets exactly one course or one program. The purge keeps
-- plans that have charges (a charge must point at its plan) with neither
-- target, so the rule becomes "at most one".
alter table public.tuition_plans drop constraint if exists tuition_plans_check;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tuition_plans_target_check') then
    alter table public.tuition_plans
      add constraint tuition_plans_target_check check (num_nonnulls(course_id, program_id) <= 1);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Permanently delete one soft-deleted program (see the header for what is
-- kept). Refuses a program that is not deleted, so a restore that lands
-- first always wins.
create or replace function public.purge_program(p_program uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prog record;
  v_courses uuid[];
  v_plans_with_charges uuid[];
  v_counts jsonb := '{}'::jsonb;
  v_part jsonb;
  v_rest jsonb;
  v_key text;
  v_n bigint;
begin
  select id, name, deleted_at, deleted_by into v_prog from public.programs where id = p_program for update;
  if not found then
    raise exception 'purge_program: program not found';
  end if;
  if v_prog.deleted_at is null then
    raise exception 'purge_program: program is not deleted';
  end if;

  select coalesce(array_agg(id), '{}') into v_courses from public.courses where program_id = p_program;

  -- Grades: keep each student's final course grades for their transcript
  -- (final-fixes.sql) before anything they are computed from is deleted.
  if array_length(v_courses, 1) > 0 and to_regprocedure('public.archive_course_grades(uuid[],text)') is not null then
    execute 'select public.archive_course_grades($1, $2)' into v_n using v_courses, 'program_purge';
    v_counts := v_counts || jsonb_build_object('archived_course_grades (kept)', coalesce(v_n, 0));
  end if;

  -- Every student's work on its quizzes and assignments is kept for the
  -- school's admins for a year (deleted-graded-work.sql).
  if array_length(v_courses, 1) > 0 and to_regprocedure('public.keep_graded_work_of_courses(uuid[],text,uuid)') is not null then
    execute 'select public.keep_graded_work_of_courses($1, $2, $3)' using v_courses, 'program', v_prog.deleted_by;
  end if;

  -- Money: keep every charge, detach it (and its plan) from the program.
  select coalesce(array_agg(distinct pl.id), '{}') into v_plans_with_charges
  from public.tuition_plans pl
  where (pl.program_id = p_program or pl.course_id = any (v_courses))
    and exists (select 1 from public.tuition_payments tp where tp.tuition_plan_id = pl.id);
  update public.tuition_plans set program_id = null, course_id = null where id = any (v_plans_with_charges);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('tuition_plans (kept, detached)', v_n);
  update public.tuition_payments
     set program_id = case when program_id = p_program then null else program_id end,
         course_id = case when course_id = any (v_courses) then null else course_id end
   where program_id = p_program or course_id = any (v_courses);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('tuition_payments (kept, detached)', v_n);

  -- Admissions: keep applications, remember the program's name.
  update public.student_applications
     set program_name_snapshot = coalesce(program_name_snapshot, v_prog.name), program_id = null
   where program_id = p_program;
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('student_applications (kept)', v_n);

  -- Issued certificates and invitations stay, without the link.
  update public.certificates set program_id = null where program_id = p_program;
  update public.certificates set course_id = null where course_id = any (v_courses);
  update public.invitations set program_id = null where program_id = p_program;

  -- Everything else that belongs to the courses, then the program.
  if array_length(v_courses, 1) > 0 then
    v_part := public.sq_purge_rows('public.courses'::regclass, format('id = any (%L::uuid[])', v_courses), 0, null);
  end if;
  v_part := coalesce(v_part, '{}'::jsonb);
  v_rest := public.sq_purge_rows('public.programs'::regclass, format('id = %L::uuid', p_program), 0, null);
  for v_key in select jsonb_object_keys(v_rest) loop
    v_part := v_part || jsonb_build_object(v_key, coalesce((v_part ->> v_key)::bigint, 0) + (v_rest ->> v_key)::bigint);
  end loop;
  v_counts := v_counts || v_part;
  return jsonb_build_object('program_id', p_program, 'name', v_prog.name, 'rows', v_counts);
end;
$$;

-- ---------------------------------------------------------------------------
-- Purge every program whose 10 days are over. One program per transaction
-- step: a failure is reported and the rest still run. Skips rows another
-- run is purging right now.
create or replace function public.purge_deleted_programs()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
  v_done jsonb := '[]'::jsonb;
  v_failed jsonb := '[]'::jsonb;
begin
  for v_id in
    select id from public.programs
    where deleted_at is not null and purge_after is not null and purge_after <= now()
    order by purge_after
    limit 50
  loop
    begin
      -- Re-check under the row lock: a restore may have just landed.
      perform 1 from public.programs
       where id = v_id and deleted_at is not null and purge_after <= now()
       for update skip locked;
      if found then
        v_done := v_done || jsonb_build_array(public.purge_program(v_id));
      end if;
    exception when others then
      v_failed := v_failed || jsonb_build_array(jsonb_build_object('program_id', v_id, 'error', sqlerrm));
    end;
  end loop;
  return jsonb_build_object('purged', jsonb_array_length(v_done), 'programs', v_done, 'failed', v_failed);
end;
$$;

-- ---------------------------------------------------------------------------
-- The hourly maintenance entry point (scheduled-work.sql), now also purging
-- expired deleted programs. Keep identical to scheduled-work.sql.
create or replace function public.run_db_maintenance()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  result jsonb;
  activity_deleted bigint := 0;
  programs_purged jsonb := null;
  schools_purged jsonb := null;
begin
  -- Every run (hourly), not only the daily retention slot: a program is
  -- purged within the hour its 10 days end; an archived school within the
  -- hour its 30-day restore window ends.
  if to_regprocedure('public.purge_deleted_programs()') is not null then
    programs_purged := public.purge_deleted_programs();
  end if;
  if to_regprocedure('public.purge_expired_school_archives()') is not null then
    schools_purged := public.purge_expired_school_archives();
  end if;
  if not public.claim_scheduled_job('retention', interval '23 hours') then
    return jsonb_build_object('retention', 'not_due', 'programs', programs_purged, 'schools', schools_purged);
  end if;
  result := public.run_retention_cleanup();
  if to_regclass('public.user_activity_days') is not null then
    execute 'delete from public.user_activity_days where day < (current_date - interval ''13 months'')';
    get diagnostics activity_deleted = row_count;
  end if;
  return jsonb_build_object('retention', result, 'user_activity_deleted', activity_deleted, 'programs', programs_purged, 'schools', schools_purged);
end;
$$;

-- Only the server (service role) may run these.
revoke all on function public.purge_program(uuid) from public, anon, authenticated;
revoke all on function public.purge_deleted_programs() from public, anon, authenticated;
revoke all on function public.run_db_maintenance() from public, anon, authenticated;
grant execute on function public.purge_program(uuid) to service_role;
grant execute on function public.purge_deleted_programs() to service_role;
grant execute on function public.run_db_maintenance() to service_role;
