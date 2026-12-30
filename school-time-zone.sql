-- A time zone per school: "overdue", "this month" and a program's finish date
-- follow the school's own day instead of the UTC one.
--
-- Run in the Supabase SQL editor after school-money-records.sql and
-- scheduled-work.sql. Safe to run more than once. Nothing changes for a school
-- until it chooses a time zone in Settings, School settings (null = UTC days).

-- An IANA name ("America/Los_Angeles"), checked by the API before it is saved.
alter table public.schools add column if not exists time_zone text;
-- What the person asking for a new school had on the form; copied on approval.
alter table if exists public.school_creation_requests add column if not exists time_zone text;

-- The time zone a school chose (schools.time_zone, school-time-zone.sql), or
-- null: not chosen, no such column yet, or a name this database doesn't know.
-- Defined the same in every file that uses it, so any of them can be run again.
create or replace function public.sq_school_zone(p_school uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  z text;
begin
  select to_jsonb(s) ->> 'time_zone' into z from public.schools s where s.id = p_school;
  if z is null then
    return null;
  end if;
  perform now() at time zone z;
  return z;
exception when others then
  return null;
end;
$$;
revoke all on function public.sq_school_zone(uuid) from public, anon, authenticated;
grant execute on function public.sq_school_zone(uuid) to service_role;

-- ─── Same text as scheduled-work.sql and assignment-start-dates.sql ─────────
-- (programs that finished: by the day at the school)
create or replace function public.scheduled_work_due()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  n integer := 0;
  m integer;
begin
  if to_regclass('public.reminders') is not null then
    execute 'select count(*) from public.reminders where sent = false and send_at <= now()' into m;
    n := n + coalesce(m, 0);
  end if;
  if to_regclass('public.school_digest_settings') is not null then
    execute 'select count(*) from public.school_digest_settings
             where enabled = true and next_run_at is not null and next_run_at <= now()' into m;
    n := n + coalesce(m, 0);
  end if;
  -- assignment-start-dates.sql: published items whose start passed and whose
  -- "now open" notice has not gone out yet.
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'assignments' and column_name = 'open_notified_at') then
    execute 'select count(*) from public.assignments
             where is_published = true and open_notified_at is null
               and available_from is not null and available_from <= now()' into m;
    n := n + coalesce(m, 0);
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'quizzes' and column_name = 'open_notified_at') then
    execute 'select count(*) from public.quizzes
             where is_published = true and open_notified_at is null
               and available_from is not null and available_from <= now()' into m;
    n := n + coalesce(m, 0);
  end if;
  -- "Due tomorrow" notices and the reminders about finished programs are sent
  -- by the API too. They were not counted here, so while nobody was using the
  -- app (a weekend, a holiday) nothing woke the API for them: the notice the
  -- day before a deadline was never sent. Same rules as lib/dueSoon.ts and
  -- lib/programReminders.ts; a notice already sent has its key in
  -- notification_events. (Not a range on the key: "between ':' and ';'" is only
  -- right in the C collation; in en_US it found nothing, and the server was
  -- woken every hour of the day before a deadline.)
  if to_regclass('public.notification_events') is not null and to_regclass('public.assignments') is not null then
    execute 'select count(*) from public.assignments a
             where a.is_published = true and a.due_date > now() and a.due_date <= now() + interval ''24 hours''
               and not exists (select 1 from public.notification_events e
                               where e.created_at > now() - interval ''25 hours''
                                 and starts_with(e.key, ''due_soon:'' || a.id::text || '':''))' into m;
    n := n + coalesce(m, 0);
    if exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'programs' and column_name = 'closed_at')
       and exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'programs' and column_name = 'deleted_at') then
      -- "Finished" by the day at the school; without a time zone, from noon UTC the day after.
      execute 'with q as (
                 select g.*, case when g.zone is null then ((now() - interval ''12 hours'') at time zone ''UTC'')::date
                                  else (now() at time zone g.zone)::date end as today
                 from (select id, end_date, closed_at, is_active, public.sq_school_zone(school_id) as zone
                         from public.programs
                        where deleted_at is null and end_date is not null
                          and end_date <= (now() at time zone ''UTC'')::date
                          and (is_active is not false or closed_at is not null)) g
               ), p as (
                 select id, end_date, is_active is not false as open,
                        case when is_active is not false then today - end_date
                             else floor(extract(epoch from now() - closed_at) / 86400)::int end as days
                 from q where end_date < today
               ), s as (
                 select id, end_date, open,
                        case when days > 75 then null
                             when open then case when days >= 28 then 28 when days >= 14 then 14 when days >= 7 then 7 when days >= 1 then 1 end
                             else case when days >= 60 then 60 when days >= 30 then 30 when days >= 7 then 7 end end as step
                 from p
               )
               select count(*) from s
               where step is not null
                 and not exists (select 1 from public.notification_events e
                                 where e.key = ''program_'' || case when open then ''finished'' else ''next_dates'' end
                                               || '':'' || id::text || '':'' || end_date::text || '':'' || step::text)' into m;
      n := n + coalesce(m, 0);
    end if;
  end if;
  return n;
end;
$$;
revoke all on function public.scheduled_work_due() from public, anon, authenticated;
grant execute on function public.scheduled_work_due() to service_role;

