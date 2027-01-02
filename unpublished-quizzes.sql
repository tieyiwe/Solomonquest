-- SolomonQuest: an unpublished quiz counts in no grade (owner's decision, 2026-12-26).
-- Run by hand in the Supabase SQL editor. Safe to run twice.
--
-- The app leaves unpublished quizzes out of every grade it works out, as it
-- always did with unpublished assignments. This is the one calculation made
-- in the database: the copy of each student's final grade kept when a course
-- or program is deleted for good (archive_course_grades, final-fixes.sql).
-- The only change to it: "and q.is_published is true". Copies made earlier
-- are records of that day and are not touched.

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

notify pgrst, 'reload schema';
