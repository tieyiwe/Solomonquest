-- sponsorship-donations.sql
-- SPONSORSHIPS (someone applies on behalf of a student and pays part or all
-- of the tuition) and DONATIONS (gifts to a school). Both are off until a
-- school turns them on in Giving.
--
-- Run in the Supabase SQL editor AFTER school-live-view.sql.
-- Idempotent: safe to run twice. Until it has run, both features stay hidden.
--
--   * school_giving_settings     one row per school: the two switches, the
--     smallest share of tuition a sponsor may cover, the texts and amounts.
--   * program_sponsor_minimums   a program's own smallest share.
--   * application_sponsors       the sponsor of one application: who they are,
--     how they know the student, the share they promised, and when they
--     confirmed they are financially responsible.
--   * donations                  one row per gift.
--
-- Only the API's service role reads or writes them.

create table if not exists public.school_giving_settings (
  school_id           uuid primary key references public.schools(id) on delete cascade,
  sponsorship_enabled boolean not null default false,
  sponsor_min_percent integer not null default 50
    constraint school_giving_min_percent_check check (sponsor_min_percent between 5 and 100 and sponsor_min_percent % 5 = 0),
  sponsorship_message text,
  donations_enabled   boolean not null default false,
  donation_message    text,
  -- How to give another way than card or Zelle (bank transfer, cheque, in person).
  donation_instructions text,
  donation_amounts    integer[] not null default '{2500,5000,10000,25000}',
  donation_currency   text not null default 'usd',
  updated_by          uuid references public.profiles(id) on delete set null,
  updated_at          timestamptz not null default now()
);

create table if not exists public.program_sponsor_minimums (
  program_id  uuid primary key references public.programs(id) on delete cascade,
  school_id   uuid not null references public.schools(id) on delete cascade,
  min_percent integer not null
    constraint program_sponsor_min_check check (min_percent between 5 and 100 and min_percent % 5 = 0),
  updated_at  timestamptz not null default now()
);
create index if not exists program_sponsor_minimums_school_idx on public.program_sponsor_minimums (school_id);

create table if not exists public.application_sponsors (
  id                  uuid primary key default gen_random_uuid(),
  application_id      uuid not null unique references public.student_applications(id) on delete cascade,
  school_id           uuid not null references public.schools(id) on delete cascade,
  first_name          text not null,
  last_name           text not null,
  email               text not null,
  phone               text not null,
  relationship        text not null
    constraint application_sponsors_relationship_check check (relationship in ('parent','guardian','family','friend','employer','church','organization','mentor','other')),
  relationship_other  text,
  percent             integer not null
    constraint application_sponsors_percent_check check (percent between 5 and 100),
  locale              text,
  -- The moment they ticked "I will be financially responsible".
  responsible_at      timestamptz not null default now(),
  -- The school spoke to them (or an admin vouched for them).
  contacted_at        timestamptz,
  contacted_by        uuid references public.profiles(id) on delete set null,
  -- After approval: their account, and whether this sponsorship made the parent link.
  sponsor_id          uuid references public.profiles(id) on delete set null,
  linked_student_id   uuid references public.profiles(id) on delete set null,
  access_note         text,
  approved_email_at   timestamptz,
  ended_at            timestamptz,
  ended_by            uuid references public.profiles(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists application_sponsors_school_idx on public.application_sponsors (school_id, created_at desc);
create index if not exists application_sponsors_sponsor_idx on public.application_sponsors (sponsor_id) where sponsor_id is not null;

-- An application made by a sponsor carries the student's address, which only
-- the sponsor typed: the student proves it by opening the link in their
-- admission letter. The sponsor's own address was confirmed with a code.
alter table public.student_applications add column if not exists sponsored boolean not null default false;
alter table public.student_applications drop constraint if exists student_applications_guest_verified_check;
alter table public.student_applications
  add constraint student_applications_guest_verified_check check (
    applicant_id is not null or (applicant_email is not null and (email_verified_at is not null or sponsored))
  ) not valid;

create table if not exists public.donations (
  id                       uuid primary key default gen_random_uuid(),
  school_id                uuid not null references public.schools(id) on delete cascade,
  donor_name               text not null,
  donor_email              text not null,
  donor_phone              text,
  message                  text,
  locale                   text,
  amount_cents             integer not null constraint donations_amount_check check (amount_cents > 0),
  currency                 text not null default 'usd',
  method                   text not null constraint donations_method_check check (method in ('card','zelle','other')),
  status                   text not null default 'pending'
    constraint donations_status_check check (status in ('pending','received','cancelled','refunded')),
  reference                text not null,
  stripe_session_id        text,
  stripe_payment_intent_id text,
  refunded_cents           integer not null default 0,
  received_at              timestamptz,
  confirmed_by             uuid references public.profiles(id) on delete set null,
  thanked_at               timestamptz,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);
create unique index if not exists donations_school_reference_key on public.donations (school_id, reference);
create unique index if not exists donations_payment_intent_key on public.donations (stripe_payment_intent_id) where stripe_payment_intent_id is not null;
create index if not exists donations_school_idx on public.donations (school_id, created_at desc);

do $$
declare tbl text;
begin
  foreach tbl in array array['school_giving_settings','program_sponsor_minimums','application_sponsors','donations'] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('revoke all on public.%I from anon, authenticated', tbl);
    execute format('grant all on public.%I to service_role', tbl);
  end loop;
end $$;

notify pgrst, 'reload schema';
