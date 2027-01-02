-- school-request-email-codes.sql: school requesters, owners and admins
-- confirm their sign-in email with a 6-digit code (the same codes, limits and
-- tries as applying without an account: apply-first-join.sql and
-- email-code-limits.sql). A mistyped or made-up address can no longer create
-- a school request, a request made before this can't be approved until its
-- requester confirms, and owners and admins who never confirmed are asked to.
--
-- Safe to run more than once. Run after email-code-limits.sql.
--
--   application_email_codes.purpose     null = applying / enrolling (as before);
--                                       'account_email' = confirming a signed-in account's email
--   application_email_codes.account_id  the account the code was sent for (only it can use it)
--   profiles.email_verified_at / email_verified_address
--                                       when the account confirmed which sign-in email
--                                       (a later change of email means confirming again)
--   school_creation_requests.email_verified_at  when the requester proved the email

alter table public.application_email_codes add column if not exists purpose text;
alter table public.application_email_codes add column if not exists account_id uuid references public.profiles(id) on delete cascade;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'application_email_codes_purpose_check') then
    alter table public.application_email_codes
      add constraint application_email_codes_purpose_check
      check (purpose is null or (purpose = 'account_email' and account_id is not null));
  end if;
end $$;

create index if not exists application_email_codes_account_idx
  on public.application_email_codes (account_id, created_at desc) where account_id is not null;

alter table public.school_creation_requests add column if not exists email_verified_at timestamptz;

alter table public.profiles add column if not exists email_verified_at timestamptz;
alter table public.profiles add column if not exists email_verified_address text;
