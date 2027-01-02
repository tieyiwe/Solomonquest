-- flexible-installments.sql
-- Run in the Supabase SQL editor AFTER apply-first-join.sql (the last file
-- before it). Idempotent: safe to run more than once. Until it has run,
-- tuition keeps working exactly as before; the "Flexible" choice in the price
-- setup answers "run flexible-installments.sql first".
--
-- FLEXIBLE INSTALLMENTS ("as many payments as the family wants")
-- ==============================================================
-- A price plan's installments are either a FIXED number of equal monthly
-- payments (what every plan was until now) or FLEXIBLE: the student is billed
-- the whole amount once, with no schedule, and the family pays any amount,
-- any number of times (card, Zelle, or money the school records), until the
-- balance is 0. Balances, receipts and reminders already come from the
-- tuition ledger (tuition-ledger.sql), which takes partial payments.
--
-- 1. tuition_plans
--    installment_mode   'fixed' (default: every existing plan) or 'flexible'.
--                       A flexible plan always allows installments and full
--                       payment (paying it all at once is one of the "any
--                       amounts") and has installment_count 1 (no schedule).
--    balance_due_date   optional "pay the whole balance by" date, flexible
--                       plans only. Copied onto each student's charge when
--                       they are billed; no date = never overdue.
--
-- 2. tuition_payments.payment_method gains 'flexible' (one charge, one
--    installment row for the full amount). A flexible charge has
--    installment_count 1.
--
-- 3. tuition_installments.due_date may be empty, for a flexible charge with
--    no "pay by" date only (a trigger refuses it for any other charge).
--
-- Changing a plan from fixed to flexible (or back) never touches students
-- already billed: they keep the charge and schedule they were billed with,
-- exactly like any other price change. Only students billed afterwards get
-- the new terms.

-- ─── 1. Plans ────────────────────────────────────────────────────────────────
alter table public.tuition_plans add column if not exists installment_mode text not null default 'fixed';
alter table public.tuition_plans add column if not exists balance_due_date date;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tuition_plans_installment_mode_check') then
    alter table public.tuition_plans
      add constraint tuition_plans_installment_mode_check check (installment_mode in ('fixed', 'flexible'));
  end if;
  -- Flexible = installments allowed, full payment allowed, no fixed count.
  if not exists (select 1 from pg_constraint where conname = 'tuition_plans_flexible_shape_check') then
    alter table public.tuition_plans
      add constraint tuition_plans_flexible_shape_check check (
        installment_mode = 'fixed' or (allow_installments and allow_full_payment and installment_count = 1)
      );
  end if;
  -- A "pay by" date only means something on a flexible plan.
  if not exists (select 1 from pg_constraint where conname = 'tuition_plans_balance_due_date_check') then
    alter table public.tuition_plans
      add constraint tuition_plans_balance_due_date_check check (
        balance_due_date is null or (installment_mode = 'flexible' and balance_due_date between date '2000-01-01' and date '2100-12-31')
      );
  end if;
end $$;

-- ─── 2. Charges ──────────────────────────────────────────────────────────────
do $$
declare
  r record;
begin
  -- Replace the original inline CHECK (payment_method IN ('full', 'installments')),
  -- whatever it was named, with one that also allows 'flexible'.
  for r in
    select conname, pg_get_constraintdef(oid) as def
      from pg_constraint
     where conrelid = 'public.tuition_payments'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) like '%payment_method%'
       and conname <> 'tuition_payments_flexible_count_check'
  loop
    if r.def not like '%flexible%' then
      execute format('alter table public.tuition_payments drop constraint %I', r.conname);
    end if;
  end loop;
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.tuition_payments'::regclass
       and conname = 'tuition_payments_payment_method_check'
  ) then
    alter table public.tuition_payments
      add constraint tuition_payments_payment_method_check check (payment_method in ('full', 'installments', 'flexible'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tuition_payments_flexible_count_check') then
    alter table public.tuition_payments
      add constraint tuition_payments_flexible_count_check check (payment_method <> 'flexible' or installment_count = 1);
  end if;
end $$;

-- ─── 3. No due date: flexible charges only ──────────────────────────────────
alter table public.tuition_installments alter column due_date drop not null;

create or replace function public.tuition_installments_due_date_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.due_date is null and not exists (
    select 1 from public.tuition_payments p where p.id = new.payment_id and p.payment_method = 'flexible'
  ) then
    raise exception 'tuition installment % needs a due date (only a flexible charge may have none)', new.id
      using errcode = '23502';
  end if;
  return new;
end;
$$;

drop trigger if exists tuition_installments_due_date_guard on public.tuition_installments;
create trigger tuition_installments_due_date_guard
  before insert or update of due_date, payment_id on public.tuition_installments
  for each row execute function public.tuition_installments_due_date_guard();

revoke all on function public.tuition_installments_due_date_guard() from public, anon, authenticated;

-- PostgREST: pick up the new columns now.
notify pgrst, 'reload schema';
