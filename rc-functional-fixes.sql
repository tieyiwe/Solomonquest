-- rc-functional-fixes.sql
-- Run in the Supabase SQL editor AFTER prior-grades.sql (the last file
-- before it). Idempotent: safe to run more than once. Until it has run, the
-- API keeps working exactly as before (it checks for these columns).
--
-- KEEP WHAT APPLICANTS WROTE
-- ==========================
-- 1. student_applications.applicant_message
--    The apply page asks for an optional "Message" when a school has no
--    application questions of its own. The API dropped it: it was never
--    stored and admins never saw it. It is now saved here and shown on the
--    application in Admin > Admissions.
--
-- 2. application_form_responses.field_label (+ field_id ON DELETE SET NULL)
--    Removing a question from the application form (Admin > Settings >
--    Application form) deleted every applicant's answer to it, because the
--    answers' foreign key cascaded. Each answer now keeps the question's
--    wording from when it was submitted, and removing the question only
--    unlinks the answer: past applications still show "question: answer".
--    Existing answers are backfilled with their question's current label.

alter table public.student_applications
  add column if not exists applicant_message text;

alter table public.application_form_responses
  add column if not exists field_label text;

update public.application_form_responses r
   set field_label = f.label
  from public.application_form_fields f
 where f.id = r.field_id
   and r.field_label is null;

do $$
declare
  v_name text;
begin
  -- The FK from field_id to application_form_fields, whatever it is called.
  select c.conname into v_name
    from pg_constraint c
   where c.conrelid = 'public.application_form_responses'::regclass
     and c.contype = 'f'
     and c.confrelid = 'public.application_form_fields'::regclass
   limit 1;
  if v_name is not null and exists (
    select 1 from pg_constraint where conname = v_name and conrelid = 'public.application_form_responses'::regclass and confdeltype <> 'n'
  ) then
    execute format('alter table public.application_form_responses drop constraint %I', v_name);
    v_name := null;
  end if;
  if v_name is null then
    alter table public.application_form_responses
      add constraint application_form_responses_field_id_fkey
      foreign key (field_id) references public.application_form_fields(id) on delete set null;
  end if;
end $$;
