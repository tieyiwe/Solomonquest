-- Run in the Supabase SQL editor. Idempotent: safe to run more than once.
-- Run AFTER tuition-ledger.sql, admissions-pricing.sql and zelle-payments.sql.
--
-- Fees & tuition setup (admin > Tuition):
--
--   registration_fees                 the one-time registration fee: one
--                                     school-wide default row (program_id and
--                                     course_id null) plus optional overrides
--                                     per program or per stand-alone course
--                                     (amount 0 = no registration fee there).
--                                     Not the application fee, which an
--                                     applicant pays to apply (admissions).
--   tuition_payments.charge_kind      'tuition' (a program/course plan) or
--                                     'registration' (the one-time fee)
--   tuition_payments_one_registration a student is charged the registration
--                                     fee at most once per school
--   tuition_payments.tuition_plan_id  now nullable, ON DELETE SET NULL: a
--                                     student's charges (money records) are
--                                     never deleted because a price plan,
--                                     program or course was removed. Before
--                                     this, deleting a plan cascaded to every
--                                     student's tuition record.
--
-- RLS is enabled with NO policies on the new table and anon/authenticated
-- have no grants: only the API (service role) reads or writes it. Before this
-- file is run the API keeps working: registration fees show as "not set up
-- yet" and enrolment only creates program / course tuition.

-- ─── Charges survive plan / program / course deletes ─────────────────────────
alter table public.tuition_payments alter column tuition_plan_id drop not null;

do $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def
    from pg_constraint
   where conname = 'tuition_payments_tuition_plan_id_fkey'
     and conrelid = 'public.tuition_payments'::regclass;
  if v_def is null or v_def not like '%ON DELETE SET NULL%' then
    if v_def is not null then
      alter table public.tuition_payments drop constraint tuition_payments_tuition_plan_id_fkey;
    end if;
    alter table public.tuition_payments
      add constraint tuition_payments_tuition_plan_id_fkey
      foreign key (tuition_plan_id) references public.tuition_plans(id) on delete set null;
  end if;
end $$;

create index if not exists tuition_payments_plan_idx on public.tuition_payments (tuition_plan_id);

-- ─── What a charge is for ────────────────────────────────────────────────────
alter table public.tuition_payments add column if not exists charge_kind text not null default 'tuition';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tuition_payments_charge_kind_check') then
    alter table public.tuition_payments
      add constraint tuition_payments_charge_kind_check check (charge_kind in ('tuition', 'registration'));
  end if;
end $$;

-- Never charge the registration fee twice (two admins / two enrolments racing).
create unique index if not exists tuition_payments_one_registration
  on public.tuition_payments (school_id, student_id)
  where charge_kind = 'registration';

-- ─── Registration fee settings ───────────────────────────────────────────────
create table if not exists public.registration_fees (
  id            uuid primary key default gen_random_uuid(),
  school_id     uuid not null references public.schools(id) on delete cascade,
  -- Both null = the school default. Config rows only: deleting the program
  -- or course removes its override, never a student's charge.
  program_id    uuid references public.programs(id) on delete cascade,
  course_id     uuid references public.courses(id) on delete cascade,
  amount_cents  integer not null default 0,
  currency      text not null default 'usd',
  updated_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'registration_fees_amount_check') then
    alter table public.registration_fees
      add constraint registration_fees_amount_check check (amount_cents >= 0 and amount_cents <= 1000000000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'registration_fees_scope_check') then
    alter table public.registration_fees
      add constraint registration_fees_scope_check check (program_id is null or course_id is null);
  end if;
end $$;

create unique index if not exists registration_fees_school_default
  on public.registration_fees (school_id) where program_id is null and course_id is null;
create unique index if not exists registration_fees_one_per_program
  on public.registration_fees (program_id) where program_id is not null;
create unique index if not exists registration_fees_one_per_course
  on public.registration_fees (course_id) where course_id is not null;
create index if not exists registration_fees_updated_by_idx on public.registration_fees (updated_by);

alter table public.registration_fees enable row level security;
revoke all on table public.registration_fees from anon, authenticated;
