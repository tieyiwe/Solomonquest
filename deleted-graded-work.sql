-- deleted-graded-work.sql
-- A copy of what is lost when a quiz or assignment with students' work goes.
--
-- Run in the Supabase SQL editor AFTER school-money-records.sql, before deploying.
-- Idempotent: safe to run twice. Until it has run, deleting works as before
-- (with the password, without a copy).
--
--   * deleted_graded_work           one row per deleted quiz or assignment: what
--     it was (questions, right answers, instructions), its course, who deleted
--     it and when.
--   * deleted_graded_work_students  one row per student: their answers or
--     submission, grade and feedback, with their name as it stood. It goes with
--     the student's account.
--   * delete_graded_work()          deletes one quiz or assignment. Copy and
--     deletion are one transaction: never one without the other. When students
--     have work on it and that wasn't confirmed, it deletes nothing and says so.
--   * purge_course(), purge_program() and any other way a course is deleted keep
--     the same copies.
--
-- For the school's admins and owner only (Courses > Deleted work); the
-- API's scheduled work deletes the copies, and the files handed in, after
-- one year (lib/deletedWork.ts). Only the API's service role reads or writes them.

create table if not exists public.deleted_graded_work (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.schools(id) on delete cascade,
  kind            text not null constraint deleted_graded_work_kind_check check (kind in ('quiz', 'assignment')),
  item_id         uuid not null,      -- what it was; no link, it is gone
  title           text not null,
  course_ref      uuid,               -- the same
  course_title    text not null default '',
  teacher_name    text,
  content         jsonb not null default '{}'::jsonb,
  students        integer not null default 0,
  graded          integer not null default 0,
  -- How it went: by itself, or with its whole course or program.
  source          text not null constraint deleted_graded_work_source_check check (source in ('item', 'course', 'program')),
  deleted_by      uuid references public.profiles(id) on delete set null,
  deleted_by_name text,
  deleted_at      timestamptz not null default now()
);
create index if not exists deleted_graded_work_school_idx on public.deleted_graded_work (school_id, deleted_at desc);
create index if not exists deleted_graded_work_date_idx on public.deleted_graded_work (deleted_at);

create table if not exists public.deleted_graded_work_students (
  id           uuid primary key default gen_random_uuid(),
  work_id      uuid not null references public.deleted_graded_work(id) on delete cascade,
  student_id   uuid not null references public.profiles(id) on delete cascade,
  student_name text not null,
  data         jsonb not null,
  unique (work_id, student_id)
);
create index if not exists deleted_graded_work_students_student_idx on public.deleted_graded_work_students (student_id);

do $$
declare tbl text;
begin
  foreach tbl in array array['deleted_graded_work', 'deleted_graded_work_students'] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('revoke all on public.%I from anon, authenticated', tbl);
    execute format('grant all on public.%I to service_role', tbl);
  end loop;
end $$;

-- ─── The copy ───────────────────────────────────────────────────────────────
create or replace function public.keep_graded_work(p_kind text, p_ids uuid[], p_source text, p_by uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item uuid;
  v_work uuid;
  v_n integer;
  v_made integer := 0;
begin
  if p_kind not in ('quiz', 'assignment') then
    raise exception 'keep_graded_work: quiz or assignment';
  end if;
  foreach v_item in array coalesce(p_ids, '{}') loop
    if p_kind = 'quiz' then
      if not exists (select 1 from public.quiz_attempts a where a.quiz_id = v_item) then continue; end if;
      insert into public.deleted_graded_work (school_id, kind, item_id, title, course_ref, course_title, teacher_name, content, source, deleted_by, deleted_by_name)
      select c.school_id, 'quiz', q.id, coalesce(q.title, ''), c.id, coalesce(c.title, ''),
             (select nullif(trim(concat_ws(' ', t.first_name, t.last_name)), '') from public.profiles t where t.id = c.teacher_id),
             jsonb_build_object(
               'item', to_jsonb(q) - 'created_by',
               'questions', coalesce((select jsonb_agg(to_jsonb(x) - 'quiz_id' order by x.order_index, x.sort_order, x.created_at) from public.quiz_questions x where x.quiz_id = q.id), '[]'::jsonb),
               -- Questions drawn from a bank for these attempts (the bank stays, but can change).
               'drawn', coalesce((select jsonb_agg(to_jsonb(b) - 'created_by' - 'bank_id') from public.question_bank_questions b
                                   where b.id::text in (select jsonb_array_elements_text(case jsonb_typeof(a.drawn_question_ids) when 'array' then a.drawn_question_ids else '[]'::jsonb end)
                                                          from public.quiz_attempts a where a.quiz_id = q.id)), '[]'::jsonb)),
             p_source, p_by, (select nullif(trim(concat_ws(' ', d.first_name, d.last_name)), '') from public.profiles d where d.id = p_by)
        from public.quizzes q join public.courses c on c.id = q.course_id
       where q.id = v_item and c.school_id is not null
      returning id into v_work;
      if v_work is null then continue; end if;
      insert into public.deleted_graded_work_students (work_id, student_id, student_name, data)
      select v_work, a.student_id, coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), 'Unknown'),
             jsonb_build_object('attempts', jsonb_agg(to_jsonb(a) - 'student_id' - 'quiz_id'
               || jsonb_build_object('rows', (select jsonb_agg(to_jsonb(w) - 'attempt_id') from public.quiz_answers w where w.attempt_id = a.id))
               order by a.started_at nulls first))
        from public.quiz_attempts a join public.profiles p on p.id = a.student_id
       where a.quiz_id = v_item
       group by a.student_id, p.first_name, p.last_name;
      get diagnostics v_n = row_count;
      update public.deleted_graded_work w set students = v_n,
             graded = (select count(distinct a.student_id) from public.quiz_attempts a where a.quiz_id = v_item and a.status in ('submitted', 'graded') and a.score is not null)
       where w.id = v_work;
    else
      if not exists (select 1 from public.submissions s where s.assignment_id = v_item) then continue; end if;
      insert into public.deleted_graded_work (school_id, kind, item_id, title, course_ref, course_title, teacher_name, content, source, deleted_by, deleted_by_name)
      select c.school_id, 'assignment', m.id, coalesce(m.title, ''), c.id, coalesce(c.title, ''),
             (select nullif(trim(concat_ws(' ', t.first_name, t.last_name)), '') from public.profiles t where t.id = c.teacher_id),
             jsonb_build_object('item', to_jsonb(m)), p_source, p_by,
             (select nullif(trim(concat_ws(' ', d.first_name, d.last_name)), '') from public.profiles d where d.id = p_by)
        from public.assignments m join public.courses c on c.id = m.course_id
       where m.id = v_item and c.school_id is not null
      returning id into v_work;
      if v_work is null then continue; end if;
      insert into public.deleted_graded_work_students (work_id, student_id, student_name, data)
      select v_work, s.student_id, coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), 'Unknown'),
             jsonb_build_object('submissions', jsonb_agg(to_jsonb(s) - 'student_id' - 'assignment_id' order by s.submitted_at nulls first),
                                'extension', (select to_jsonb(e) - 'student_id' - 'assignment_id' - 'granted_by' from public.assignment_extensions e where e.assignment_id = v_item and e.student_id = s.student_id limit 1))
        from public.submissions s join public.profiles p on p.id = s.student_id
       where s.assignment_id = v_item
       group by s.student_id, p.first_name, p.last_name;
      get diagnostics v_n = row_count;
      update public.deleted_graded_work w set students = v_n,
             graded = (select count(distinct s.student_id) from public.submissions s where s.assignment_id = v_item and s.grade is not null)
       where w.id = v_work;
    end if;
    v_made := v_made + 1;
    v_work := null;
  end loop;
  return v_made;
