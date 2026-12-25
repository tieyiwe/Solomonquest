-- Run in the Supabase SQL editor. Idempotent: safe to run more than once.
-- Run AFTER tuition-ledger.sql and admissions-pricing.sql.
--
-- Zelle as a payment method (tuition and application fees).
--
-- Zelle has no merchant API or webhook: money moves bank to bank and the
-- platform never sees it. So the flow is:
--   1. the school publishes its Zelle recipient (school_payment_methods);
--   2. the payer sends the money in their own bank app with a memo code we
--      generate, then tells us "I've sent it" (manual_payment_reports,
--      status 'pending'); nothing changes in the ledger yet;
--   3. a school admin checks their bank and confirms (status 'confirmed':
--      a tuition ledger payment is recorded, or the application fee is
--      marked paid) or says it never arrived (status 'rejected').
--
--   school_payment_methods            one row per school: Zelle on/off, the
--                                     recipient name + email/phone and an
--                                     optional QR code image
--   manual_payment_reports            a payer's "I've sent it" reports
--   tuition_ledger_entries.method     now also accepts 'zelle'
--   student_applications.fee_payment_method / fee_payment_reference
--                                     how a paid application fee was paid
--
-- RLS is enabled with NO policies on the new tables and anon/authenticated
-- have no grants: only the API (service role) reads or writes them.

-- ─── Per-school payment method settings ──────────────────────────────────────
create table if not exists public.school_payment_methods (
  school_id              uuid primary key references public.schools(id) on delete cascade,
  zelle_enabled          boolean not null default false,
  -- Exactly as the school's bank shows it in Zelle (payers check this name).
  zelle_recipient_name   text,
  -- An email address, or a US mobile number stored as +1XXXXXXXXXX.
  zelle_handle           text,
  zelle_handle_type      text,
  -- Optional extra note shown to payers.
  zelle_instructions     text,
  -- Optional QR code image from the school's bank (Zelle > QR code), in the
  -- public school-assets bucket under school-logos/<school id>/zelle-qr-*.
  zelle_qr_url           text,
  zelle_updated_at       timestamptz,
  zelle_updated_by       uuid references public.profiles(id) on delete set null,
  created_at             timestamptz not null default now()
);

-- For databases that ran an earlier version of this file.
alter table public.school_payment_methods add column if not exists zelle_qr_url text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'school_payment_methods_zelle_qr_url_check') then
    alter table public.school_payment_methods
      add constraint school_payment_methods_zelle_qr_url_check
      check (zelle_qr_url is null or (zelle_qr_url like 'https://%' and length(zelle_qr_url) <= 1024));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'school_payment_methods_zelle_handle_type_check') then
    alter table public.school_payment_methods
      add constraint school_payment_methods_zelle_handle_type_check
      check (zelle_handle_type is null or zelle_handle_type in ('email', 'phone'));
  end if;
  -- Zelle can only be on with a recipient name and an email/phone.
  if not exists (select 1 from pg_constraint where conname = 'school_payment_methods_zelle_complete_check') then
    alter table public.school_payment_methods
      add constraint school_payment_methods_zelle_complete_check
      check (not zelle_enabled or (
        length(trim(coalesce(zelle_recipient_name, ''))) > 0
        and length(trim(coalesce(zelle_handle, ''))) > 0
        and zelle_handle_type is not null));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'school_payment_methods_zelle_lengths_check') then
    alter table public.school_payment_methods
      add constraint school_payment_methods_zelle_lengths_check
      check (coalesce(length(zelle_recipient_name), 0) <= 120
        and coalesce(length(zelle_handle), 0) <= 254
        and coalesce(length(zelle_instructions), 0) <= 500);
  end if;
end $$;

alter table public.school_payment_methods enable row level security;
revoke all on table public.school_payment_methods from anon, authenticated;

