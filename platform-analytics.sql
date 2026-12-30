-- platform-analytics.sql
-- PLATFORM ANALYTICS, per school and across all schools (console → Analytics,
-- GET /api/super-admin/analytics/schools). Two report functions that count
-- in the database, one query each, however many schools and rows there are
-- (no per-school or per-row round trips, no 1000-row cut-off):
--
--   platform_school_figures(school ids, from, to, today)
--     one row per school plus one total row (school_id null): people by role
--     (school memberships), new members, people active in the range and in
--     the last 7 days (user_activity_days), courses and published courses,
--     active and new enrolments, applications submitted in the range and
--     their current status, attendance marks in the range.
--   platform_school_monthly(school ids, from, to)
--     the same events per calendar month for the selected schools together.
--
-- Same definitions as the schools' own pages: courses (and their enrolments
-- and attendance) in a program that is in "Deleted programs" don't count, as
-- on the admin dashboard; pending applications are submitted / received /
-- under review / finalizing; attendance rate = (present + late) / (present +
-- late + absent), excused left out (lib/attendanceStats.ts). In the total
-- row, people and active people are distinct accounts (someone in two
-- schools counts once); the per-role numbers are memberships.
--
-- Tuition (billed, collected, outstanding) and at-risk students are computed
-- by the API from the ledger and the at-risk report, as on each school's own
-- pages. Archived (deleted) schools are left out by the API before it calls
-- these functions.
--
-- Run in the Supabase SQL editor AFTER user-activity.sql, school-memberships
-- .sql and program-soft-delete.sql. Idempotent: safe to re-run. Server only
-- (revoked from anon/authenticated, like the other report functions).

create or replace function public.platform_school_figures(
  p_school_ids uuid[],
  p_from date,
  p_to date,
  p_today date
) returns table(
  school_id uuid,
  people bigint,
  admins bigint,
  teachers bigint,
  staff bigint,
  students bigint,
  parents bigint,
  new_members bigint,
  active_people bigint,
  active_7d bigint,
  courses bigint,
  published_courses bigint,
  active_enrollments bigint,
  new_enrollments bigint,
  apps_submitted bigint,
  apps_approved bigint,
  apps_rejected bigint,
  apps_pending bigint,
  att_present bigint,
  att_late bigint,
  att_absent bigint,
  att_excused bigint
)
language sql
stable
set search_path = public, pg_temp
as $$
  with ids as (
    select distinct x as id from unnest(p_school_ids) as x
  ),
  members as (
    select m.school_id as sid,
           count(distinct m.user_id) as people, -- a person once, whatever roles they hold (several-roles.sql)
           count(*) filter (where m.role = 'admin') as admins,
           count(*) filter (where m.role = 'teacher') as teachers,
           count(*) filter (where m.role = 'staff') as staff,
           count(*) filter (where m.role = 'student') as students,
           count(*) filter (where m.role = 'parent') as parents,
           count(*) filter (where m.first_role and m.member_since >= p_from and m.member_since < p_to + 1) as new_members
    from (
      select r.user_id, r.school_id, r.role, sm.created_at as member_since,
             row_number() over (partition by r.user_id, r.school_id order by r.role) = 1 as first_role
        from public.school_member_roles r
        join public.school_memberships sm on sm.user_id = r.user_id and sm.school_id = r.school_id
       where r.school_id = any (p_school_ids)
    ) m
    where m.school_id = any (p_school_ids)
    group by grouping sets ((m.school_id), ())
  ),
  activity as (
    select d.school_id as sid,
           count(distinct d.user_id) filter (where d.day between p_from and p_to) as active_people,
           count(distinct d.user_id) filter (where d.day between p_today - 6 and p_today) as active_7d
    from public.user_activity_days d
    where d.school_id = any (p_school_ids)
      and (d.day between p_from and p_to or d.day between p_today - 6 and p_today)
    group by grouping sets ((d.school_id), ())
  ),
  live_courses as (
    select c.id, c.school_id, c.is_published
    from public.courses c
    left join public.programs pr on pr.id = c.program_id
    where c.school_id = any (p_school_ids)
      and pr.deleted_at is null
  ),
  course_counts as (
    select lc.school_id as sid,
           count(*) as courses,
           count(*) filter (where lc.is_published) as published_courses
    from live_courses lc
    group by grouping sets ((lc.school_id), ())
  ),
  enrol as (
    select lc.school_id as sid,
           count(*) filter (where e.status = 'active') as active_enrollments,
           count(*) filter (where e.enrolled_at >= p_from and e.enrolled_at < p_to + 1) as new_enrollments
    from public.course_enrollments e
    join live_courses lc on lc.id = e.course_id
    group by grouping sets ((lc.school_id), ())
  ),
  apps as (
    select a.school_id as sid,
           count(*) as apps_submitted,
           count(*) filter (where a.status = 'approved') as apps_approved,
           count(*) filter (where a.status = 'rejected') as apps_rejected,
           count(*) filter (where a.status in ('submitted', 'received', 'under_review', 'finalizing')) as apps_pending
    from public.student_applications a
    where a.school_id = any (p_school_ids)
      and a.created_at >= p_from and a.created_at < p_to + 1
    group by grouping sets ((a.school_id), ())
  ),
  att as (
    select lc.school_id as sid,
           count(*) filter (where t.status = 'present') as att_present,
           count(*) filter (where t.status = 'late') as att_late,
           count(*) filter (where t.status = 'absent') as att_absent,
           count(*) filter (where t.status = 'excused') as att_excused
    from public.attendance t
    join live_courses lc on lc.id = t.course_id
    where t.session_date between p_from and p_to
    group by grouping sets ((lc.school_id), ())
  ),
  keys as (
    select id from ids
    union all
    select null::uuid
  )
  select k.id,
         coalesce(m.people, 0)::bigint,
         coalesce(m.admins, 0)::bigint,
         coalesce(m.teachers, 0)::bigint,
         coalesce(m.staff, 0)::bigint,
         coalesce(m.students, 0)::bigint,
         coalesce(m.parents, 0)::bigint,
         coalesce(m.new_members, 0)::bigint,
         coalesce(a.active_people, 0)::bigint,
         coalesce(a.active_7d, 0)::bigint,
         coalesce(cc.courses, 0)::bigint,
         coalesce(cc.published_courses, 0)::bigint,
         coalesce(e.active_enrollments, 0)::bigint,
         coalesce(e.new_enrollments, 0)::bigint,
         coalesce(ap.apps_submitted, 0)::bigint,
         coalesce(ap.apps_approved, 0)::bigint,
         coalesce(ap.apps_rejected, 0)::bigint,
         coalesce(ap.apps_pending, 0)::bigint,
         coalesce(t.att_present, 0)::bigint,
         coalesce(t.att_late, 0)::bigint,
         coalesce(t.att_absent, 0)::bigint,
         coalesce(t.att_excused, 0)::bigint
  from keys k
  left join members m on m.sid is not distinct from k.id
  left join activity a on a.sid is not distinct from k.id
  left join course_counts cc on cc.sid is not distinct from k.id
  left join enrol e on e.sid is not distinct from k.id
  left join apps ap on ap.sid is not distinct from k.id
  left join att t on t.sid is not distinct from k.id;
