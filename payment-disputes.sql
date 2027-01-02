-- payment-disputes.sql
-- CARD PAYMENTS DISPUTED WITH THE BANK (chargebacks), and a school's own
-- suspension of a person until it is settled.
--
-- Run in the Supabase SQL editor AFTER application-fee-refunds.sql.
-- Idempotent: safe to run twice.
--
--   * payment_disputes           one row per dispute Stripe reports about a
--     payment made through SolomonQuest: why, how much, until when the school
--     may answer, and where it stands. The money comes off the books while
--     the bank holds it, and goes back when the school wins.
--   * school_member_suspensions  a person a school has suspended, in that
--     school only: their other schools and their account are not touched.
--     The row goes with the membership.
--
-- Only the API's service role reads or writes them.

create table if not exists public.payment_disputes (
  id                       uuid primary key default gen_random_uuid(),
  school_id                uuid not null references public.schools(id) on delete cascade,
  stripe_dispute_id        text not null unique,
  stripe_payment_intent_id text not null,
  -- What was paid: tuition, an admission payment, an application fee, a gift.
  kind                     text not null
    constraint payment_disputes_kind_check check (kind in ('tuition', 'admission_payment', 'application_fee', 'donation')),
  -- Whose payment it was; their name stays when the account goes.
  student_id               uuid references public.profiles(id) on delete set null,
  person_name              text not null default '',
  application_id           uuid references public.student_applications(id) on delete set null,
  amount_cents             integer not null constraint payment_disputes_amount_check check (amount_cents >= 0),
  currency                 text not null default 'usd',
  -- Stripe's own words (fraudulent, product_not_received, ... / needs_response, won, ...).
  reason                   text not null default 'general',
  status                   text not null,
  -- The bank holds the money now (false for a question before a dispute, and once won).
  money_taken              boolean not null default false,
  respond_by               timestamptz,
  opened_at                timestamptz not null default now(),
  closed_at                timestamptz,
  updated_at               timestamptz not null default now()
);
create index if not exists payment_disputes_school_idx on public.payment_disputes (school_id, opened_at desc);
create index if not exists payment_disputes_intent_idx on public.payment_disputes (stripe_payment_intent_id);
create index if not exists payment_disputes_student_idx on public.payment_disputes (student_id) where student_id is not null;

create table if not exists public.school_member_suspensions (
  user_id      uuid not null,
  school_id    uuid not null,
  dispute_id   uuid references public.payment_disputes(id) on delete set null,
  -- For the school's admins only; the person is told to contact the school.
  note         text constraint school_member_suspensions_note_check check (note is null or length(note) <= 1000),
  suspended_by uuid references public.profiles(id) on delete set null,
  suspended_at timestamptz not null default now(),
  primary key (user_id, school_id),
  constraint school_member_suspensions_member_fkey
    foreign key (user_id, school_id) references public.school_memberships (user_id, school_id) on delete cascade
);
create index if not exists school_member_suspensions_school_idx on public.school_member_suspensions (school_id);

do $$
declare tbl text;
begin
  foreach tbl in array array['payment_disputes', 'school_member_suspensions'] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('revoke all on public.%I from anon, authenticated', tbl);
    execute format('grant all on public.%I to service_role', tbl);
  end loop;
end $$;

-- What a signed-in browser may read directly (chat, live updates) closes too
-- while the person's school has suspended them. Same text as rls-lockdown.sql.
-- Caller's role, or null if not signed in / no profile / suspended.
create or replace function public.current_user_role()
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_prof jsonb;
begin
  if auth.uid() is null then return null; end if;
  select to_jsonb(p) into v_prof from public.profiles p where p.id = auth.uid();
  if v_prof is null or coalesce((v_prof->>'is_suspended')::boolean, false) then
    return null;
  end if;
  -- Suspended by the school they are in (payment-disputes.sql): closed as a
  -- student or parent. sq-work-roles: someone who also works there keeps their work.
  if coalesce(v_prof->>'role', '') not in ('admin', 'teacher', 'staff')
     and to_regclass('public.school_member_suspensions') is not null then
    if exists (select 1 from public.school_member_suspensions x
                where x.user_id = auth.uid() and x.school_id::text = v_prof->>'school_id') then
      return null;
    end if;
  end if;
  return v_prof->>'role';
end;
$$;

-- Caller's school, or null if not signed in / no profile / suspended.
create or replace function public.current_user_school_id()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_prof jsonb;
begin
  if auth.uid() is null then return null; end if;
  select to_jsonb(p) into v_prof from public.profiles p where p.id = auth.uid();
  if v_prof is null or coalesce((v_prof->>'is_suspended')::boolean, false) then
    return null;
  end if;
  -- Suspended by the school they are in (payment-disputes.sql): closed as a
  -- student or parent. sq-work-roles: someone who also works there keeps their work.
  if coalesce(v_prof->>'role', '') not in ('admin', 'teacher', 'staff')
     and to_regclass('public.school_member_suspensions') is not null then
    if exists (select 1 from public.school_member_suspensions x
                where x.user_id = auth.uid() and x.school_id::text = v_prof->>'school_id') then
      return null;
    end if;
  end if;
  return nullif(v_prof->>'school_id', '')::uuid;
end;
$$;

notify pgrst, 'reload schema';
