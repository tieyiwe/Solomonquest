-- school-assist.sql
-- "SCHOOL ASSIST" for the platform console: a super admin opens any school
-- and works in it as its admin, with the owner's powers, to help its people.
--
-- Run in the Supabase SQL editor AFTER platform-view-sessions.sql.
-- Idempotent: safe to run twice. Until it has run, "Assist this school"
-- answers that this file is needed; everything else keeps working.
--
-- An assist session is a row of platform_view_sessions with mode = 'assist'
-- (artifacts/api-server/src/lib/viewSession.ts). Every existing and every
-- "View school (read only)" row is mode = 'view', which can change nothing.
-- The mode is fixed when the row is created and never changes: a trigger
-- refuses it, so a read-only session can't become one that may write.

do $$
begin
  if to_regclass('public.platform_view_sessions') is null then
    raise exception 'school-assist.sql: run platform-view-sessions.sql first';
  end if;
end $$;

alter table public.platform_view_sessions add column if not exists mode text not null default 'view';
alter table public.platform_view_sessions drop constraint if exists platform_view_sessions_mode_check;
alter table public.platform_view_sessions add constraint platform_view_sessions_mode_check
  check (mode in ('view', 'assist'));

create or replace function public.sq_view_session_mode_fixed()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.mode is distinct from old.mode
     or new.school_id is distinct from old.school_id
     or new.user_id is distinct from old.user_id then
    raise exception 'A session''s mode, school and person never change';
  end if;
  return new;
end;
$$;
revoke all on function public.sq_view_session_mode_fixed() from public, anon, authenticated;

drop trigger if exists platform_view_sessions_mode_fixed on public.platform_view_sessions;
create trigger platform_view_sessions_mode_fixed
  before update on public.platform_view_sessions
  for each row execute function public.sq_view_session_mode_fixed();

-- PostgREST must see the new column at once.
notify pgrst, 'reload schema';