$$;

create or replace function public.platform_school_monthly(
  p_school_ids uuid[],
  p_from date,
  p_to date
) returns table(
  month date,
  new_members bigint,
  active_people bigint,
  new_enrollments bigint,
  apps_submitted bigint,
  apps_approved bigint,
  apps_rejected bigint,
  att_present bigint,
  att_late bigint,
  att_absent bigint,
  att_excused bigint
)
language sql
stable
set search_path = public, pg_temp
as $$
  with months as (
    select gs::date as month
    from generate_series(date_trunc('month', p_from::timestamp), date_trunc('month', p_to::timestamp), interval '1 month') gs
  ),
  live_courses as (
    select c.id
    from public.courses c
    left join public.programs pr on pr.id = c.program_id
    where c.school_id = any (p_school_ids)
      and pr.deleted_at is null
  ),
  members as (
    select date_trunc('month', m.created_at)::date as month, count(*) as n
    from public.school_memberships m
    where m.school_id = any (p_school_ids)
      and m.created_at >= p_from and m.created_at < p_to + 1
    group by 1
  ),
  activity as (
    select date_trunc('month', d.day)::date as month, count(distinct d.user_id) as n
    from public.user_activity_days d
    where d.school_id = any (p_school_ids)
      and d.day between p_from and p_to
    group by 1
  ),
  enrol as (
    select date_trunc('month', e.enrolled_at)::date as month, count(*) as n
    from public.course_enrollments e
    join live_courses lc on lc.id = e.course_id
    where e.enrolled_at >= p_from and e.enrolled_at < p_to + 1
    group by 1
  ),
  apps as (
    select date_trunc('month', a.created_at)::date as month,
           count(*) as submitted,
           count(*) filter (where a.status = 'approved') as approved,
           count(*) filter (where a.status = 'rejected') as rejected
    from public.student_applications a
    where a.school_id = any (p_school_ids)
      and a.created_at >= p_from and a.created_at < p_to + 1
    group by 1
  ),
  att as (
    select date_trunc('month', t.session_date)::date as month,
           count(*) filter (where t.status = 'present') as present,
           count(*) filter (where t.status = 'late') as late,
           count(*) filter (where t.status = 'absent') as absent,
           count(*) filter (where t.status = 'excused') as excused
    from public.attendance t
    join live_courses lc on lc.id = t.course_id
    where t.session_date between p_from and p_to
    group by 1
  )
  select mo.month,
         coalesce(m.n, 0)::bigint,
         coalesce(a.n, 0)::bigint,
         coalesce(e.n, 0)::bigint,
         coalesce(ap.submitted, 0)::bigint,
         coalesce(ap.approved, 0)::bigint,
         coalesce(ap.rejected, 0)::bigint,
         coalesce(t.present, 0)::bigint,
         coalesce(t.late, 0)::bigint,
         coalesce(t.absent, 0)::bigint,
         coalesce(t.excused, 0)::bigint
  from months mo
  left join members m on m.month = mo.month
  left join activity a on a.month = mo.month
  left join enrol e on e.month = mo.month
  left join apps ap on ap.month = mo.month
  left join att t on t.month = mo.month
  order by mo.month;
$$;

revoke execute on function public.platform_school_figures(uuid[], date, date, date) from public, anon, authenticated;
revoke execute on function public.platform_school_monthly(uuid[], date, date) from public, anon, authenticated;
grant execute on function public.platform_school_figures(uuid[], date, date, date) to service_role;
grant execute on function public.platform_school_monthly(uuid[], date, date) to service_role;