-- ─── "I've sent it" reports ──────────────────────────────────────────────────
create table if not exists public.manual_payment_reports (
  id                     uuid primary key default gen_random_uuid(),
  school_id              uuid not null references public.schools(id) on delete cascade,
  method                 text not null default 'zelle',
  -- Who sent the money (the student, or a parent paying for a linked child).
  payer_id               uuid not null references public.profiles(id) on delete cascade,
  -- Whose balance / application it pays.
  student_id             uuid not null references public.profiles(id) on delete cascade,
  purpose                text not null,
  tuition_payment_id     uuid references public.tuition_payments(id) on delete set null,
  application_id         uuid references public.student_applications(id) on delete cascade,
  amount_cents           integer not null,
  currency               text not null default 'usd',
  -- Generated by the API (e.g. SQ-7K2F9); unique per school.
  memo_code              text not null,
  -- Optional Zelle confirmation number the payer copied from their bank.
  confirmation_ref       text,
  note                   text,
  status                 text not null default 'pending',
  reviewed_by            uuid references public.profiles(id) on delete set null,
  reviewed_at            timestamptz,
  review_note            text,
  -- What the admin saw arrive in the bank (may differ from amount_cents).
  received_amount_cents  integer,
  received_on            date,
  -- The ledger payment recorded on confirmation (tuition only).
  ledger_entry_id        uuid references public.tuition_ledger_entries(id) on delete set null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'manual_payment_reports_method_check') then
    alter table public.manual_payment_reports
      add constraint manual_payment_reports_method_check check (method in ('zelle'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'manual_payment_reports_purpose_check') then
    alter table public.manual_payment_reports
      add constraint manual_payment_reports_purpose_check
      check ((purpose = 'tuition' and application_id is null)
          or (purpose = 'application_fee' and application_id is not null and tuition_payment_id is null));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'manual_payment_reports_status_check') then
    alter table public.manual_payment_reports
      add constraint manual_payment_reports_status_check
      check (status in ('pending', 'confirmed', 'rejected', 'cancelled'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'manual_payment_reports_amount_check') then
    alter table public.manual_payment_reports
      add constraint manual_payment_reports_amount_check
      check (amount_cents > 0 and (received_amount_cents is null or received_amount_cents > 0));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'manual_payment_reports_review_check') then
    alter table public.manual_payment_reports
      add constraint manual_payment_reports_review_check
      check (status = 'pending' or status = 'cancelled' or reviewed_at is not null);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'manual_payment_reports_lengths_check') then
    alter table public.manual_payment_reports
      add constraint manual_payment_reports_lengths_check
      check (length(memo_code) between 4 and 20
        and coalesce(length(confirmation_ref), 0) <= 64
        and coalesce(length(note), 0) <= 500
        and coalesce(length(review_note), 0) <= 500);
  end if;
end $$;

-- Memo codes identify a report inside one school's bank statement.
create unique index if not exists manual_payment_reports_school_memo_key
  on public.manual_payment_reports (school_id, memo_code);
-- Admin queue: a school's pending reports, oldest first.
create index if not exists manual_payment_reports_queue_idx
  on public.manual_payment_reports (school_id, status, created_at);
-- Payer's own list and the duplicate / rate checks.
create index if not exists manual_payment_reports_payer_idx
  on public.manual_payment_reports (payer_id, created_at desc);
create index if not exists manual_payment_reports_student_idx
  on public.manual_payment_reports (student_id, created_at desc);
-- Foreign keys used by cascades / set null.
create index if not exists manual_payment_reports_application_idx
  on public.manual_payment_reports (application_id) where application_id is not null;
create index if not exists manual_payment_reports_tuition_payment_idx
  on public.manual_payment_reports (tuition_payment_id) where tuition_payment_id is not null;
create index if not exists manual_payment_reports_ledger_entry_idx
  on public.manual_payment_reports (ledger_entry_id) where ledger_entry_id is not null;
create index if not exists manual_payment_reports_reviewed_by_idx
  on public.manual_payment_reports (reviewed_by) where reviewed_by is not null;
-- A ledger payment backs at most one report.
create unique index if not exists manual_payment_reports_ledger_entry_key
  on public.manual_payment_reports (ledger_entry_id) where ledger_entry_id is not null;

alter table public.manual_payment_reports enable row level security;
revoke all on table public.manual_payment_reports from anon, authenticated;

-- ─── Ledger: accept 'zelle' as a payment method ──────────────────────────────
do $$
begin
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public' and c.relname = 'tuition_ledger_entries') then
    if exists (select 1 from pg_constraint where conname = 'tuition_ledger_entries_method_check'
               and pg_get_constraintdef(oid) not like '%zelle%') then
      alter table public.tuition_ledger_entries drop constraint tuition_ledger_entries_method_check;
    end if;
    if not exists (select 1 from pg_constraint where conname = 'tuition_ledger_entries_method_check') then
      alter table public.tuition_ledger_entries
        add constraint tuition_ledger_entries_method_check
        check (method is null or method in
          ('cash', 'bank_transfer', 'cheque', 'mobile_money', 'card_in_person', 'online', 'zelle', 'other'));
    end if;
  end if;
end $$;

-- ─── Application fees: how a paid fee was paid ──────────────────────────────
alter table public.student_applications add column if not exists fee_payment_method text;
alter table public.student_applications add column if not exists fee_payment_reference text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'student_applications_fee_payment_method_check') then
    alter table public.student_applications
      add constraint student_applications_fee_payment_method_check
      check (fee_payment_method is null or fee_payment_method in ('stripe', 'zelle'));
  end if;
end $$;
