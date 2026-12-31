-- Run in the Supabase SQL editor, AFTER purge-tools.sql, user-activity.sql
-- and school-creation-requests.sql (it is the last file in the run order).
--
-- SCHOOL MEMBERSHIPS (one account, several schools)
-- ==================================================
-- Until now an account belonged to exactly one school (profiles.school_id +
-- profiles.role). Owners who run several schools, or a teacher who teaches
-- at two, needed a separate account per school.
--
--   * school_memberships   — one row per (account, school) with the role the
--     person has in THAT school. profiles.school_id / profiles.role stay as
--     the ACTIVE school and role, so every existing API route keeps scoping
--     by them unchanged. POST /api/me/active-school switches the active
--     school to another of the caller's memberships.
--   * Backfill: one row per existing profile with a school (its current
--     school and role), plus an admin row for each school's owner (unless
--     the owner already has a row for that school, or is a super admin).
--   * Kept in sync by triggers, whatever code path writes the profile:
--       - a profile getting a school/role (invite accepted, school joined,
--         admission approved, role changed, school request approved...)
--         adds or updates the membership for that school;
--       - a school getting an owner (created, ownership transferred) gives
--         the owner an admin membership if they had none;
--       - a membership being removed (school purged, removed from a school)
--         moves the person's active school to one of their remaining
--         schools, if they have one.
--     The API writes the same rows itself too (duplicates are harmless).
--   * Deleting an account (purge_user / purge_test_users) or a school
--     (purge_school) removes its memberships: both foreign keys are
--     ON DELETE CASCADE and sq_purge_rows treats them as "belongs to".
--   * RLS on with no policies; the browser roles have no grants
--     (rls-lockdown.sql convention). Only the API's service role reads it.
--
-- Also here:
--   * school_creation_requests gets the owner's preferred web address
--     (requested_slug) and a few details about the school, shown to the
--     super admin who approves it.
--   * school_overview_counts(): the per-school figures for an owner's
--     "All my schools" page, in one query for all their schools.
--
-- Idempotent: safe to re-run.

-- ─── 1. Table ───────────────────────────────────────────────────────────────
create table if not exists public.school_memberships (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  school_id  uuid not null references public.schools(id) on delete cascade,
  role       text not null check (role in ('admin', 'teacher', 'staff', 'student', 'parent')),
  created_at timestamptz not null default now(),
  primary key (user_id, school_id)
);

create index if not exists school_memberships_school_role_idx
  on public.school_memberships (school_id, role);

alter table public.school_memberships enable row level security;
revoke all on table public.school_memberships from anon, authenticated;

-- ─── 2. Backfill ────────────────────────────────────────────────────────────
insert into public.school_memberships (user_id, school_id, role)
select p.id, p.school_id, p.role
from public.profiles p
join public.schools s on s.id = p.school_id
where p.role in ('admin', 'teacher', 'staff', 'student', 'parent')
on conflict (user_id, school_id) do nothing;

insert into public.school_memberships (user_id, school_id, role)
select s.owner_id, s.id, 'admin'
from public.schools s
join public.profiles p on p.id = s.owner_id
where coalesce(p.role, '') <> 'super_admin'
on conflict (user_id, school_id) do nothing;

-- ─── 2b. Every role a person holds in a school (several-roles.sql) ─────────
-- school_memberships.role is the one they are USING there. The same text is
-- in several-roles.sql, so this older file never undoes it.
create table if not exists public.school_member_roles (
  user_id    uuid not null,
  school_id  uuid not null,
  role       text not null check (role in ('admin', 'teacher', 'staff', 'student', 'parent')),
  created_at timestamptz not null default now(),
  primary key (user_id, school_id, role),
  -- To the membership only (no key to profiles or schools: PostgREST would see
  -- a second way between those tables and refuse the reads that join them).
  constraint school_member_roles_member_fkey
    foreign key (user_id, school_id) references public.school_memberships (user_id, school_id) on delete cascade
);
create index if not exists school_member_roles_school_role_idx on public.school_member_roles (school_id, role);
alter table public.school_member_roles enable row level security;
revoke all on table public.school_member_roles from anon, authenticated;
grant select, insert, update, delete on table public.school_member_roles to service_role;

