-- platform-controls.sql
-- Run once in the Supabase SQL editor (safe to run again).
--
-- The super admin console:
--   1. announcements from the platform to schools' owners and admins
--      (platform_announcements, and one row per person in
--      platform_announcement_people: told, e-mailed, seen, put away);
--   2. what the Health page needs to know: counts per hour of e-mails sent
--      and failed, scheduled jobs, Stripe's messages and server errors
--      (platform_health_log). Counts and names of routes and jobs only: no
--      person, address or content. Kept 30 days (the API's daily clean-up).
--
-- Only the API (service role) reads or writes any of it.
-- Until this is run: the console says so in both places, everything else works.

create table if not exists public.platform_announcements (
  id uuid primary key,
  -- { "en": { "title": "...", "body": "..." }, ... }: one or more of en, pt, fr, es, sw.
  texts jsonb not null,
  link text,
  audience text not null check (audience in ('owners', 'admins')),
  -- null = every school.
  school_ids uuid[],
  ends_at timestamptz,
  by_email boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  -- One server at a time sends it; one that stopped half-way is taken over.
  sending_at timestamptz,
  sent_at timestamptz,
  withdrawn_at timestamptz,
  withdrawn_by uuid references public.profiles(id) on delete set null
);
create index if not exists platform_announcements_created_idx on public.platform_announcements (created_at desc);
create index if not exists platform_announcements_created_by_idx on public.platform_announcements (created_by);
create index if not exists platform_announcements_withdrawn_by_idx on public.platform_announcements (withdrawn_by);

create table if not exists public.platform_announcement_people (
  announcement_id uuid not null references public.platform_announcements(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  -- The school their notification opens.
  school_id uuid references public.schools(id) on delete set null,
  notified_at timestamptz,
  -- Set before the e-mail goes out: at most one, whatever happens.
  emailed_at timestamptz,
  email_failed boolean not null default false,
  seen_at timestamptz,
  dismissed_at timestamptz,
  primary key (announcement_id, user_id)
);
create index if not exists platform_announcement_people_user_idx on public.platform_announcement_people (user_id);
create index if not exists platform_announcement_people_school_idx on public.platform_announcement_people (school_id);

create table if not exists public.platform_health_log (
  kind text not null,
  name text not null,
  hour timestamptz not null,
  count integer not null default 0,
  last_at timestamptz not null default now(),
  primary key (kind, name, hour)
);
create index if not exists platform_health_log_hour_idx on public.platform_health_log (hour);

alter table public.platform_announcements enable row level security;
alter table public.platform_announcement_people enable row level security;
alter table public.platform_health_log enable row level security;
revoke all on public.platform_announcements, public.platform_announcement_people, public.platform_health_log from public, anon, authenticated;
grant select, insert, update, delete on public.platform_announcements, public.platform_announcement_people, public.platform_health_log to service_role;

-- Adds up what an instance of the API noted: [{ "kind", "name", "at", "count" }, ...].
create or replace function public.sq_note_health(p_rows jsonb)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.platform_health_log as h (kind, name, hour, count, last_at)
  select left(r.kind, 40), left(r.name, 160), date_trunc('hour', r.at), sum(greatest(r.count, 0))::integer, max(r.at)
  from jsonb_to_recordset(p_rows) as r(kind text, name text, at timestamptz, count integer)
  where r.kind is not null and r.name is not null and r.at is not null and r.count is not null
  group by 1, 2, 3
  order by 1, 2, 3
  on conflict (kind, name, hour) do update
    set count = h.count + excluded.count, last_at = greatest(h.last_at, excluded.last_at);
$$;

-- The last days of the log, one line per kind and name.
create or replace function public.sq_health_summary(p_since timestamptz)
returns table (kind text, name text, recent bigint, day bigint, last_at timestamptz)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select h.kind, h.name,
         coalesce(sum(h.count) filter (where h.hour >= p_since), 0),
         coalesce(sum(h.count) filter (where h.hour >= now() - interval '24 hours'), 0),
         max(h.last_at)
  from public.platform_health_log h
  group by h.kind, h.name;
$$;

-- How many people each announcement went to, saw it, put it away, were e-mailed.
create or replace function public.sq_announcement_counts(p_ids uuid[])
returns table (announcement_id uuid, people bigint, seen bigint, dismissed bigint, emailed bigint, email_failed bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.announcement_id, count(*), count(p.seen_at), count(p.dismissed_at),
         count(*) filter (where p.emailed_at is not null and not p.email_failed),
         count(*) filter (where p.email_failed)
  from public.platform_announcement_people p
  where p.announcement_id = any (p_ids)
  group by p.announcement_id;
$$;

revoke all on function public.sq_note_health(jsonb) from public, anon, authenticated;
revoke all on function public.sq_health_summary(timestamptz) from public, anon, authenticated;
revoke all on function public.sq_announcement_counts(uuid[]) from public, anon, authenticated;
grant execute on function public.sq_note_health(jsonb) to service_role;
grant execute on function public.sq_health_summary(timestamptz) to service_role;
grant execute on function public.sq_announcement_counts(uuid[]) to service_role;
