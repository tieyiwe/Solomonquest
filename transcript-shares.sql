-- Run in the Supabase SQL editor (after rls-lockdown.sql).
--
-- TRANSCRIPT SHARE CODES
-- ======================
-- The public transcript check (/transcript, POST /api/transcripts/verify)
-- used to accept a student's internal email + unique student ID. Both are
-- visible to every classmate, so anyone at the school could read anyone's
-- full transcript, teacher feedback included. It now accepts only a share
-- code that the student (or an admin of their school) created and handed
-- out, e.g. to a university.
--
--   * Only a SHA-256 hash of each code is stored (code_hash); the code
--     itself is shown once, when it is created.
--   * Codes expire (default 30 days, at most a year) and can be revoked.
--   * view_count / last_viewed_at record each successful verification.
--
-- RLS is on with no policies and the browser roles have no grants
-- (rls-lockdown.sql convention): only the API's service role touches it.
--
-- Until this file is run, creating a share code answers 503 ("run
-- transcript-shares.sql") and the public check finds no codes.
--
-- Idempotent: safe to re-run.

create table if not exists public.transcript_shares (
  id             uuid primary key default gen_random_uuid(),
  student_id     uuid not null references public.profiles(id) on delete cascade,
  school_id      uuid references public.schools(id) on delete cascade,
  code_hash      text not null,
  label          text,
  expires_at     timestamptz not null default (now() + interval '30 days'),
  revoked_at     timestamptz,
  created_by     uuid references public.profiles(id) on delete set null,
  created_at     timestamptz not null default now(),
  view_count     integer not null default 0,
  last_viewed_at timestamptz
);

-- Constraints added separately so a re-run (or an older copy of the table)
-- still ends up with them.
alter table public.transcript_shares drop constraint if exists transcript_shares_label_len;
alter table public.transcript_shares
  add constraint transcript_shares_label_len check (label is null or char_length(label) <= 120);

alter table public.transcript_shares drop constraint if exists transcript_shares_max_lifetime;
alter table public.transcript_shares
  add constraint transcript_shares_max_lifetime check (expires_at <= created_at + interval '366 days');

create unique index if not exists transcript_shares_code_hash_key
  on public.transcript_shares (code_hash);
create index if not exists transcript_shares_student_idx
  on public.transcript_shares (student_id, created_at desc);
create index if not exists transcript_shares_school_idx
  on public.transcript_shares (school_id);
create index if not exists transcript_shares_created_by_idx
  on public.transcript_shares (created_by);

alter table public.transcript_shares enable row level security;
revoke all on table public.transcript_shares from anon, authenticated;
