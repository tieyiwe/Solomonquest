-- help-sessions.sql
-- HELP SESSIONS: someone in a school asks an admin (or one of their teachers)
-- for help, or an admin offers help to another admin. Once it is accepted, a
-- code shown only to the person being helped lets the helper work in that
-- person's account for one session, while they watch (api-server
-- lib/helpSessions.ts, routes/help-sessions.ts).
--
-- Run in the Supabase SQL editor AFTER payment-disputes.sql.
-- Idempotent: safe to run twice. Until it has run, the Help sessions page
-- says it isn't set up yet and nothing else changes.
--
--   * help_settings   what each school allows: who may help, and which areas
--     are open, need the person's permission, or are closed to helpers.
--   * help_sessions   one row per request or offer. The code and the token
--     are stored only as SHA-256 hashes.
--   * help_grants     the areas the person being helped was asked about, and
--     their answer.
--   * help_shots      screenshots sent along with a request (at most 3 small
--     ones). Deleted when the request goes nowhere, and after 7 days in any case.
--   * help_actions    what the helper changed (which part of the app, never
--     the values). Kept 13 months, with the session.
--   * help_frames     the live picture of the helper's screen. Deleted when
--     the session ends, or two minutes after the helper's tab was last heard of.
--
-- Only the API's service role reads or writes them.

create table if not exists public.help_settings (
  school_id     uuid primary key references public.schools(id) on delete cascade,
  enabled       boolean not null default true,
  teachers_help boolean not null default true,
  admins_offer  boolean not null default true,
  areas         jsonb not null default '{}'::jsonb,
  max_minutes   integer not null default 60 check (max_minutes between 10 and 120),
  updated_by    uuid references public.profiles(id) on delete set null,
  updated_at    timestamptz not null default now()
);

create table if not exists public.help_sessions (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.schools(id) on delete cascade,
  -- Empty once that account is deleted; the names stay, so the log still says who it was.
  helped_id       uuid references public.profiles(id) on delete set null,
  helper_id       uuid references public.profiles(id) on delete set null,
  helped_name     text not null default '',
  helper_name     text not null default '',
  kind            text not null check (kind in ('request', 'offer')),
  category        text check (category in ('account', 'courses', 'assignments', 'grades', 'schedule', 'payments', 'messages', 'people', 'school_setup', 'technical', 'other')),
  topic           text check (char_length(topic) <= 300),
  status          text not null default 'pending' check (status in ('pending', 'accepted', 'active', 'ended')),
  code_hash       text,
  code_expires_at timestamptz,
  code_tries      integer not null default 0,
  token_hash      text unique,
  created_at      timestamptz not null default now(),
  accepted_at     timestamptz,
  started_at      timestamptz,
  expires_at      timestamptz not null,
  helped_seen_at  timestamptz,
  helper_seen_at  timestamptz,
  ended_at        timestamptz,
  ended_reason    text,
  ended_by        uuid references public.profiles(id) on delete set null,
  -- Did it help? Marked by either of the two; what the person who was helped says counts.
  outcome         text check (outcome in ('solved', 'pending')),
  outcome_by      uuid references public.profiles(id) on delete set null,
  outcome_at      timestamptz,
  check (helped_id <> helper_id)
);
-- One open session per person being helped, and one per helper.
create unique index if not exists help_sessions_helped_open on public.help_sessions (helped_id) where status in ('accepted', 'active');
create unique index if not exists help_sessions_helper_open on public.help_sessions (helper_id) where status in ('accepted', 'active');
create index if not exists help_sessions_helped_idx on public.help_sessions (helped_id, created_at desc);
create index if not exists help_sessions_helper_idx on public.help_sessions (helper_id, created_at desc);
create index if not exists help_sessions_school_idx on public.help_sessions (school_id, created_at desc);

-- One of the two is deleted: the session is over, and what they wrote and
-- attached goes. The log of who helped whom with what stays.
create or replace function public.sq_help_person_gone()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if (new.helped_id is null and old.helped_id is not null) or (new.helper_id is null and old.helper_id is not null) then
    new.topic := null;
    delete from public.help_shots where session_id = new.id;
    delete from public.help_frames where session_id = new.id;
    if new.status <> 'ended' then
      new.status := 'ended';
      new.ended_at := now();
      new.ended_reason := 'access';
      new.code_hash := null;
      new.token_hash := null;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.sq_help_person_gone() from public, anon, authenticated;
