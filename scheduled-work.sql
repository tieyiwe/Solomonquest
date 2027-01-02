-- Lets the hourly "Scheduled jobs" GitHub Action do the database-only work
-- itself and wake the (paid, autoscale) API server only when a reminder or a
-- parent digest is actually due. Before, every hourly run woke the server,
-- which then stayed up (and billed) for several minutes, 24 times a day.
--
-- Run in the Supabase SQL editor after retention.sql and user-activity.sql.
-- Safe to run more than once.

-- The time zone a school chose (schools.time_zone, school-time-zone.sql), or
-- null: not chosen, no such column yet, or a name this database doesn't know.
-- Defined the same in every file that uses it, so any of them can be run again.
create or replace function public.sq_school_zone(p_school uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  z text;
begin
  select to_jsonb(s) ->> 'time_zone' into z from public.schools s where s.id = p_school;
  if z is null then
    return null;
  end if;
  perform now() at time zone z;
  return z;
exception when others then
  return null;
end;
$$;
revoke all on function public.sq_school_zone(uuid) from public, anon, authenticated;
grant execute on function public.sq_school_zone(uuid) to service_role;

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
  -- "now open" notice has not gone out yet.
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
  -- "Due tomorrow" notices and the reminders about finished programs are sent
  -- by the API too. They were not counted here, so while nobody was using the
  -- app (a weekend, a holiday) nothing woke the API for them: the notice the
  -- day before a deadline was never sent. Same rules as lib/dueSoon.ts and
  -- lib/programReminders.ts; a notice already sent has its key in
  -- notification_events. (Not a range on the key: "between ':' and ';'" is only
  -- right in the C collation; in en_US it found nothing, and the server was
  -- woken every hour of the day before a deadline.)
  if to_regclass('public.notification_events') is not null and to_regclass('public.assignments') is not null then
    execute 'select count(*) from public.assignments a
             where a.is_published = true and a.due_date > now() and a.due_date <= now() + interval ''24 hours''
               and not exists (select 1 from public.notification_events e
                               where e.created_at > now() - interval ''25 hours''
                                 and starts_with(e.key, ''due_soon:'' || a.id::text || '':''))' into m;
    n := n + coalesce(m, 0);
    if exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'programs' and column_name = 'closed_at')
       and exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'programs' and column_name = 'deleted_at') then
      -- "Finished" by the day at the school; without a time zone, from noon UTC the day after.
      execute 'with q as (
                 select g.*, case when g.zone is null then ((now() - interval ''12 hours'') at time zone ''UTC'')::date
                                  else (now() at time zone g.zone)::date end as today
                 from (select id, end_date, closed_at, is_active, public.sq_school_zone(school_id) as zone
                         from public.programs
                        where deleted_at is null and end_date is not null
                          and end_date <= (now() at time zone ''UTC'')::date
                          and (is_active is not false or closed_at is not null)) g
               ), p as (
                 select id, end_date, is_active is not false as open,
                        case when is_active is not false then today - end_date
                             else floor(extract(epoch from now() - closed_at) / 86400)::int end as days
                 from q where end_date < today
               ), s as (
                 select id, end_date, open,
                        case when days > 75 then null
                             when open then case when days >= 28 then 28 when days >= 14 then 14 when days >= 7 then 7 when days >= 1 then 1 end
                             else case when days >= 60 then 60 when days >= 30 then 30 when days >= 7 then 7 end end as step
                 from p
               )
               select count(*) from s
               where step is not null
                 and not exists (select 1 from public.notification_events e
                                 where e.key = ''program_'' || case when open then ''finished'' else ''next_dates'' end
                                               || '':'' || id::text || '':'' || end_date::text || '':'' || step::text)' into m;
      n := n + coalesce(m, 0);
    end if;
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