-- ─── Same text as school-money-records.sql ──────────────────────────────────
-- (the dates of the books: the day at the school, as in Accounting)
create or replace function public.sq_school_books(p_school uuid, p_section text default null)
returns table (section text, n integer, "row" jsonb)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- Days at the school (UTC where it hasn't chosen a time zone).
  with z as (select coalesce(public.sq_school_zone(p_school), 'UTC') as zone),
  books as (
    select 'payments'::text as section, e.paid_on::text as k1, e.recorded_at::text || e.id::text as k2, jsonb_build_object(
      'date', e.paid_on, 'receipt', e.receipt_number, 'name', public.sq_book_name(e.student_id), 'type', e.kind, 'label', e.label,
      'method', e.method, 'reference', e.reference, 'currency', upper(e.currency),
      'cents', case e.kind when 'refund' then -abs(e.amount_cents) when 'adjustment' then e.amount_cents else abs(e.amount_cents) end,
      'status', case when e.voided_at is null then 'active' else 'void' end, 'voidReason', e.void_reason) as j
      from public.tuition_ledger_entries e where e.school_id = p_school
    union all
    select 'charges', (tp.created_at at time zone (select zone from z))::date::text, tp.id::text, jsonb_build_object(
      'date', (tp.created_at at time zone (select zone from z))::date, 'name', public.sq_book_name(tp.student_id),
      'for', case when tp.charge_kind = 'registration' then 'Registration fee' else coalesce(
        (select g.name from public.programs g where g.id = tp.program_id), (select c.title from public.courses c where c.id = tp.course_id), 'Tuition') end,
      'currency', upper(tp.currency), 'cents', tp.amount_cents, 'installments', tp.installment_count, 'status', tp.status)
      from public.tuition_payments tp where tp.school_id = p_school
    union all
    select 'fees', (a.fee_paid_at at time zone (select zone from z))::date::text, a.id::text, jsonb_build_object(
      'date', (a.fee_paid_at at time zone (select zone from z))::date,
      'name', coalesce(nullif(trim(concat_ws(' ', a.applicant_first_name, a.applicant_last_name)), ''), public.sq_book_name(a.applicant_id)),
      'for', case when a.kind = 'enrollment' then 'Course enrollment' else 'Application fee' end,
      'method', coalesce(a.fee_payment_method, 'online'), 'reference', a.fee_payment_reference,
      'currency', upper(coalesce(a.fee_currency, 'usd')), 'cents', a.fee_amount_cents, 'refundedCents', a.fee_refunded_cents)
      from public.student_applications a where a.school_id = p_school and a.fee_status = 'paid' and a.fee_amount_cents > 0
    union all
    select 'admission', (p.paid_at at time zone (select zone from z))::date::text, p.id::text, jsonb_build_object(
      'date', (p.paid_at at time zone (select zone from z))::date, 'name', p.payer_name, 'student', p.student_name, 'method', p.method, 'reference', p.reference,
      'currency', upper(p.currency), 'cents', p.registration_cents + p.tuition_cents, 'refundedCents', p.refunded_cents,
      'status', case when p.applied_at is not null then 'moved to tuition' else p.status end)
      from public.admission_payments p where p.school_id = p_school and p.paid_at is not null
    union all
    select 'donations', (d.received_at at time zone (select zone from z))::date::text, d.id::text, jsonb_build_object(
      'date', (d.received_at at time zone (select zone from z))::date, 'name', d.donor_name, 'method', d.method, 'reference', d.reference,
      'currency', upper(d.currency), 'cents', d.amount_cents, 'refundedCents', d.refunded_cents, 'status', d.status)
      from public.donations d where d.school_id = p_school and d.received_at is not null
    union all
    select 'expenses', x.expense_date::text, x.id::text, jsonb_build_object(
      'date', x.expense_date, 'for', x.category, 'label', x.description, 'currency', upper(x.currency), 'cents', x.amount_cents)
      from public.expenses x where x.school_id = p_school
    union all
    select 'disputes', (q.opened_at at time zone (select zone from z))::date::text, q.id::text, jsonb_build_object(
      'date', (q.opened_at at time zone (select zone from z))::date, 'name', q.person_name, 'for', q.kind, 'label', q.reason, 'currency', upper(q.currency), 'cents', q.amount_cents, 'status', q.status)
      from public.payment_disputes q where q.school_id = p_school
    union all
    select 'balances', public.sq_book_name(b.student_id), b.student_id::text || b.currency, jsonb_build_object(
      'name', public.sq_book_name(b.student_id), 'currency', upper(b.currency), 'billedCents', b.billed_cents, 'paidCents', b.paid_cents,
      'discountCents', b.discount_cents, 'cents', b.balance_cents)
      from public.sq_student_balances(p_school, null) b
  )
  select b.section, (row_number() over (partition by b.section order by b.k1, b.k2))::integer, b.j
    from books b where p_section is null or b.section = p_section
   order by 1, 2;
$$;
revoke all on function public.sq_school_books(uuid, text) from public, anon, authenticated;
grant execute on function public.sq_school_books(uuid, text) to service_role;

-- PostgREST caches the schema: make the new columns visible to the API now.
notify pgrst, 'reload schema';
