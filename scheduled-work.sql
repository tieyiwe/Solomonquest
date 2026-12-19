-- Lets the hourly "Scheduled jobs" GitHub Action do the database-only work
-- itself and wake the (paid, autoscale) API server only when a reminder or a
-- parent digest is actually due. Before, every hourly run woke the server,
-- which then stayed up (and billed) for several minutes, 24 times a day.
--
-- Run in the Supabase SQL editor after retention.sql and user-activity.sql.
-- Safe to run more than once.

-- How many reminders/digests/"now open" notices are due now (0 = nothing for the API to do).
-- Tables that don't exist yet count as nothing due.
create or replace function public.scheduled_work_due()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  n integer := 0;
  m integer;
begin
  if to_regclass('public.reminders') is not null then
    execute 'select count(*) from public.reminders where sent = false and send_at <= now()' into m;
    n := n + coalesce(m, 0);
  end if;
  if to_regclass('public.school_digest_settings') is not null then
    execute 'select count(*) from public.school_digest_settings
             where enabled = true and next_run_at is not null and next_run_at <= now()' into m;
    n := n + coalesce(m, 0);
  end if;
  -- assignment-start-dates.sql: published items whose start passed and whose
  -- "now open" notice has not gone out yet (keep identical to that file).
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'assignments' and column_name = 'open_notified_at') then
    execute 'select count(*) from public.assignments
             where is_published = true and open_notified_at is null
               and available_from is not null and available_from <= now()' into m;
    n := n + coalesce(m, 0);
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'quizzes' and column_name = 'open_notified_at') then
    execute 'select count(*) from public.quizzes
             where is_published = true and open_notified_at is null
               and available_from is not null and available_from <= now()' into m;
    n := n + coalesce(m, 0);
  end if;
  return n;
end;
$$;

-- The daily retention cleanup, done in the database. Uses the same claim as
-- the API ('retention'), so whichever runs first does it once per day.
-- Every run (hourly) also permanently deletes programs whose 10-day
-- "Deleted programs" window is over (program-soft-delete.sql; skipped
-- until that file has been run). Keep identical to program-soft-delete.sql.
create or replace function public.run_db_maintenance()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  result jsonb;
  activity_deleted bigint := 0;
  programs_purged jsonb := null;
  schools_purged jsonb := null;
begin
  -- Every run (hourly), not only the daily retention slot: a program is
  -- purged within the hour its 10 days end; an archived school within the
  -- hour its 30-day restore window ends.
  if to_regprocedure('public.purge_deleted_programs()') is not null then
    programs_purged := public.purge_deleted_programs();
  end if;
  if to_regprocedure('public.purge_expired_school_archives()') is not null then
    schools_purged := public.purge_expired_school_archives();
  end if;
  if not public.claim_scheduled_job('retention', interval '23 hours') then
    return jsonb_build_object('retention', 'not_due', 'programs', programs_purged, 'schools', schools_purged);
  end if;
  result := public.run_retention_cleanup();
  if to_regclass('public.user_activity_days') is not null then
    execute 'delete from public.user_activity_days where day < (current_date - interval ''13 months'')';
    get diagnostics activity_deleted = row_count;
  end if;
  return jsonb_build_object('retention', result, 'user_activity_deleted', activity_deleted, 'programs', programs_purged, 'schools', schools_purged);
end;
$$;

revoke all on function public.scheduled_work_due() from public, anon, authenticated;
revoke all on function public.run_db_maintenance() from public, anon, authenticated;
grant execute on function public.scheduled_work_due() to service_role;
grant execute on function public.run_db_maintenance() to service_role;
