-- Run in the Supabase SQL editor (after rls-lockdown.sql and retention.sql).
--
-- WHO IS ONLINE / DAILY ACTIVE USERS
-- ==================================
-- Admins see who is online now and how many students and teachers were
-- active on a day, week or month (Admin → Activity, and the dashboard's
-- "Online now" card).
--
--   * profiles.online_at   — "last seen". The API's auth middleware sets it
--     (at most once per user every 2 minutes) and the app sends one light
--     heartbeat every 4 minutes while a tab is visible. Online now =
--     online_at within the last 5 minutes. Indexed per school below.
--   * user_activity_days   — one row per user, SCHOOL and UTC day they used
--     the app (first_seen / last_seen). Written by the same middleware hook,
--     about once per user and school per day (last_seen refreshed at most
--     every 15 minutes), through touch_user_activity() so first_seen is never
--     overwritten. One account can belong to several schools
--     (school-memberships.sql): it used to be one row per user and day, whose
--     school was overwritten by the last school they worked in, so someone who
--     taught at Alpha in the morning and studied at Beta in the afternoon was
--     counted as active in Beta only (and dropped from Alpha's figures).
--     Days are counted in UTC.
--   * Rows older than 13 months are removed by the daily retention job
--     (api-server src/lib/scheduledJobs.ts, after run_retention_cleanup).
--
-- RLS is on with no policies and the browser roles have no grants
-- (rls-lockdown.sql convention): only the API's service role touches it.
--
-- Until this file is run the API keeps working: the activity writes fail
-- quietly (logged once) and the Activity page says the feature needs this
-- migration.
--
-- Idempotent: safe to re-run.

create table if not exists public.user_activity_days (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  school_id  uuid references public.schools(id) on delete cascade,
  role       text,
  day        date not null,
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now()
);

-- One row per user, school and day (a database made before this had a
-- primary key on user and day only: dropped here). Accounts without a school
-- (platform staff) share one "no school" slot per day.
alter table public.user_activity_days drop constraint if exists user_activity_days_pkey;
-- And one per ROLE (several-roles.sql): someone who teaches in the morning and
-- studies in the afternoon counts in both, each with its own times.
drop index if exists public.user_activity_days_user_school_day_key;
create unique index if not exists user_activity_days_user_school_role_day_key
  on public.user_activity_days (user_id, (coalesce(school_id, '00000000-0000-0000-0000-000000000000'::uuid)), (coalesce(role, '')), day);

create index if not exists user_activity_days_school_day_idx
  on public.user_activity_days (school_id, day);

-- "Online now" and "last seen" lists read profiles by school + online_at.
create index if not exists profiles_school_online_at_idx
  on public.profiles (school_id, online_at desc);

alter table public.user_activity_days enable row level security;
revoke all on table public.user_activity_days from anon, authenticated;

-- One call per visit: insert today's row, or move last_seen forward.
create or replace function public.touch_user_activity(
  p_user_id uuid,
  p_school_id uuid,
  p_role text
) returns void
language sql
set search_path = public, pg_temp
as $$
  insert into public.user_activity_days (user_id, school_id, role, day, first_seen, last_seen)
  values (p_user_id, p_school_id, p_role, (now() at time zone 'utc')::date, now(), now())
  on conflict (user_id, (coalesce(school_id, '00000000-0000-0000-0000-000000000000'::uuid)), (coalesce(role, '')), day) do update
    set last_seen = greatest(public.user_activity_days.last_seen, excluded.last_seen);
$$;

revoke execute on function public.touch_user_activity(uuid, uuid, text) from public, anon, authenticated;

-- ── Reports for GET /api/admin/activity (one query each, no N+1) ────────────

-- Unique active users per day and role.
create or replace function public.activity_daily_counts(p_school_id uuid, p_from date, p_to date)
returns table(day date, role text, users bigint)
language sql stable
set search_path = public, pg_temp
as $$
  select d.day, coalesce(d.role, 'unknown') as role, count(*)::bigint as users
  from public.user_activity_days d
  where d.school_id = p_school_id and d.day between p_from and p_to
  group by d.day, coalesce(d.role, 'unknown')
  order by d.day;
$$;

-- Unique active users in a period, per role.
create or replace function public.activity_unique_counts(p_school_id uuid, p_from date, p_to date)
returns table(role text, users bigint)
language sql stable
set search_path = public, pg_temp
as $$
  select coalesce(d.role, 'unknown') as role, count(distinct d.user_id)::bigint as users
  from public.user_activity_days d
  where d.school_id = p_school_id and d.day between p_from and p_to
  group by coalesce(d.role, 'unknown');
$$;

-- Who was active in a period (optionally one role, optionally a name/email
-- search), most recently seen first, with days active; total_count is the
-- number of matching people (for paging).
-- People of THIS school: by membership (school-memberships.sql), with the
-- role they have here. It used to join profiles.school_id, so someone who
-- was active here and is working in another of their schools right now
-- vanished from the list (and people showed the role of the school they
-- were in at that moment).
create or replace function public.activity_people(
  p_school_id uuid, p_from date, p_to date,
  p_role text default null, p_search text default null,
  p_limit int default 50, p_offset int default 0
)
returns table(user_id uuid, role text, first_name text, last_name text, avatar_url text,
              days_active bigint, last_seen timestamptz, total_count bigint)
language plpgsql stable
set search_path = public, pg_temp
as $$
begin
  if to_regclass('public.school_memberships') is null then
    -- Before school-memberships.sql: one school per account.
    return query
    with agg as (
      select d.user_id, max(d.last_seen) as last_seen, count(distinct d.day)::bigint as days_active
      from public.user_activity_days d
      where d.school_id = p_school_id and d.day between p_from and p_to
        and (p_role is null or d.role = p_role)
      group by d.user_id
    ), joined as (
      select a.user_id, p.role, p.first_name, p.last_name, p.avatar_url, a.days_active, a.last_seen
      from agg a
      join public.profiles p on p.id = a.user_id and p.school_id = p_school_id
      where p_search is null or p_search = ''
         or (coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '') || ' ' || coalesce(p.email, '')) ilike '%' || p_search || '%'
    )
    select j.user_id, j.role, j.first_name, j.last_name, j.avatar_url, j.days_active, j.last_seen,
           count(*) over ()::bigint
    from joined j
    order by j.last_seen desc
    limit greatest(1, least(p_limit, 200)) offset greatest(0, p_offset);
    return;
  end if;

  return query
  -- One line per person AND role they were here in (several-roles.sql).
  with agg as (
    select d.user_id, d.role, max(d.last_seen) as last_seen, count(distinct d.day)::bigint as days_active
    from public.user_activity_days d
    where d.school_id = p_school_id and d.day between p_from and p_to
      and (p_role is null or d.role = p_role)
    group by d.user_id, d.role
  ), joined as (
    select a.user_id,
           coalesce(a.role, m.role, case when p.school_id = p_school_id then p.role end) as role,
           p.first_name, p.last_name, p.avatar_url, a.days_active, a.last_seen
    from agg a
    join public.profiles p on p.id = a.user_id
    left join public.school_memberships m on m.user_id = a.user_id and m.school_id = p_school_id
    where (m.user_id is not null or p.school_id = p_school_id)
      and coalesce(p.role, '') not in ('super_admin', 'platform_supervisor')
      and (p_search is null or p_search = ''
         or (coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '') || ' ' || coalesce(p.email, '')) ilike '%' || p_search || '%')
  )
  select j.user_id, j.role, j.first_name, j.last_name, j.avatar_url, j.days_active, j.last_seen,
         count(*) over ()::bigint
  from joined j
  order by j.last_seen desc
  limit greatest(1, least(p_limit, 200)) offset greatest(0, p_offset);
end;
$$;

revoke execute on function public.activity_daily_counts(uuid, date, date) from public, anon, authenticated;
revoke execute on function public.activity_unique_counts(uuid, date, date) from public, anon, authenticated;
revoke execute on function public.activity_people(uuid, date, date, text, text, int, int) from public, anon, authenticated;
