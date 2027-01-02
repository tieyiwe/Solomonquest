-- Run in the Supabase SQL editor AFTER program-soft-delete.sql (this file
-- replaces purge_program() with a version that first keeps each student's
-- course grades). Run it last; it is safe to run more than once.
--
-- Two fixes: (1-4) keep students' course grades when courses are deleted;
-- (5) one tuition charge per student and price plan (see section 5 if it
-- prints a NOTICE).
--
-- If you ever re-run program-soft-delete.sql, nothing is lost: its
-- purge_program() makes the same archive_course_grades() call (guarded, so
-- that file still works on its own).
--
-- KEEP GRADES WHEN COURSES ARE PERMANENTLY DELETED
-- ================================================
-- Deleting a program puts it in Deleted programs for 10 days; then
-- purge_deleted_programs() (hourly, from run_db_maintenance()) deletes the
-- program, its courses and everything in them. Before this file, that also
-- wiped the students' grades, so their transcripts lost those courses.
--
--   archived_course_grades   a read-only copy of each student's final grade
--                            in a course, taken just before the course is
--                            permanently deleted: program and course names,
--                            code, term, teacher, final / academic /
--                            attendance percent (computed exactly like the
--                            API's gradebook, lib/gradingEngine.ts
--                            computeCourseGrade), letter grade, and the
--                            graded assignment lines the transcript lists.
--                            One row per (student, course). Transcripts (the
--                            student's, the admin's, print and share-code
--                            verification) show these next to live courses.
--   archive_course_grades()  takes the copy for a list of courses. Called by
--                            purge_program() before anything is deleted, and
--                            by a BEFORE DELETE trigger on courses, so every
--                            other way a course is permanently deleted (the
--                            API's course delete, a manual delete) keeps the
--                            grades too. The first copy wins (ON CONFLICT DO
--                            NOTHING): the trigger that fires later inside a
--                            purge, when the grade rows are already gone,
--                            never overwrites it.
--
-- What still removes the copies: deleting the person (purge_user, or the
-- profile row) and deleting the whole school (purge_school) — the FKs below
-- cascade. Restoring a program from the bin never creates copies (nothing
-- was deleted).
--
-- RLS is on with no policies and anon/authenticated have no grants: only the
-- API (service role) reads it.

-- ---------------------------------------------------------------------------
-- 1. Table
create table if not exists public.archived_course_grades (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  program_name text,
  course_id_snapshot uuid not null,
  course_title text not null,
  course_code text,
  term_name text,
  term_start_date date,
  term_end_date date,
  teacher_name text,
  final_percent numeric,
  academic_percent numeric,
  attendance_percent numeric,
  attendance_weight_percent numeric not null default 0,
  letter_grade text,
  credits numeric,
  completed boolean not null default false,
  assignments jsonb not null default '[]'::jsonb,
  last_graded_at timestamptz,
  archived_at timestamptz not null default now(),
  source text not null default 'program_purge'
);

create unique index if not exists archived_course_grades_student_course_key
  on public.archived_course_grades (student_id, course_id_snapshot);
create index if not exists archived_course_grades_school_idx on public.archived_course_grades (school_id);

alter table public.archived_course_grades enable row level security;
revoke all on table public.archived_course_grades from anon, authenticated;
grant all on table public.archived_course_grades to service_role;

-- ---------------------------------------------------------------------------
-- 2. Snapshot. Mirrors computeCourseGrade() (lib/gradingEngine.ts):
--    assignments: published, points_possible > 0, graded submission;
--    quizzes: published, the most recent submitted/graded attempt per quiz, total > 0;
--    academic = earned / possible over both; attendance = (present + late) /
--    (present + late + absent); overall = academic blended with attendance
--    by the course's attendance_weight_percent when both exist; rounded to
--    one decimal. Students: those with transcript rows in the course, those
--    actively enrolled (the transcript's own course list), and anyone with a
--    graded submission or a submitted quiz attempt in it.
create or replace function public.archive_course_grades(p_courses uuid[], p_source text default 'program_purge')
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_n integer := 0;
begin
  if p_courses is null or cardinality(p_courses) = 0 then
    return 0;
  end if;

  with c as (
    select c.id, c.school_id, c.title, c.code, c.term, c.term_start_date, c.term_end_date,
           coalesce(c.attendance_weight_percent, 0)::numeric as w,
           (select p.name from public.programs p where p.id = c.program_id) as program_name,
           (select nullif(trim(concat_ws(' ', t.first_name, t.last_name)), '') from public.profiles t where t.id = c.teacher_id) as teacher_name,
           (select tm.name from public.terms tm where tm.id = c.term_id) as term_name,
           case when coalesce(to_jsonb(c) ->> 'credits', to_jsonb(c) ->> 'credit_hours') ~ '^[0-9]+(\.[0-9]+)?$'
                then coalesce(to_jsonb(c) ->> 'credits', to_jsonb(c) ->> 'credit_hours')::numeric end as credits
    from public.courses c
    where c.id = any (p_courses) and c.school_id is not null
  ),
  people as (
    select t.course_id, t.student_id from public.transcripts t where t.course_id = any (p_courses)
    union
    select e.course_id, e.student_id from public.course_enrollments e
     where e.course_id = any (p_courses) and e.status = 'active'
    union
    select a.course_id, s.student_id from public.submissions s
      join public.assignments a on a.id = s.assignment_id
     where a.course_id = any (p_courses) and s.grade is not null
    union
    select q.course_id, qa.student_id from public.quiz_attempts qa
      join public.quizzes q on q.id = qa.quiz_id
     where q.course_id = any (p_courses) and qa.status in ('submitted', 'graded')
  ),
  asg as (
    select a.course_id, s.student_id, sum(s.grade) as earned, sum(a.points_possible) as possible
    from public.assignments a
    join public.submissions s on s.assignment_id = a.id
    where a.course_id = any (p_courses) and a.is_published is true
      and coalesce(a.points_possible, 0) > 0 and s.grade is not null
    group by a.course_id, s.student_id
  ),
  -- A quiz whose latest attempt still waits for a teacher's mark is left out
  -- (owner's decision, 2026-12-30): its written answers would count as 0.
  latest as (
    select distinct on (qa.quiz_id, qa.student_id) q.course_id, qa.student_id, qa.earned_points, qa.total_points,
           qa.status = 'submitted' and coalesce(qa.graded_answers @> '[{"manual": true, "score": null}]'::jsonb, false) as waiting
    from public.quiz_attempts qa
    join public.quizzes q on q.id = qa.quiz_id
    where q.course_id = any (p_courses) and q.is_published is true and qa.status in ('submitted', 'graded')
    order by qa.quiz_id, qa.student_id, qa.submitted_at desc
  ),
  qz as (
    select course_id, student_id, sum(coalesce(earned_points, 0)) as earned, sum(total_points) as possible
    from latest where coalesce(total_points, 0) > 0 and not waiting
    group by course_id, student_id
  ),
  att as (
    select course_id, student_id,
           count(*) filter (where status in ('present', 'late')) as attended,
           count(*) filter (where status in ('present', 'late', 'absent')) as counted
    from public.attendance where course_id = any (p_courses)
    group by course_id, student_id
  ),
  lines as (
    select t.course_id, t.student_id, max(t.graded_at) as last_graded,
           jsonb_agg(jsonb_build_object(
             'id', coalesce(t.assignment_id, t.id),
             'title', coalesce(a.title, 'Assignment'),
             'grade', case when t.grade ~ '^-?[0-9]+(\.[0-9]+)?$' then t.grade::numeric end,
             'pointsPossible', a.points_possible,
             'submittedAt', s.submitted_at,
             'status', coalesce(s.status, case when t.grade is not null then 'graded' else 'pending' end)
           ) order by t.graded_at desc nulls last) as items
    from public.transcripts t
    left join public.assignments a on a.id = t.assignment_id
    left join public.submissions s on s.id = t.submission_id
    where t.course_id = any (p_courses)
    group by t.course_id, t.student_id
  ),
  calc as (
    select c.*, pp.student_id, l.items, l.last_graded,
           exists (select 1 from public.course_enrollments e
                    where e.course_id = c.id and e.student_id = pp.student_id and e.status = 'active') as enrolled,
           case when coalesce(asg.possible, 0) + coalesce(qz.possible, 0) > 0
                then (coalesce(asg.earned, 0) + coalesce(qz.earned, 0)) * 100.0
                     / (coalesce(asg.possible, 0) + coalesce(qz.possible, 0)) end as academic,
           case when coalesce(att.counted, 0) > 0 then att.attended * 100.0 / att.counted end as attendance
    from c
    join people pp on pp.course_id = c.id
    left join asg on asg.course_id = c.id and asg.student_id = pp.student_id
    left join qz on qz.course_id = c.id and qz.student_id = pp.student_id
    left join att on att.course_id = c.id and att.student_id = pp.student_id
    left join lines l on l.course_id = c.id and l.student_id = pp.student_id
  ),
  final as (
    select calc.*,
           round(case when academic is null then null
                      when w > 0 and attendance is not null then academic * (1 - w / 100) + attendance * w / 100
                      else academic end, 1) as overall
    from calc
  ),
  ins as (
    insert into public.archived_course_grades as g (
      school_id, student_id, program_name, course_id_snapshot, course_title, course_code,
      term_name, term_start_date, term_end_date, teacher_name,
      final_percent, academic_percent, attendance_percent, attendance_weight_percent,
      letter_grade, credits, completed, assignments, last_graded_at, source
    )
    select f.school_id, f.student_id, f.program_name, f.id, coalesce(f.title, 'Course'), f.code,
           coalesce(f.term_name, f.term), f.term_start_date, f.term_end_date, f.teacher_name,
           f.overall, round(f.academic, 1), round(f.attendance, 1), f.w,
           case when f.overall is null then null
                when f.overall >= 90 then 'A' when f.overall >= 80 then 'B'
                when f.overall >= 70 then 'C' when f.overall >= 60 then 'D' else 'F' end,
           f.credits, f.enrolled, coalesce(f.items, '[]'::jsonb), f.last_graded, coalesce(p_source, 'program_purge')
    from final f
    where f.overall is not null or f.items is not null
    on conflict (student_id, course_id_snapshot) do nothing
    returning 1
  )
  select count(*) into v_n from ins;
  return v_n;
end;
$$;

revoke all on function public.archive_course_grades(uuid[], text) from public, anon, authenticated;
grant execute on function public.archive_course_grades(uuid[], text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Every permanent course delete keeps the grades first. FOR EACH ROW,
--    BEFORE: the course's quizzes and attempts (ON DELETE CASCADE) are still
--    there; assignments, enrollments and attendance must already be gone for
--    a plain delete to succeed, so what is left is exactly what the API
--    would have computed. Inside purge_program() the full copy was already
--    taken and this one is a no-op.
create or replace function public.courses_keep_grades_before_delete()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.archive_course_grades(array[old.id], 'course_delete');
  -- Students' work too, for the school's admins (deleted-graded-work.sql).
  if to_regprocedure('public.keep_graded_work_of_courses(uuid[],text,uuid)') is not null then
    execute 'select public.keep_graded_work_of_courses($1, $2, null)' using array[old.id], 'course';
  end if;
  return old;
end;
$$;
revoke all on function public.courses_keep_grades_before_delete() from public, anon, authenticated;

drop trigger if exists courses_keep_grades on public.courses;
create trigger courses_keep_grades
  before delete on public.courses
  for each row execute function public.courses_keep_grades_before_delete();

-- ---------------------------------------------------------------------------
-- 4. purge_program(): identical to program-soft-delete.sql, which now makes
--    the same call. Keep the two in sync.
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

revoke all on function public.purge_program(uuid) from public, anon, authenticated;
grant execute on function public.purge_program(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 5. ONE TUITION CHARGE PER STUDENT AND PRICE PLAN
--    Two enrolments of the same student at the same moment (a double click
--    on Enroll, two admins, parallel bulk approvals) each found "no charge
--    yet" and each created one, so the student was billed twice. The API now
--    serialises these per student; this index makes it hold across server
--    instances too (the API reads back the existing charge on a conflict).
--    Charges marked failed don't count. If your database already holds such
--    duplicates the index is not created and a NOTICE lists how many
--    students are affected: review them in Accounting (void the extra
--    charge), then run this file again.
do $$
declare
  v_dupes bigint;
begin
  if to_regclass('public.tuition_payments_one_per_plan') is not null then
    return;
  end if;
  select count(*) into v_dupes from (
    select student_id, tuition_plan_id
    from public.tuition_payments
    where tuition_plan_id is not null and status <> 'failed' and charge_kind = 'tuition'
    group by student_id, tuition_plan_id
    having count(*) > 1
  ) d;
  if v_dupes > 0 then
    raise notice 'tuition_payments_one_per_plan NOT created: % student/plan pairs already have more than one charge. Void the extra charges, then run final-fixes.sql again.', v_dupes;
  else
    create unique index tuition_payments_one_per_plan
      on public.tuition_payments (student_id, tuition_plan_id)
      where tuition_plan_id is not null and status <> 'failed' and charge_kind = 'tuition';
  end if;
end $$;
