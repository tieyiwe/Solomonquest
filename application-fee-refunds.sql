-- application-fee-refunds.sql
-- APPLICATION FEES REFUNDED IN STRIPE reach the books.
--
-- An application fee paid by card and then refunded in the school's own
-- Stripe dashboard stayed "paid" here: the P&L and its "by card" total still
-- counted money the school no longer had. (Tuition, donations and admission
-- payments already followed Stripe's refunds.)
--
-- Run in the Supabase SQL editor AFTER admission-payments.sql.
-- Idempotent: safe to run twice.
--
--   * student_applications.fee_refunded_cents: what Stripe says was given
--     back of the application fee (0 to the fee). Written only by the API's
--     service role, from Stripe's refund events.

alter table public.student_applications
  add column if not exists fee_refunded_cents integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.student_applications'::regclass and conname = 'student_applications_fee_refunded_check'
  ) then
    alter table public.student_applications
      add constraint student_applications_fee_refunded_check check (fee_refunded_cents >= 0);
  end if;
end $$;

-- Refund events find the fee by its PaymentIntent.
create index if not exists student_applications_fee_intent_idx
  on public.student_applications (fee_stripe_payment_intent_id) where fee_stripe_payment_intent_id is not null;

notify pgrst, 'reload schema';