end;
$$;

create or replace function public.keep_graded_work_of_courses(p_courses uuid[], p_source text, p_by uuid)
returns integer
language sql
security definer
set search_path = public, pg_temp
as $$
  select public.keep_graded_work('quiz', (select array_agg(q.id) from public.quizzes q where q.course_id = any (p_courses)), p_source, p_by)
       + public.keep_graded_work('assignment', (select array_agg(m.id) from public.assignments m where m.course_id = any (p_courses)), p_source, p_by);
$$;

-- ─── Deleting one ───────────────────────────────────────────────────────────
create or replace function public.delete_graded_work(p_kind text, p_id uuid, p_by uuid, p_confirmed boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_students integer;
  v_copies integer := 0;
begin
  -- Locked: work handed in at this moment waits, and then finds nothing to be handed in to.
  if p_kind = 'quiz' then
    perform 1 from public.quizzes where id = p_id for update;
    if not found then return jsonb_build_object('gone', true); end if;
    select count(distinct a.student_id) into v_students from public.quiz_attempts a where a.quiz_id = p_id;
  elsif p_kind = 'assignment' then
    perform 1 from public.assignments where id = p_id for update;
    if not found then return jsonb_build_object('gone', true); end if;
    select count(distinct s.student_id) into v_students from public.submissions s where s.assignment_id = p_id;
  else
    raise exception 'delete_graded_work: quiz or assignment';
  end if;
  if v_students > 0 then
    if p_confirmed is not true then
      return jsonb_build_object('has_work', v_students);
    end if;
    v_copies := public.keep_graded_work(p_kind, array[p_id], 'item', p_by);
    if v_copies = 0 then
      raise exception 'delete_graded_work: no copy could be made';
    end if;
  end if;
  if p_kind = 'quiz' then
    delete from public.quizzes where id = p_id;
  else
    -- Their transcript lines hang on the submission, and submissions don't go by themselves.
    delete from public.transcripts t using public.submissions s where s.assignment_id = p_id and t.submission_id = s.id;
    delete from public.submissions where assignment_id = p_id;
    delete from public.assignments where id = p_id;
  end if;
  return jsonb_build_object('deleted', true, 'students', v_students, 'copies', v_copies);
end;
$$;

-- ─── The same when a whole course or program goes ───────────────────────────
-- (also in course-delete.sql: keep the two the same)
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

-- (also in final-fixes.sql and program-soft-delete.sql: keep the three the same)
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

-- (also in final-fixes.sql: keep the two the same)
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

do $$
declare f text;
begin
  foreach f in array array[
    'keep_graded_work(text, uuid[], text, uuid)', 'keep_graded_work_of_courses(uuid[], text, uuid)', 'delete_graded_work(text, uuid, uuid, boolean)',
    'purge_course(uuid)', 'purge_program(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
revoke all on function public.courses_keep_grades_before_delete() from public, anon, authenticated;

notify pgrst, 'reload schema';
