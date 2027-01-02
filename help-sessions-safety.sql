-- help-sessions-safety.sql
-- Help sessions, made stricter (api-server lib/helpSessions.ts, lib/viewAs.ts).
--
-- Run in the Supabase SQL editor AFTER help-sessions.sql and school-live-view.sql, before deploying.
-- Idempotent: safe to run twice. Until it has run, the Help sessions page
-- says it isn't set up yet; nothing else changes.
--
--   * help_sessions.helper_screen_at   when the picture of the helper's screen
--     last arrived. Without a recent one the helper can open and change nothing.
--   * help_sessions.helped_role / helper_role   who the two were when it was
--     asked for: a session ends when either of them gets another role.
--   * school_change_log.help_session   the help session a change was made in
--     (School assist, Recent changes: who really made it).
--   * view_as_sessions   the sign-ins that "View as" and Test Mode opened in
--     someone else's account, by the id Supabase gives each sign-in. They
--     can't ask for, accept, enter or answer in a help session.
--
-- Only the API's service role reads or writes them.

alter table public.help_sessions add column if not exists helper_screen_at timestamptz;
alter table public.help_sessions add column if not exists helped_role text;
alter table public.help_sessions add column if not exists helper_role text;

alter table public.school_change_log add column if not exists help_session uuid;

create table if not exists public.view_as_sessions (
  session_id     uuid primary key,
  -- Cleared when that account is deleted: the sign-in stays marked.
  viewed_by      uuid references public.profiles(id) on delete set null,
  by_super_admin boolean not null default false,
  created_at     timestamptz not null default now()
);
create index if not exists view_as_sessions_viewer_idx on public.view_as_sessions (viewed_by);

alter table public.view_as_sessions enable row level security;
revoke all on table public.view_as_sessions from anon, authenticated;
grant all on table public.view_as_sessions to service_role;

notify pgrst, 'reload schema';
