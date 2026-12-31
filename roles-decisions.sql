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

notify pgrst, 'reload schema';
