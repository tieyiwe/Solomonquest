-- school-money-records.sql
-- The books of a school that is deleted for good.
--
-- Run in the Supabase SQL editor AFTER view-as-credentials.sql, before deploying.
-- Idempotent: safe to run twice. Until it has run, deleting works as before.
--
--   * sq_money_owed(school, person)   what is still owed between a school and
--     people: refunds to give, credit, payments held for an application, open
--     bank disputes, payments someone says they made and nobody has checked,
--     and (kind 'balance') what a student still owes the school.
--   * purge_school()   refuses while the school owes or holds anything, and
--     copies its money records to the tables below in the same transaction:
--     never one without the other. The hourly deletion of expired archives
--     skips a school it can't delete and goes on with the rest.
--   * purge_account()   a super admin's delete of an account: refused while
--     any school owes that person, or they owe a school.
--   * school_money_records / school_money_record_rows   the copy: payments with
--     their receipt numbers, refunds and discounts, charges, application fees,
--     admission payments, donations, expenses, disputes, and each student's
--     balance, with people's names as they stood. No e-mail or home address,
--     phone number, age, note or grade. The former owner reads and downloads
--     them from their own account, super admins from the console; the API's
--     scheduled work deletes them 7 years after the school was deleted
--     (lib/schoolRecords.ts).
--     When the owner's own account is deleted, the records stay for super
--     admins only (tax offices can ask for them), without a link to a person.
--
-- Only the API's service role reads or writes them.

create table if not exists public.school_money_records (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null,          -- no link: the school is gone
  school_name text not null,
  owner_id    uuid references public.profiles(id) on delete set null,
  owner_name  text,
  counts      jsonb not null default '{}'::jsonb,
  totals      jsonb not null default '[]'::jsonb,
  deleted_at  timestamptz not null default now()
);
create unique index if not exists school_money_records_school_key on public.school_money_records (school_id);
create index if not exists school_money_records_owner_idx on public.school_money_records (owner_id) where owner_id is not null;

create table if not exists public.school_money_record_rows (
  record_id uuid not null references public.school_money_records(id) on delete cascade,
  section   text not null,
  n         integer not null,
  row       jsonb not null,
  primary key (record_id, section, n)
);

do $$
declare tbl text;
begin
  foreach tbl in array array['school_money_records', 'school_money_record_rows'] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('revoke all on public.%I from anon, authenticated', tbl);
    execute format('grant all on public.%I to service_role', tbl);
  end loop;
end $$;

-- ─── Names, as people are shown in the books ────────────────────────────────
create or replace function public.sq_book_name(p_id uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select nullif(trim(concat_ws(' ', p.first_name, p.last_name)), '') from public.profiles p where p.id = p_id), 'Unknown');
$$;