-- A membership comes: its role is held. Its role changes: a role they hold
-- already is only a switch (nothing is lost, nothing is gained); any other is
-- the old one replaced, as it always was.
create or replace function public.sq_member_roles_follow()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' then
    if new.role is not distinct from old.role then
      return null;
    end if;
    if exists (select 1 from public.school_member_roles r where r.user_id = new.user_id and r.school_id = new.school_id and r.role = new.role) then
      return null;
    end if;
    delete from public.school_member_roles r where r.user_id = new.user_id and r.school_id = new.school_id and r.role = old.role;
  end if;
  insert into public.school_member_roles (user_id, school_id, role, created_at)
  values (new.user_id, new.school_id, new.role, case when tg_op = 'INSERT' then coalesce(new.created_at, now()) else now() end)
  on conflict do nothing;
  return null;
end;
$$;
drop trigger if exists sq_member_roles_follow on public.school_memberships;
create trigger sq_member_roles_follow
  after insert or update of role on public.school_memberships
  for each row execute function public.sq_member_roles_follow();
revoke execute on function public.sq_member_roles_follow() from public, anon, authenticated;

-- Everyone who has a role today holds it.
insert into public.school_member_roles (user_id, school_id, role, created_at)
select m.user_id, m.school_id, m.role, coalesce(m.created_at, now()) from public.school_memberships m
where m.role in ('admin', 'teacher', 'staff', 'student', 'parent')
on conflict do nothing;

-- ─── 3. Sync triggers ───────────────────────────────────────────────────────
-- A profile's active school + role is always one of its memberships.
create or replace function public.sq_membership_from_profile()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.school_id is not null and new.role in ('admin', 'teacher', 'staff', 'student', 'parent') then
    insert into public.school_memberships (user_id, school_id, role)
    values (new.id, new.school_id, new.role)
    on conflict (user_id, school_id) do update set role = excluded.role
      where public.school_memberships.role is distinct from excluded.role;
  end if;
  return null;
end;
$$;

drop trigger if exists sq_membership_from_profile on public.profiles;
create trigger sq_membership_from_profile
  after insert or update of school_id, role on public.profiles
  for each row execute function public.sq_membership_from_profile();

-- A school's owner is an admin of it (unless they are a super admin, who is
-- never scoped to a school, or already have a role there).
create or replace function public.sq_membership_from_owner()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.owner_id is not null then
    insert into public.school_memberships (user_id, school_id, role)
    select p.id, new.id, 'admin'
    from public.profiles p
    where p.id = new.owner_id and coalesce(p.role, '') not in ('super_admin', 'platform_supervisor')
    on conflict (user_id, school_id) do nothing;
  end if;
  return null;
end;
$$;

drop trigger if exists sq_membership_from_owner on public.schools;
create trigger sq_membership_from_owner
  after insert or update of owner_id on public.schools
  for each row execute function public.sq_membership_from_owner();

-- Losing the active school's membership moves the person to another of
-- their schools, if any: an OPEN one first (then a suspended one, then a
-- deleted one), by name. Runs after the deleting statement, so during
-- purge_school / purge_user every row of the same statement is already gone
-- and is never picked. Test Mode (granted by one school, kept on the account)
-- never outlives a membership. The same function is in
-- membership-lifecycle.sql: keep the two the same.
create or replace function public.sq_membership_removed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_next record;
begin
  select m.school_id, m.role into v_next
  from public.school_memberships m
  join public.schools s on s.id = m.school_id
  where m.user_id = old.user_id
  -- An open school first, then a suspended one, then a deleted (archived) one.
  order by (s.deleted_at is null) desc, (coalesce(s.is_active, true)) desc, s.name, s.id
  limit 1;
  if found then
    update public.profiles
      set school_id = v_next.school_id, role = v_next.role
      where id = old.user_id
        and (school_id is null or school_id = old.school_id)
        and coalesce(role, '') not in ('super_admin', 'platform_supervisor');
  end if;
  -- Test Mode is granted by one school: it never outlives a membership.
  begin
    update public.profiles
       set test_mode_enabled = false, test_mode_admin_access = false
     where id = old.user_id
       and (test_mode_enabled or test_mode_admin_access);
  exception when undefined_column then
    null; -- test-mode-admin-access.sql not run: nothing to take off
  end;
  return null;
