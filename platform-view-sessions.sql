-- platform-view-sessions.sql
-- "VIEW SCHOOL (READ ONLY)" for the platform console: a super admin (or a
-- platform supervisor granted schools.view_inside) opens a school's admin
-- dashboard exactly as its admin sees it, without being able to change
-- anything.
--
-- Run in the Supabase SQL editor AFTER platform-supervisor.sql. Idempotent:
-- safe to re-run. Until it has run, the console's "View school (read only)"
-- answers that this file is needed; everything else keeps working.
--
-- How it works (artifacts/api-server/src/lib/viewSession.ts)
--   * POST /api/super-admin/schools/:id/view creates one row here and hands
--     the browser a random token (only its SHA-256 is stored). The tab keeps
--     it in sessionStorage and sends it as the X-View-Session header.
--   * The API's auth middleware accepts the header only for the account that
--     started the session, while it is still platform staff allowed to view,
--     before expires_at (2 hours) and while ended_at is empty. The request is
--     then scoped to exactly that school as a read-only admin.
--   * Every request carrying the header that would change something (any
--     method but GET/HEAD/OPTIONS, and the few GETs with side effects) is
--     refused with 403 view_only, whatever else the account may do.
--   * Exit (POST /api/super-admin/view/end) sets ended_at. Start and end are
--     written to platform_audit_log (school_view_started / school_view_ended).
--
-- Server only: RLS on with no policies, revoked from anon/authenticated
-- (rls-lockdown.sql convention). Rows go with the account or the school
-- (on delete cascade).

create table if not exists public.platform_view_sessions (
  id            uuid primary key default gen_random_uuid(),
  token_hash    text not null,
  user_id       uuid not null references public.profiles(id) on delete cascade,
  school_id     uuid not null references public.schools(id) on delete cascade,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  ended_at      timestamptz,
  ended_reason  text
);

create unique index if not exists platform_view_sessions_token_hash_key
  on public.platform_view_sessions (token_hash);
create index if not exists platform_view_sessions_user_idx
  on public.platform_view_sessions (user_id, created_at desc);
create index if not exists platform_view_sessions_school_idx
  on public.platform_view_sessions (school_id);

-- A session is short-lived (the API asks for 2 hours; never more than 12).
alter table public.platform_view_sessions drop constraint if exists platform_view_sessions_expiry_check;
alter table public.platform_view_sessions add constraint platform_view_sessions_expiry_check
  check (expires_at > created_at and expires_at <= created_at + interval '12 hours');
alter table public.platform_view_sessions drop constraint if exists platform_view_sessions_ended_reason_check;
alter table public.platform_view_sessions add constraint platform_view_sessions_ended_reason_check
  check (ended_reason is null or ended_reason in ('exit', 'expired', 'revoked'));

alter table public.platform_view_sessions enable row level security;
revoke all on table public.platform_view_sessions from anon, authenticated;
grant select, insert, update, delete on table public.platform_view_sessions to service_role;
