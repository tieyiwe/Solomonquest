-- apply-first-join.sql
-- Run in the Supabase SQL editor AFTER rc-security-fixes.sql (the last file
-- before it). Idempotent: safe to run more than once. Until it has run,
-- applying with an account keeps working exactly as before; applying
-- without one answers "not set up yet".
--
-- APPLY FIRST, THEN JOIN
-- ======================
-- "Join your school" used to make any signed-up account a student of any
-- school at once (PUT /users/me/join-school). Students now apply: they pick a
-- school, fill in its application, and the school admits them. Someone
-- without an account applies as a guest after proving they own their email
-- address with a 6-digit code; their account is only created when the school
-- approves them (the congratulations email carries the set-up-password link).
--
-- 1. student_applications: guest applicants
--    applicant_id stays empty until approval. Until then the application
--    holds who applied: applicant_email (verified, lower case),
--    applicant_first_name / applicant_last_name, the language they used
--    (applicant_locale) and when the email was verified (email_verified_at).
--    status_token_hash is the SHA-256 of the private status-page link sent
--    in the "application received" email; the link itself is never stored.
--
-- 2. application_email_codes (server only)
--    One row per code sent: an HMAC of the code (never the code), when it
--    expires, wrong attempts so far, and once verified the hash of the
--    short-lived ticket that lets that email submit one application. Only
--    the API (service role) reads or writes it.

-- ─── 1. Guest applicants on student_applications ────────────────────────────
alter table public.student_applications add column if not exists applicant_email text;
alter table public.student_applications add column if not exists applicant_first_name text;
alter table public.student_applications add column if not exists applicant_last_name text;
alter table public.student_applications add column if not exists applicant_locale text;
alter table public.student_applications add column if not exists email_verified_at timestamptz;
alter table public.student_applications add column if not exists status_token_hash text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'student_applications_guest_fields_check') then
    alter table public.student_applications
      add constraint student_applications_guest_fields_check check (
        (applicant_email is null or (applicant_email = lower(applicant_email) and length(applicant_email) between 3 and 320))
        and coalesce(length(applicant_first_name), 0) <= 100
        and coalesce(length(applicant_last_name), 0) <= 100
        and (applicant_locale is null or applicant_locale in ('en', 'pt', 'fr', 'es', 'sw'))
        and (status_token_hash is null or length(status_token_hash) = 64)
      );
  end if;
  -- An application without an account must carry a verified email. NOT VALID:
  -- rows from before this file are left as they are; every new row is checked.
  if not exists (select 1 from pg_constraint where conname = 'student_applications_guest_verified_check') then
    alter table public.student_applications
      add constraint student_applications_guest_verified_check check (
        applicant_id is not null or (applicant_email is not null and email_verified_at is not null)
      ) not valid;
  end if;
end $$;

create unique index if not exists student_applications_status_token_key
  on public.student_applications (status_token_hash) where status_token_hash is not null;
create index if not exists student_applications_applicant_email_idx
  on public.student_applications (applicant_email) where applicant_email is not null;

-- ─── 2. Email verification codes ────────────────────────────────────────────
create table if not exists public.application_email_codes (
  id                uuid primary key default gen_random_uuid(),
  email             text not null,
  school_id         uuid references public.schools(id) on delete cascade,
  code_hash         text not null,
  attempts          integer not null default 0,
  expires_at        timestamptz not null,
  verified_at       timestamptz,
  ticket_hash       text,
  ticket_expires_at timestamptz,
  consumed_at       timestamptz,
  created_at        timestamptz not null default now(),
  constraint application_email_codes_email_check check (email = lower(email) and length(email) between 3 and 320),
  constraint application_email_codes_attempts_check check (attempts >= 0 and attempts <= 100),
  constraint application_email_codes_hash_check check (length(code_hash) = 64 and (ticket_hash is null or length(ticket_hash) = 64)),
  constraint application_email_codes_ticket_check check (ticket_hash is null or (verified_at is not null and ticket_expires_at is not null))
);

create index if not exists application_email_codes_email_idx on public.application_email_codes (email, created_at desc);
create index if not exists application_email_codes_created_idx on public.application_email_codes (created_at);
create index if not exists application_email_codes_school_idx on public.application_email_codes (school_id) where school_id is not null;
create unique index if not exists application_email_codes_ticket_key
  on public.application_email_codes (ticket_hash) where ticket_hash is not null;

alter table public.application_email_codes enable row level security;
revoke all on table public.application_email_codes from public, anon, authenticated;
grant all on table public.application_email_codes to service_role;

-- PostgREST: pick up the new columns and table now.
notify pgrst, 'reload schema';
