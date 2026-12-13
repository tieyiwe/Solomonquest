-- Run in the Supabase SQL editor AFTER admissions-pricing.sql. Idempotent:
-- safe to run more than once.
--
-- Keeps a copy of the congratulations email each approved applicant was
-- sent, so the admin's "Preview email" shows exactly what the student got,
-- and the details the post-approval summary shows:
--
--   congrats_email_to            the address it was sent to
--   congrats_email_locale        the language it was written in (en, pt, ...)
--   congrats_email_account_kind  the account step it carried: 'sign_in'
--                                (go to your dashboard) or 'set_up' (choose a
--                                password)
--   congrats_email_subject       its subject line
--   congrats_email_html          its HTML. A one-time password set-up link is
--                                never stored: it is replaced by the sign-in
--                                page's "get a new link" address first.
--
-- Without these columns everything still works: the email is sent and its
-- status recorded as before, and "Preview email" re-renders it instead.
-- student_applications already has RLS enabled (API / service role only).

alter table public.student_applications add column if not exists congrats_email_to text;
alter table public.student_applications add column if not exists congrats_email_locale text;
alter table public.student_applications add column if not exists congrats_email_account_kind text;
alter table public.student_applications add column if not exists congrats_email_subject text;
alter table public.student_applications add column if not exists congrats_email_html text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'student_applications_congrats_email_account_kind_check') then
    alter table public.student_applications
      add constraint student_applications_congrats_email_account_kind_check
      check (congrats_email_account_kind is null or congrats_email_account_kind in ('sign_in', 'set_up'));
  end if;
end $$;

-- Tell PostgREST about the new columns right away.
notify pgrst, 'reload schema';
