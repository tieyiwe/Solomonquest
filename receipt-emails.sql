-- =============================================================
-- SolomonQuest: a receipt or refund letter lost in a restart is sent later
-- (owner's decision, 2026-12-30)
--
-- A payment was written down, and the server restarted before its receipt was
-- e-mailed: nobody ever got it. The letter is now noted as due in the same
-- write as the money, and the hourly work sends the ones still due.
--
--   tuition_ledger_entries.receipt_mail    a payment's receipt
--   admission_payments.received_mail       "your payment arrived"
--   admission_payments.returned_mail       "your payment goes back"
--
-- null = no letter is due (all rows from before this file: nothing old is
-- ever sent), 'due', 'sent:<who took it>', or 'none' (nobody to write to).
--
-- Run in the Supabase SQL editor. Safe to run more than once, before or after
-- the new version is live.
-- =============================================================

alter table public.tuition_ledger_entries add column if not exists receipt_mail text;
alter table public.admission_payments add column if not exists received_mail text;
alter table public.admission_payments add column if not exists returned_mail text;

create index if not exists tuition_ledger_entries_mail_due_idx on public.tuition_ledger_entries (recorded_at) where receipt_mail = 'due';
create index if not exists admission_payments_mail_due_idx on public.admission_payments (updated_at) where received_mail = 'due' or returned_mail = 'due';

notify pgrst, 'reload schema';
