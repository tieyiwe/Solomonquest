-- Run in the Supabase SQL editor AFTER late-work-and-alerts.sql and
-- scheduled-work.sql (it replaces scheduled_work_due() with a version that
-- also counts assignments/quizzes waiting for their "now open" notice).
-- Safe to run more than once.
--
-- Start dates ("available from") for every kind of assignment and quiz.
--
--   available_from    when students may open it. NULL = available as soon as
--                     it is published (what every existing row keeps).
--                     Before it, students see only the title and dates: no
--                     instructions, attachments, video, questions, attempts
--                     or submissions (enforced by the API).
--   due_date          quizzes had no due date at all; assignments already do.
--   open_notified_at  when the "new assignment / quiz" notice went out. Set
--                     when it is sent (immediately on publish, or by the
--                     scheduled job once available_from passes), so the notice
--                     is sent exactly once.
--
-- A start must be before the due date. The checks are added NOT VALID and
-- then validated, so the table is not locked for a full scan while other
-- queries wait (every existing row has available_from NULL and passes).
--
-- Until this file is run the API keeps working: it saves assignments and
-- quizzes without these columns and treats everything as open.

-- 1. Columns -------------------------------------------------------------------

alter table public.assignments add column if not exists available_from timestamptz;
alter table public.assignments add column if not exists open_notified_at timestamptz;

alter table public.quizzes add column if not exists available_from timestamptz;
alter table public.quizzes add column if not exists due_date timestamptz;
alter table public.quizzes add column if not exists open_notified_at timestamptz;

-- Items already published before start dates existed are already visible
-- (assignments were announced when published): never announce them again,
-- even if a start date in the past is set on them later.
update public.assignments
   set open_notified_at = now()
 where is_published = true and available_from is null and open_notified_at is null;
update public.quizzes
   set open_notified_at = now()
 where is_published = true and available_from is null and open_notified_at is null;

-- 2. Start before due ----------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'assignments_available_before_due') then
    alter table public.assignments
      add constraint assignments_available_before_due
      check (available_from is null or due_date is null or available_from < due_date) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'quizzes_available_before_due') then
    alter table public.quizzes
      add constraint quizzes_available_before_due
      check (available_from is null or due_date is null or available_from < due_date) not valid;
  end if;
end $$;

alter table public.assignments validate constraint assignments_available_before_due;
alter table public.quizzes validate constraint quizzes_available_before_due;

-- 3. Indexes for the scheduled "now open" notices ------------------------------
-- Small partial indexes: only published rows still waiting for their notice.

create index if not exists assignments_open_notice_due_idx
  on public.assignments (available_from)
  where is_published = true and open_notified_at is null and available_from is not null;

create index if not exists quizzes_open_notice_due_idx
  on public.quizzes (available_from)
  where is_published = true and open_notified_at is null and available_from is not null;

-- 4. Wake the API when a notice is due ------------------------------------------
-- Same function as scheduled-work.sql (keep the two copies identical), with
-- the assignment / quiz opening notices added.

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

revoke all on function public.scheduled_work_due() from public, anon, authenticated;
grant execute on function public.scheduled_work_due() to service_role;

-- PostgREST caches the schema: make the new columns visible to the API now.
notify pgrst, 'reload schema';
