-- course-leavers.sql
-- The grades of a student who left a course, as they were that day (owner's
-- decision, 2026-12-26). Run by hand in the Supabase SQL editor. Safe to run twice.
--
-- "Left" is: the enrolment stopped being active (dropped, which is also what
-- happens when somebody is removed from the school), or was taken away while
-- the course and the student are still there. A suspended student is still
-- enrolled and hasn't left; finishing a course doesn't end the enrolment
-- either. The date wasn't recorded anywhere: it is now, by this trigger, so
-- whatever part of the app (or a migration) ends an enrolment, it is kept.
--
-- The teacher sees these copies for a year, read only
-- (LEAVER_GRADES_DAYS in artifacts/api-server/src/lib/courseLeavers.ts), then
-- the daily cleanup deletes them. The student's own records are not touched.
-- A student who comes back into the course has their copy removed: they are in
-- the gradebook again.

create table if not exists public.course_leavers (
  course_id uuid not null references public.courses(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  left_at timestamptz not null default now(),
  -- Null: the copy could not be made (the page says so).
  grades jsonb,
  primary key (course_id, student_id)
);
create index if not exists course_leavers_student_idx on public.course_leavers (student_id);
create index if not exists course_leavers_left_at_idx on public.course_leavers (left_at);

alter table public.course_leavers enable row level security;
revoke all on table public.course_leavers from anon, authenticated;
grant all on table public.course_leavers to service_role;

-- One student's grades in one course right now, by the rules of
-- computeCourseGrade() (lib/gradingEngine.ts) and archive_course_grades():
-- published work with points, the latest handed-in attempt of a published
-- quiz, attendance by the course's weight, one decimal.
create or replace function public.sq_course_grades_now(p_course uuid, p_student uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with c as (
    select coalesce(attendance_weight_percent, 0)::numeric as w from public.courses where id = p_course
  ),
  a as (
    select a.id, a.title, a.points_possible, a.due_date, s.grade, s.submitted_at
      from public.assignments a
      left join public.submissions s on s.assignment_id = a.id and s.student_id = p_student
     where a.course_id = p_course and a.is_published is true
  ),
  -- A quiz whose latest attempt still waits for a teacher's mark is left out
  -- (owner's decision, 2026-12-30): its written answers would count as 0.
  q as (
    select distinct on (q.id) q.id, q.title, qa.earned_points, qa.total_points, qa.submitted_at,
           qa.status = 'submitted' and coalesce(qa.graded_answers @> '[{"manual": true, "score": null}]'::jsonb, false) as waiting
      from public.quizzes q
      join public.quiz_attempts qa on qa.quiz_id = q.id and qa.student_id = p_student and qa.status in ('submitted', 'graded')
     where q.course_id = p_course and q.is_published is true
     order by q.id, qa.submitted_at desc
  ),
  pts as (
    select coalesce((select sum(grade) from a where grade is not null and coalesce(points_possible, 0) > 0), 0)
         + coalesce((select sum(coalesce(earned_points, 0)) from q where coalesce(total_points, 0) > 0 and not waiting), 0) as earned,
           coalesce((select sum(points_possible) from a where grade is not null and coalesce(points_possible, 0) > 0), 0)
         + coalesce((select sum(total_points) from q where coalesce(total_points, 0) > 0 and not waiting), 0) as possible
  ),
  att as (
    select count(*) filter (where status in ('present', 'late')) as attended,
           count(*) filter (where status in ('present', 'late', 'absent')) as counted
      from public.attendance where course_id = p_course and student_id = p_student
  ),
  pct as (
    select case when pts.possible > 0 then pts.earned * 100.0 / pts.possible end as academic,
           case when att.counted > 0 then att.attended * 100.0 / att.counted end as attendance,
           (select w from c) as w
      from pts, att
  )
  select jsonb_build_object(
    'average', round(case when academic is null then null
                          when w > 0 and attendance is not null then academic * (1 - w / 100) + attendance * w / 100
                          else academic end, 1),
    'attendance', round(attendance, 1),
    'assignments', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'title', title, 'pointsPossible', points_possible, 'grade', grade, 'submittedAt', submitted_at)
                                              order by due_date nulls last, title, id) from a), '[]'::jsonb),
    'quizzes', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'title', title, 'pointsPossible', total_points, 'grade', case when not waiting then earned_points end, 'waiting', waiting, 'submittedAt', submitted_at)
                                          order by submitted_at, id) from q), '[]'::jsonb)
  ) from pct;
$$;
revoke all on function public.sq_course_grades_now(uuid, uuid) from public, anon, authenticated;
grant execute on function public.sq_course_grades_now(uuid, uuid) to service_role;

create or replace function public.sq_course_leaver_kept()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_grades jsonb;
begin
  if tg_op <> 'DELETE' and new.status = 'active' then
    -- In the course (again): in the gradebook, not among those who left.
    delete from public.course_leavers where course_id = new.course_id and student_id = new.student_id;
    return null;
  end if;
  if tg_op = 'INSERT' or old.status is distinct from 'active' then return null; end if;
  -- The course or the account is being deleted: nothing to keep it for.
  if not exists (select 1 from public.courses where id = old.course_id)
     or not exists (select 1 from public.profiles where id = old.student_id) then
    return null;
  end if;
  -- Leaving must never fail because of the copy.
  begin
    v_grades := public.sq_course_grades_now(old.course_id, old.student_id);
  exception when others then
    raise warning 'course-leavers: no copy of the grades of % in %: %', old.student_id, old.course_id, sqlerrm;
  end;
  insert into public.course_leavers (course_id, student_id, left_at, grades)
  values (old.course_id, old.student_id, now(), v_grades)
  on conflict (course_id, student_id) do update set left_at = excluded.left_at, grades = excluded.grades;
  return null;
end;
$$;
revoke all on function public.sq_course_leaver_kept() from public, anon, authenticated;

drop trigger if exists course_leaver_kept on public.course_enrollments;
create trigger course_leaver_kept
  after insert or update of status or delete on public.course_enrollments
  for each row execute function public.sq_course_leaver_kept();

-- Those who had left before this file: only where the audit log says when
-- (removed from this school within the last year). Their copy is made from the
-- records as they are today, which nothing changes after a student has left
-- except a teacher grading old work. Without a date nobody can say when the
-- year is over, so they are not shown to teachers; admins find their records
-- where they always did.
insert into public.course_leavers (course_id, student_id, left_at, grades)
select e.course_id, e.student_id, x.left_at, public.sq_course_grades_now(e.course_id, e.student_id)
  from public.course_enrollments e
  join public.courses c on c.id = e.course_id
  cross join lateral (
    select max(l.created_at) as left_at from public.platform_audit_log l
     where l.action = 'user.removed_from_school' and l.target_id::text = e.student_id::text
       and l.metadata ->> 'schoolId' = c.school_id::text
  ) x
 where e.status = 'dropped' and x.left_at > now() - interval '365 days'
on conflict (course_id, student_id) do nothing;

notify pgrst, 'reload schema';
