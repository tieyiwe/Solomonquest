-- =============================================================
-- SolomonQuest: what the owner decided after the sweep of 2026-12-31
--
-- Run in the Supabase SQL editor BEFORE deploying the new version, after
-- several-roles.sql. Safe to run more than once. The version that is live now
-- keeps working after it.
-- =============================================================

-- ─── 1. Two courses with one code (decision 8) ──────────────────────────────
-- Within a school a course code is used once, whatever its capitals and the
-- spaces around it. Courses without a code: as many as one likes.
--
-- A trigger and not a unique index: schools that already have two courses with
-- one code keep both (an index could not even be made), and each can be
-- changed as long as its code isn't. A course is checked when it is made, and
-- when its code (or its school) changes.
--
-- A course of a program in Deleted programs keeps its code for the days it can
-- be restored: restoring changes no course, so it always works, and can't
-- bring a second one back. Archived schools keep theirs in the same way.

-- The code as it is compared: null when there is none.
create or replace function public.sq_course_code_key(p_code text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select nullif(lower(normalize(regexp_replace(p_code, '^[\s\u00a0\ufeff]+|[\s\u00a0\ufeff]+$', '', 'g'), NFC)), '');
$$;

create or replace function public.sq_course_code_once()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_key text := public.sq_course_code_key(new.code);
  v_other record;
begin
  if v_key is null or new.school_id is null then return new; end if;
  if tg_op = 'UPDATE' and v_key is not distinct from public.sq_course_code_key(old.code) and new.school_id is not distinct from old.school_id then
    return new;
  end if;
  -- Two at the same moment: the second waits here until the first is saved, and then finds it.
  perform pg_advisory_xact_lock(hashtextextended('sq_course_code:' || new.school_id::text || ':' || v_key, 0));
  select c.id, c.title into v_other
    from public.courses c
   where c.school_id = new.school_id and c.id <> new.id and public.sq_course_code_key(c.code) = v_key
   order by c.created_at, c.id
   limit 1;
  if found then
    raise exception 'course_code_taken' using errcode = 'unique_violation', detail = v_other.id::text;
  end if;
  return new;
end;
$$;

drop trigger if exists sq_course_code_once on public.courses;
create trigger sq_course_code_once
  before insert or update of code, school_id on public.courses
  for each row execute function public.sq_course_code_once();

create index if not exists courses_school_code_key_idx on public.courses (school_id, public.sq_course_code_key(code));

-- Only the trigger uses them.
revoke all on function public.sq_course_code_once() from public, anon, authenticated;
revoke all on function public.sq_course_code_key(text) from public, anon, authenticated;
grant execute on function public.sq_course_code_key(text) to service_role;

-- ─── 2. A suspension over a disputed payment (decision 5) ───────────────────
-- The person is closed out as a student and as a parent (payment-disputes.sql).
-- If they also teach or work in the school, their work goes on: what the
-- database lets a signed-in browser read (live chat) and upload follows the
-- role they are using.
--
-- The functions are the same, word for word, as in rls-lockdown.sql,
-- payment-disputes.sql and storage-buckets.sql, so running those again
-- changes nothing.

create or replace function public.current_user_role()
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_prof jsonb;
begin
  if auth.uid() is null then return null; end if;
  select to_jsonb(p) into v_prof from public.profiles p where p.id = auth.uid();
  if v_prof is null or coalesce((v_prof->>'is_suspended')::boolean, false) then
    return null;
  end if;
  -- Suspended by the school they are in (payment-disputes.sql): closed as a
  -- student or parent. sq-work-roles: someone who also works there keeps their work.
  if coalesce(v_prof->>'role', '') not in ('admin', 'teacher', 'staff')
     and to_regclass('public.school_member_suspensions') is not null then
    if exists (select 1 from public.school_member_suspensions x
                where x.user_id = auth.uid() and x.school_id::text = v_prof->>'school_id') then
      return null;
    end if;
  end if;
  return v_prof->>'role';
end;
$$;

create or replace function public.current_user_school_id()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_prof jsonb;
begin
  if auth.uid() is null then return null; end if;
  select to_jsonb(p) into v_prof from public.profiles p where p.id = auth.uid();
  if v_prof is null or coalesce((v_prof->>'is_suspended')::boolean, false) then
    return null;
  end if;
  -- Suspended by the school they are in (payment-disputes.sql): closed as a
  -- student or parent. sq-work-roles: someone who also works there keeps their work.
  if coalesce(v_prof->>'role', '') not in ('admin', 'teacher', 'staff')
     and to_regclass('public.school_member_suspensions') is not null then
    if exists (select 1 from public.school_member_suspensions x
                where x.user_id = auth.uid() and x.school_id::text = v_prof->>'school_id') then
      return null;
    end if;
  end if;
  return nullif(v_prof->>'school_id', '')::uuid;
end;
$$;

create or replace function public.sq_storage_can_manage_school(p_school_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_prof jsonb;
  v_school jsonb;
begin
  if auth.uid() is null or p_school_id is null then return false; end if;
  select to_jsonb(p) into v_prof from public.profiles p where p.id = auth.uid();
  if v_prof is null or coalesce((v_prof->>'is_suspended')::boolean, false) then return false; end if;
  if v_prof->>'role' = 'super_admin' then return true; end if;
  if v_prof->>'role' is distinct from 'admin' or v_prof->>'school_id' is distinct from p_school_id then return false; end if;
  -- sq-work-roles: a suspension by the school (payment-disputes.sql) closes the
  -- student and parent sides only; these are for admins and teachers.
  select to_jsonb(s) into v_school from public.schools s where s.id::text = p_school_id;
  return v_school is not null
     and coalesce((v_school->>'is_active')::boolean, true)
     and nullif(v_school->>'deleted_at', '') is null;
end;
$$;

create or replace function public.sq_storage_can_manage_course(p_course_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_prof jsonb;
  v_course jsonb;
  v_school jsonb;
begin
  if auth.uid() is null or p_course_id is null then return false; end if;
  select to_jsonb(p) into v_prof from public.profiles p where p.id = auth.uid();
  if v_prof is null or coalesce((v_prof->>'is_suspended')::boolean, false) then return false; end if;
  select to_jsonb(c) into v_course from public.courses c where c.id::text = p_course_id;
  if v_course is null then return false; end if;
  if v_prof->>'role' = 'super_admin' then return true; end if;
  if v_prof->>'school_id' is null or v_prof->>'school_id' is distinct from v_course->>'school_id' then return false; end if;
  -- sq-work-roles: a suspension by the school (payment-disputes.sql) closes the
  -- student and parent sides only; these are for admins and teachers.
  if not (v_prof->>'role' = 'admin'
          or (v_prof->>'role' = 'teacher' and v_course->>'teacher_id' = auth.uid()::text)) then
    return false;
  end if;
  select to_jsonb(s) into v_school from public.schools s where s.id::text = v_course->>'school_id';
  return v_school is not null
     and coalesce((v_school->>'is_active')::boolean, true)
     and nullif(v_school->>'deleted_at', '') is null;
end;
$$;

revoke all on function public.sq_storage_can_manage_school(text) from public, anon;
revoke all on function public.sq_storage_can_manage_course(text) from public, anon;
grant execute on function public.sq_storage_can_manage_school(text) to authenticated;
grant execute on function public.sq_storage_can_manage_course(text) to authenticated;

notify pgrst, 'reload schema';