end;
$$;

drop trigger if exists sq_membership_removed on public.school_memberships;
create trigger sq_membership_removed
  after delete on public.school_memberships
  for each row execute function public.sq_membership_removed();

revoke execute on function public.sq_membership_from_profile() from public, anon, authenticated;
revoke execute on function public.sq_membership_from_owner() from public, anon, authenticated;
revoke execute on function public.sq_membership_removed() from public, anon, authenticated;

-- ─── 4. School creation requests: web address + details ─────────────────────
do $$
begin
  if to_regclass('public.school_creation_requests') is not null then
    alter table public.school_creation_requests add column if not exists requested_slug text;
    alter table public.school_creation_requests add column if not exists country text;
    alter table public.school_creation_requests add column if not exists website text;
    alter table public.school_creation_requests add column if not exists expected_students integer;
    alter table public.school_creation_requests add column if not exists default_locale text;
  end if;
end $$;

-- ─── 5. "All my schools" figures ────────────────────────────────────────────
-- One row per school id passed in. The API only passes schools the caller
-- administers. Active-user figures come from school_overview_activity().
create or replace function public.school_overview_counts(
  p_school_ids uuid[],
  p_month_start date,
  p_today date,
  p_online_since timestamptz
) returns table(
  school_id uuid,
  students bigint,
  teachers bigint,
  active_courses bigint,
  pending_applications bigint,
  new_enrolments bigint,
  online_now bigint
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  with ids as (select unnest(p_school_ids) as id),
  members as (
    -- Everyone who holds the role, whichever one they are using (several-roles.sql).
    select m.school_id as sid,
           count(*) filter (where m.role = 'student') as students,
           count(*) filter (where m.role = 'teacher') as teachers
    from public.school_member_roles m
    where m.school_id = any (p_school_ids)
    group by m.school_id
  ),
  courses as (
    select c.school_id as sid, count(*) as n
    from public.courses c
    where c.school_id = any (p_school_ids) and c.is_published
    group by c.school_id
  ),
  apps as (
    select a.school_id as sid, count(*) as n
    from public.student_applications a
    where a.school_id = any (p_school_ids)
      and a.status in ('submitted', 'received', 'under_review', 'finalizing')
    group by a.school_id
  ),
  enrol as (
    select c.school_id as sid, count(*) as n
    from public.course_enrollments e
    join public.courses c on c.id = e.course_id
    where c.school_id = any (p_school_ids) and e.enrolled_at >= p_month_start
    group by c.school_id
  ),
  online as (
    select p.school_id as sid, count(*) as n
    from public.profiles p
    where p.school_id = any (p_school_ids) and p.online_at >= p_online_since
    group by p.school_id
  )
  select ids.id,
         coalesce(members.students, 0)::bigint,
         coalesce(members.teachers, 0)::bigint,
         coalesce(courses.n, 0)::bigint,
         coalesce(apps.n, 0)::bigint,
         coalesce(enrol.n, 0)::bigint,
         coalesce(online.n, 0)::bigint
  from ids
  left join members on members.sid = ids.id
  left join courses on courses.sid = ids.id
  left join apps on apps.sid = ids.id
  left join enrol on enrol.sid = ids.id
  left join online on online.sid = ids.id;
end;
$$;

-- Unique active users per school: today, the last 7 days and the last 30
-- days (UTC), from user_activity_days.
create or replace function public.school_overview_activity(
  p_school_ids uuid[],
  p_today date
) returns table(school_id uuid, active_today bigint, active_7d bigint, active_30d bigint)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if to_regclass('public.user_activity_days') is null then
    return;
  end if;
  return query
  select d.school_id,
         count(distinct d.user_id) filter (where d.day = p_today),
         count(distinct d.user_id) filter (where d.day > p_today - 7),
         count(distinct d.user_id)
  from public.user_activity_days d
  where d.school_id = any (p_school_ids) and d.day > p_today - 30 and d.day <= p_today
  group by d.school_id;
end;
$$;

revoke execute on function public.school_overview_counts(uuid[], date, date, timestamptz) from public, anon, authenticated;
revoke execute on function public.school_overview_activity(uuid[], date) from public, anon, authenticated;