drop trigger if exists help_sessions_person_gone on public.help_sessions;
create trigger help_sessions_person_gone before update of helped_id, helper_id on public.help_sessions
  for each row execute function public.sq_help_person_gone();

create table if not exists public.help_grants (
  session_id  uuid not null references public.help_sessions(id) on delete cascade,
  area        text not null,
  status      text not null default 'asked' check (status in ('asked', 'allowed', 'refused')),
  asked       integer not null default 1,
  asked_at    timestamptz not null default now(),
  answered_at timestamptz,
  primary key (session_id, area)
);

create table if not exists public.help_actions (
  id         bigint generated always as identity primary key,
  session_id uuid not null references public.help_sessions(id) on delete cascade,
  created_at timestamptz not null default now(),
  method     text not null,
  path       text not null,
  area       text not null,
  status     integer not null
);
create index if not exists help_actions_session_idx on public.help_actions (session_id, id);

create table if not exists public.help_shots (
  id         bigint generated always as identity primary key,
  session_id uuid not null references public.help_sessions(id) on delete cascade,
  created_at timestamptz not null default now(),
  mime       text not null check (mime in ('image/jpeg', 'image/png', 'image/webp')),
  body       text not null check (char_length(body) <= 700000)
);
create index if not exists help_shots_session_idx on public.help_shots (session_id, id);
create index if not exists help_shots_created_idx on public.help_shots (created_at);

create unlogged table if not exists public.help_frames (
  id         bigint generated always as identity primary key,
  session_id uuid not null references public.help_sessions(id) on delete cascade,
  created_at timestamptz not null default now(),
  full_view  boolean not null default false,
  body       text not null
);
create index if not exists help_frames_session_idx on public.help_frames (session_id, id);

alter table public.help_settings enable row level security;
alter table public.help_sessions enable row level security;
alter table public.help_grants enable row level security;
alter table public.help_actions enable row level security;
alter table public.help_shots enable row level security;
alter table public.help_frames enable row level security;
revoke all on table public.help_settings, public.help_sessions, public.help_grants, public.help_actions, public.help_shots, public.help_frames from anon, authenticated;
grant all on table public.help_settings, public.help_sessions, public.help_grants, public.help_actions, public.help_shots, public.help_frames to service_role;

-- The helper types the code. One transaction under a lock on the session:
-- five tries in all, however many are sent at once, and one winner.
create or replace function public.sq_help_enter(p_session uuid, p_helper uuid, p_code_hash text, p_token_hash text, p_minutes integer)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s public.help_sessions%rowtype;
begin
  select * into s from public.help_sessions where id = p_session and helper_id = p_helper for update;
  if not found or s.status <> 'accepted' or s.expires_at <= now() then
    return 'gone';
  end if;
  if s.code_hash is null or s.code_expires_at is null or s.code_expires_at <= now() then
    return 'no_code';
  end if;
  if s.code_hash is distinct from p_code_hash then
    if s.code_tries + 1 >= 5 then
      update public.help_sessions
         set code_tries = code_tries + 1, status = 'ended', code_hash = null, ended_at = now(), ended_reason = 'wrong_code'
       where id = p_session;
      delete from public.help_shots where session_id = p_session;
      return 'locked';
    end if;
    update public.help_sessions set code_tries = code_tries + 1 where id = p_session;
    return 'wrong';
  end if;
  update public.help_sessions
     set status = 'active', code_hash = null, code_expires_at = null, token_hash = p_token_hash, started_at = now(),
         helper_seen_at = now(), expires_at = now() + make_interval(mins => least(greatest(p_minutes, 10), 120))
   where id = p_session;
  return 'ok';
end;
$$;
revoke all on function public.sq_help_enter(uuid, uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.sq_help_enter(uuid, uuid, text, text, integer) to service_role;

-- Uses up a one-time permission (deleting something): true for one caller only.
create or replace function public.sq_help_use_grant(p_session uuid, p_area text)
returns boolean
language sql
security definer
set search_path = public, pg_temp
as $$
  with used as (
    delete from public.help_grants where session_id = p_session and area = p_area and status = 'allowed' returning 1
  ) select exists (select 1 from used);
$$;
revoke all on function public.sq_help_use_grant(uuid, text) from public, anon, authenticated;
grant execute on function public.sq_help_use_grant(uuid, text) to service_role;

notify pgrst, 'reload schema';
