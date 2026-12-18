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
  return n;
end;
$$;

revoke all on function public.scheduled_work_due() from public, anon, authenticated;
grant execute on function public.scheduled_work_due() to service_role;

-- PostgREST caches the schema: make the new columns visible to the API now.
notify pgrst, 'reload schema';
