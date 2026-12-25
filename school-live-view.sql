-- school-live-view.sql
-- "WHO IS HERE" AND "RECENT CHANGES" for School assist: a super admin who is
-- assisting a school sees which of its admins and staff are online and on
-- which page, and the last changes they made or tried to make.
--
-- Run in the Supabase SQL editor AFTER school-assist.sql.
-- Idempotent: safe to run twice. Until it has run, School assist works as
-- before; its panel says this file is needed for the list of changes.
--
--   * school_presence     one row per person and school: the page they opened
--     last. Overwritten, never a history.
--   * school_change_log   one row per change an admin or staff member (or a
--     super admin in School assist) sent, whether it went through or not:
--     which part of the app, which fields, the error they were shown. Never
--     the values they typed, and nothing from chats, messages or notes.
--     Kept 90 days (api-server lib/scheduledJobs.ts).
--
-- Only the API's service role reads or writes them.

create table if not exists public.school_presence (
  user_id   uuid not null references public.profiles(id) on delete cascade,
  school_id uuid not null references public.schools(id) on delete cascade,
  via       text not null default 'school' check (via in ('school', 'assist')),
  page      text,
  seen_at   timestamptz not null default now(),
  primary key (user_id, school_id)
);
create index if not exists school_presence_school_idx on public.school_presence (school_id, seen_at desc);

create table if not exists public.school_change_log (
  id          bigint generated always as identity primary key,
  school_id   uuid not null references public.schools(id) on delete cascade,
  user_id     uuid references public.profiles(id) on delete set null,
  role        text,
  via         text not null default 'school' check (via in ('school', 'assist')),
  method      text not null,
  path        text not null,
  status      integer not null,
  target_id   uuid,
  item_name   text,
  fields      text[] not null default '{}',
  item_count  integer,
  error       text,
  page        text,
  created_at  timestamptz not null default now()
);
create index if not exists school_change_log_school_idx on public.school_change_log (school_id, id desc);
create index if not exists school_change_log_person_idx on public.school_change_log (user_id);
create index if not exists school_change_log_created_idx on public.school_change_log (created_at);

alter table public.school_presence enable row level security;
alter table public.school_change_log enable row level security;
revoke all on table public.school_presence from anon, authenticated;
revoke all on table public.school_change_log from anon, authenticated;
grant all on table public.school_presence to service_role;
grant all on table public.school_change_log to service_role;

-- PostgREST must see the new tables at once.
notify pgrst, 'reload schema';
