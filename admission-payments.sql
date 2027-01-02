-- admission-payments.sql
-- PAYMENTS THAT COMPLETE AN ADMISSION: the registration fee of an applicant,
-- and the registration fee and/or smallest tuition share of a sponsor, paid
-- with the application or once it is approved. Off until a school chooses it
-- in Fees & tuition (nothing changes for schools that don't).
--
-- Run in the Supabase SQL editor AFTER sponsorship-donations.sql.
-- Idempotent: safe to run twice.
--
--   * admission_payment_settings  one row for the school (program_id null) and
--     one per program with its own rules.
--   * admission_payments          one row per application that owes something.
--     The amount and whether the registration fee is refundable are fixed when
--     the person applies. Money received is a deposit: it is only moved to the
--     student's tuition account (applied_at) when they are enrolled, and is
--     refunded when the school declines.
--   * the owner power 'admission_payments': who may change these rules and the
--     sponsorship settings (the owner, and admins the owner allows).
--
-- Only the API's service role reads or writes these tables.

create table if not exists public.admission_payment_settings (
  id                      uuid primary key default gen_random_uuid(),
  school_id               uuid not null references public.schools(id) on delete cascade,
  program_id              uuid references public.programs(id) on delete cascade,
  -- 'billed' = only added to the tuition account at approval, as before.
  applicant_when          text not null default 'billed'
    constraint admission_pay_applicant_when_check check (applicant_when in ('billed','application','approval')),
  sponsor_when            text not null default 'billed'
    constraint admission_pay_sponsor_when_check check (sponsor_when in ('billed','application','approval')),
  sponsor_registration    boolean not null default true,
  sponsor_tuition         boolean not null default false,
  -- When the school declines: is the registration fee paid with the application given back?
  registration_refundable boolean not null default true,
  updated_by              uuid references public.profiles(id) on delete set null,
  updated_at              timestamptz not null default now()
);
create unique index if not exists admission_payment_settings_school_key
  on public.admission_payment_settings (school_id) where program_id is null;
create unique index if not exists admission_payment_settings_program_key
  on public.admission_payment_settings (program_id) where program_id is not null;
create index if not exists admission_payment_settings_school_idx on public.admission_payment_settings (school_id);

create table if not exists public.admission_payments (
  id                       uuid primary key default gen_random_uuid(),
  school_id                uuid not null references public.schools(id) on delete cascade,
  -- Kept when the application goes: money may still be owed back.
  application_id           uuid unique references public.student_applications(id) on delete set null,
  payer_kind               text not null constraint admission_pay_payer_check check (payer_kind in ('applicant','sponsor')),
  payer_name               text not null default '',
  payer_email              text,
  student_name             text not null default '',
  due_when                 text not null constraint admission_pay_when_check check (due_when in ('application','approval')),
  registration_cents       integer not null default 0 constraint admission_pay_registration_check check (registration_cents >= 0),
  tuition_cents            integer not null default 0 constraint admission_pay_tuition_check check (tuition_cents >= 0),
  tuition_percent          integer,
  currency                 text not null default 'usd',
  registration_refundable  boolean not null default true,
  terms_accepted_at        timestamptz,
  status                   text not null default 'due'
    constraint admission_pay_status_check check (status in ('due','paid','waived','refunding','refund_owed','refunded','kept')),
  -- The school approved; the payment is what is missing (due_when = 'approval').
  accepted_at              timestamptz,
  accepted_by              uuid references public.profiles(id) on delete set null,
  accepted_options         jsonb,
  method                   text constraint admission_pay_method_check check (method in ('stripe','zelle','other')),
  reference                text,
  stripe_session_id        text,
  stripe_payment_intent_id text,
  paid_at                  timestamptz,
  received_by              uuid references public.profiles(id) on delete set null,
  waived_at                timestamptz,
  waived_by                uuid references public.profiles(id) on delete set null,
  waiver_reason            text,
  -- To give back / given back so far.
  refund_cents             integer not null default 0,
  refunded_cents           integer not null default 0,
  refund_error             text,
  refund_reference         text,
  refunded_at              timestamptz,
  refunded_by              uuid references public.profiles(id) on delete set null,
  -- Moved to the student's tuition account.
  applied_at               timestamptz,
  reminded_at              timestamptz,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint admission_pay_amount_check check (registration_cents + tuition_cents > 0),
  constraint admission_pay_refund_check check (refunded_cents >= 0 and refunded_cents <= registration_cents + tuition_cents)
);
create unique index if not exists admission_payments_intent_key
  on public.admission_payments (stripe_payment_intent_id) where stripe_payment_intent_id is not null;
create index if not exists admission_payments_school_idx on public.admission_payments (school_id, status);
create index if not exists admission_payments_paid_idx on public.admission_payments (school_id, paid_at) where paid_at is not null;

do $$
declare tbl text;
begin
  foreach tbl in array array['admission_payment_settings','admission_payments'] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('revoke all on public.%I from anon, authenticated', tbl);
    execute format('grant all on public.%I to service_role', tbl);
  end loop;
end $$;

-- The new owner power (owner-powers.sql), given one by one like the others.
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.school_owner_power_grants'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%web_address%'
  loop
    execute format('alter table public.school_owner_power_grants drop constraint %I', c);
  end loop;
end $$;
alter table public.school_owner_power_grants
  add constraint school_owner_power_grants_power_check
  check (power in ('payouts', 'web_address', 'deletion', 'admission_payments'));

notify pgrst, 'reload schema';