-- ─── Each student's account, per currency ───────────────────────────────────
-- The same figures as computeStatement() (lib/tuitionLedgerCore.ts): what was
-- billed and charged, less what was paid and taken off. Positive: the student
-- still owes; negative: the school owes them.
create or replace function public.sq_student_balances(p_school uuid, p_user uuid)
returns table (school_id uuid, student_id uuid, currency text, billed_cents bigint, paid_cents bigint, discount_cents bigint, balance_cents bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with lines as (
    select tp.school_id, tp.student_id, lower(coalesce(nullif(tp.currency, ''), 'usd')) as currency,
           coalesce((select sum(i.amount_cents) from public.tuition_installments i where i.payment_id = tp.id), tp.amount_cents)::bigint as billed,
           0::bigint as paid, 0::bigint as discount
      from public.tuition_payments tp
     where tp.status is distinct from 'failed'
       and (p_school is null or tp.school_id = p_school) and (p_user is null or tp.student_id = p_user)
    union all
    select e.school_id, e.student_id, lower(coalesce(nullif(e.currency, ''), 'usd')),
           case when e.kind = 'adjustment' and e.amount_cents < 0 then -e.amount_cents else 0 end,
           case e.kind when 'payment' then abs(e.amount_cents) when 'refund' then -abs(e.amount_cents) else 0 end,
           case when e.kind in ('discount', 'waiver') then abs(e.amount_cents) when e.kind = 'adjustment' and e.amount_cents > 0 then e.amount_cents else 0 end
      from public.tuition_ledger_entries e
     where e.voided_at is null
       and (p_school is null or e.school_id = p_school) and (p_user is null or e.student_id = p_user)
  )
  select l.school_id, l.student_id, l.currency, sum(l.billed)::bigint, sum(l.paid)::bigint, sum(l.discount)::bigint, sum(l.billed - l.paid - l.discount)::bigint
    from lines l
   group by l.school_id, l.student_id, l.currency;
$$;

-- ─── What is owed, held or disputed ─────────────────────────────────────────
-- Of one school, of one person (in every school), or both.
create or replace function public.sq_money_owed(p_school uuid default null, p_user uuid default null)
returns table (school_id uuid, kind text, person text, amount_cents bigint, currency text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- The student still owes the school.
  select b.school_id, 'balance', public.sq_book_name(b.student_id), b.balance_cents, b.currency
    from public.sq_student_balances(p_school, p_user) b where b.balance_cents > 0
  union all
  -- They paid more than they were billed (credit from a discount alone isn't money to give back).
  select b.school_id, 'credit', public.sq_book_name(b.student_id), least(-b.balance_cents, b.paid_cents), b.currency
    from public.sq_student_balances(p_school, p_user) b where b.balance_cents < 0 and b.paid_cents > 0
  union all
  -- A deposit the school holds, or said it would give back.
  select p.school_id, case when p.status = 'paid' then 'held' else 'refund' end, p.payer_name,
         case when p.status = 'paid' then p.registration_cents + p.tuition_cents else greatest(p.refund_cents - p.refunded_cents, 0) end, lower(p.currency)
    from public.admission_payments p
   where ((p.status = 'paid' and p.applied_at is null) or p.status in ('refunding', 'refund_owed'))
     and (p_school is null or p.school_id = p_school)
     and (p_user is null
          or exists (select 1 from public.student_applications a where a.id = p.application_id and a.applicant_id = p_user)
          or exists (select 1 from public.application_sponsors s where s.application_id = p.application_id and s.sponsor_id = p_user))
  union all
  -- A course paid for and not enrolled in yet, or declined and its card payment not given back.
  select a.school_id, case when a.status = 'rejected' then 'refund' else 'held' end,
         coalesce(nullif(trim(concat_ws(' ', a.applicant_first_name, a.applicant_last_name)), ''), public.sq_book_name(a.applicant_id)),
         a.fee_amount_cents - coalesce(a.fee_refunded_cents, 0), lower(coalesce(a.fee_currency, 'usd'))
    from public.student_applications a
   where a.kind = 'enrollment' and a.fee_status = 'paid' and a.status is distinct from 'approved'
     and (a.status is distinct from 'rejected' or a.fee_stripe_payment_intent_id is not null)
     and coalesce(a.fee_amount_cents, 0) > coalesce(a.fee_refunded_cents, 0)
     and (p_school is null or a.school_id = p_school) and (p_user is null or a.applicant_id = p_user)
  union all
  select d.school_id, 'dispute', coalesce(nullif(d.person_name, ''), 'Unknown'), d.amount_cents, lower(d.currency)
    from public.payment_disputes d
   where d.status not in ('won', 'lost', 'warning_closed', 'prevented')
     and (p_school is null or d.school_id = p_school)
     and (p_user is null or d.student_id = p_user
          or exists (select 1 from public.student_applications a where a.id = d.application_id and a.applicant_id = p_user))
  union all
  -- Someone says they sent it (Zelle); nobody at the school has checked yet.
  select r.school_id, 'unchecked', public.sq_book_name(r.payer_id), r.amount_cents, lower(r.currency)
    from public.manual_payment_reports r
   where r.status = 'pending' and (p_school is null or r.school_id = p_school) and (p_user is null or p_user in (r.payer_id, r.student_id));
$$;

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

-- ─── The books, row by row ──────────────────────────────────────────────────
-- For the copy, and for the download offered before anything is deleted.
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

-- What came in and went out, per currency.
create or replace function public.sq_books_totals(p_rows jsonb)
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(to_jsonb(t) order by t.currency), '[]'::jsonb) from (
    select x ->> 'currency' as currency,
           coalesce(sum((x ->> 'cents')::bigint) filter (where s in ('payments') and x ->> 'type' = 'payment' and x ->> 'status' = 'active'), 0) as "tuitionCents",
           coalesce(sum(-(x ->> 'cents')::bigint) filter (where s in ('payments') and x ->> 'type' = 'refund' and x ->> 'status' = 'active'), 0) as "refundedCents",
           coalesce(sum((x ->> 'cents')::bigint - coalesce((x ->> 'refundedCents')::bigint, 0)) filter (where s = 'fees'), 0) as "feesCents",
           coalesce(sum((x ->> 'cents')::bigint - coalesce((x ->> 'refundedCents')::bigint, 0)) filter (where s = 'donations'), 0) as "donationsCents",
           coalesce(sum((x ->> 'cents')::bigint) filter (where s = 'expenses'), 0) as "expensesCents"
      from (select e ->> 's' as s, e -> 'r' as x from jsonb_array_elements(p_rows) e) r
     group by 1
  ) t;
$$;

create or replace function public.keep_school_money_records(p_school uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
  v_rows integer;
begin
  insert into public.school_money_records (school_id, school_name, owner_id, owner_name)
  select s.id, s.name, s.owner_id, case when s.owner_id is null then null else public.sq_book_name(s.owner_id) end
    from public.schools s where s.id = p_school
  returning id into v_id;
  insert into public.school_money_record_rows (record_id, section, n, "row")
  select v_id, b.section, b.n, b."row" from public.sq_school_books(p_school) b;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    -- A school that never had any money: nothing to keep.
    delete from public.school_money_records where id = v_id;
    return null;
  end if;
  update public.school_money_records r
     set counts = (select jsonb_object_agg(c.section, c.k) from (select w.section, count(*) as k from public.school_money_record_rows w where w.record_id = v_id group by w.section) c),
         totals = (select public.sq_books_totals(jsonb_agg(jsonb_build_object('s', w.section, 'r', w."row"))) from public.school_money_record_rows w where w.record_id = v_id and w.section <> 'balances')
   where r.id = v_id;
  return v_id;
end;
$$;

-- ─── The platform's own delete of an account ────────────────────────────────
-- It empties every school's records of that person, so it is refused while any
-- of them still owes or is owed money, in the same transaction as the deletion.
-- (A school's admin deletes through sq_purge_member: only their own school's.)
create or replace function public.purge_account(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owed text;
begin
  perform 1 from public.profiles where id = p_user for update;
  select string_agg(distinct o.kind, ',') into v_owed from public.sq_money_owed(null, p_user) o;
  if v_owed is not null then
    raise exception 'money_owed: %', v_owed;
  end if;
  return public.purge_user(p_user);
end;
$$;

-- ---------------------------------------------------------------------------
-- (also in purge-tools.sql: keep the two the same)
-- Permanently delete one school and everything that belongs to it. Accounts
-- of its members are kept (they lose their school link and can join another).
-- Refused while the school owes someone money, holds a payment, or a bank has
-- a payment of its under dispute; its money records are kept for its owner
-- first (school-money-records.sql; without that file, as before).
create or replace function public.purge_school(p_school uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_counts jsonb;
  v_owed text;
begin
  -- Locked: a payment that arrives while it is being deleted waits, and then finds no school.
  perform 1 from public.schools where id = p_school for update;
  if not found then
    raise exception 'purge_school: school not found';
  end if;
  if to_regprocedure('public.sq_money_owed(uuid,uuid)') is not null then
    execute 'select string_agg(distinct o.kind, '','') from public.sq_money_owed($1, null) o where o.kind <> ''balance''' into v_owed using p_school;
    if v_owed is not null then
      raise exception 'money_owed: %', v_owed;
    end if;
    execute 'select public.keep_school_money_records($1)' using p_school;
  end if;
  v_counts := public.sq_purge_rows('public.schools'::regclass, format('id = %L::uuid', p_school), 0, 'school');
  return jsonb_build_object('school_id', p_school, 'rows', v_counts);
end;
$$;

-- (also in rc-security-fixes.sql and school-archive-expiry.sql: keep the three the same)
create or replace function public.purge_expired_school_archives()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  e record;
  v_done jsonb := '[]'::jsonb;
begin
  if to_regclass('public.school_archive') is null or to_regprocedure('public.purge_school(uuid)') is null then
    return v_done;
  end if;
  for e in
    select a.id, a.school_id
    from public.school_archive a
    join public.schools s on s.id = a.school_id
    where a.restored_at is null
      and a.permanently_deleted_at is null
      and a.restore_deadline < now()
      and s.deleted_at is not null
    order by a.restore_deadline
  loop
    exit when jsonb_array_length(v_done) >= 20;
    -- Lock and re-check: a restore that committed after the list above was
    -- read (or is committing now: this waits for it) wins.
    perform 1 from public.schools s where s.id = e.school_id and s.deleted_at is not null for update;
    if not found then continue; end if;
    perform 1 from public.school_archive a
      where a.id = e.id and a.restored_at is null and a.permanently_deleted_at is null and a.restore_deadline < now()
      for update;
    if not found then continue; end if;
    -- One that can't go (it still owes money: purge_school refuses) stays
    -- archived, and never stops the others or the rest of the hourly work.
    begin
      perform public.purge_school(e.school_id);
      update public.school_archive set permanently_deleted_at = now() where id = e.id;
      v_done := v_done || jsonb_build_array(e.school_id);
    exception when others then
      raise warning 'purge_expired_school_archives: school % kept: %', e.school_id, sqlerrm;
    end;
  end loop;
  -- Entries whose school row is already gone (deleted another way): close them.
  update public.school_archive a
     set permanently_deleted_at = now()
   where a.restored_at is null
     and a.permanently_deleted_at is null
     and a.restore_deadline < now()
     and not exists (select 1 from public.schools s where s.id = a.school_id);
  return v_done;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'sq_book_name(uuid)', 'sq_student_balances(uuid, uuid)', 'sq_money_owed(uuid, uuid)', 'sq_school_books(uuid, text)',
    'sq_books_totals(jsonb)', 'keep_school_money_records(uuid)', 'purge_account(uuid)', 'purge_school(uuid)', 'purge_expired_school_archives()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
