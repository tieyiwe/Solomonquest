-- course-delete.sql — delete a course that has people or records in it, and
-- stop removed people from keeping enrollments. Safe to run more than once.
-- Run after student-isolation.sql.
--
-- 1. purge_course(course): deletes one course with everything that belongs to
--    it (enrollments, assignments and submissions, attendance, quizzes,
--    modules, chat...), the same way purge_program() does for a program:
--      * each student's final course grade is kept for their transcript
--        (archive_course_grades, final-fixes.sql) BEFORE anything it is
--        computed from is deleted;
--      * money is kept: tuition plans with charges and the charges themselves
--        stay in Accounting, detached from the course;
--      * issued certificates stay, without the course link.
--    Before this, a course with any student, assignment or attendance record
--    could never be deleted ("Remove them first"), even a test course whose
--    teacher or students were already gone.
-- 2. Enrollments of people who are no longer in the course's school become
--    "dropped" (history kept). Removing someone from a school left their
--    enrollments active, so they kept blocking course deletion and stayed on
--    rosters. The API now drops them on removal; this cleans up what's there.

create or replace function public.purge_course(p_course uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_course record;
  v_counts jsonb := '{}'::jsonb;
  v_part jsonb;
  v_plans_with_charges uuid[];
  v_n bigint;
begin
  select id, title, school_id into v_course from public.courses where id = p_course for update;
  if not found then
    raise exception 'purge_course: course not found';
  end if;

  -- Grades: keep each student's final course grade for their transcript
  -- before the assignments and submissions they come from are deleted.
  if to_regprocedure('public.archive_course_grades(uuid[],text)') is not null then
    execute 'select public.archive_course_grades($1, $2)' into v_n using array[p_course], 'course_delete';
    v_counts := v_counts || jsonb_build_object('archived_course_grades (kept)', coalesce(v_n, 0));
  end if;

  -- Every student's work on its quizzes and assignments is kept for the
  -- school's admins for a year (deleted-graded-work.sql).
  if to_regprocedure('public.keep_graded_work_of_courses(uuid[],text,uuid)') is not null then
    execute 'select public.keep_graded_work_of_courses($1, $2, null)' using array[p_course], 'course';
  end if;

  -- Money: keep every charge, detach it (and its plan) from the course.
  select coalesce(array_agg(distinct pl.id), '{}') into v_plans_with_charges
  from public.tuition_plans pl
  where pl.course_id = p_course
    and exists (select 1 from public.tuition_payments tp where tp.tuition_plan_id = pl.id);
  update public.tuition_plans set course_id = null where id = any (v_plans_with_charges);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('tuition_plans (kept, detached)', v_n);
  update public.tuition_payments set course_id = null where course_id = p_course;
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('tuition_payments (kept, detached)', v_n);

  -- Issued certificates stay, without the link.
  update public.certificates set course_id = null where course_id = p_course;

  -- Everything else that belongs to the course, then the course. (The
  -- before-delete trigger on courses archives grades again: harmless, it
  -- keeps one row per student and course.)
  v_part := public.sq_purge_rows('public.courses'::regclass, format('id = %L::uuid', p_course), 0, null);
  v_counts := v_counts || coalesce(v_part, '{}'::jsonb);
  return jsonb_build_object('course_id', p_course, 'title', v_course.title, 'rows', v_counts);
end;
$$;

revoke all on function public.purge_course(uuid) from public, anon, authenticated;
grant execute on function public.purge_course(uuid) to service_role;

-- 2. Drop enrollments of people who no longer belong to the course's school.
update public.course_enrollments e
   set status = 'dropped'
  from public.courses c
 where c.id = e.course_id
   and e.status = 'active'
   and not exists (
     select 1 from public.profiles p where p.id = e.student_id and p.school_id = c.school_id
   )
   and (
     to_regclass('public.school_memberships') is null
     or not exists (
       select 1 from public.school_memberships m where m.user_id = e.student_id and m.school_id = c.school_id
     )
   );

notify pgrst, 'reload schema';
