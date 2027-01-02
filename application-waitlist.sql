-- =============================================================
-- SolomonQuest: "tell me when applications open", and opening them on a
-- date chosen ahead of time (owner's request, 2026-12-28)
--
-- application_waitlist: people who left their name and e-mail address while
-- a school (or one of its programs) wasn't taking applications. Each gets
-- one e-mail when it opens (lib/applicationWaitlist.ts). The school's admins
-- see the list, with when each person joined and when they were told.
-- schools.applications_open_at / programs.opens_at: when the API opens them
-- by itself (lib/scheduledOpenings.ts). Null: nothing is planned.
--
-- Only the API (service role) reads or writes the list.
-- Run in the Supabase SQL editor. Safe to run more than once.
-- =============================================================
create table if not exists public.application_waitlist (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  -- Null: any program of the school.
  program_id uuid references public.programs(id) on delete cascade,
  name text not null check (length(name) between 1 and 100),
  email text not null check (email = lower(email) and length(email) <= 254),
  locale text,
  -- Who asked, as a keyed hash of the network address: only for the daily limit.
  requester_hash text,
  created_at timestamptz not null default now(),
  notified_at timestamptz,
  attempts integer not null default 0,
  next_try_at timestamptz,
  last_error text
);
-- Once per person and program while they wait. After they were told, they may join again.
create unique index if not exists application_waitlist_waiting_key on public.application_waitlist
  (school_id, coalesce(program_id, '00000000-0000-0000-0000-000000000000'::uuid), email) where notified_at is null;
create index if not exists application_waitlist_school_idx on public.application_waitlist (school_id, created_at desc);
create index if not exists application_waitlist_program_idx on public.application_waitlist (program_id);
create index if not exists application_waitlist_email_idx on public.application_waitlist (email);
create index if not exists application_waitlist_requester_idx on public.application_waitlist (requester_hash, created_at);

alter table public.application_waitlist enable row level security;
revoke all on table public.application_waitlist from anon, authenticated;
grant all on table public.application_waitlist to service_role;

alter table public.schools add column if not exists applications_open_at timestamptz;
alter table public.programs add column if not exists opens_at timestamptz;
create index if not exists schools_applications_open_at_idx on public.schools (applications_open_at) where applications_open_at is not null;
create index if not exists programs_opens_at_idx on public.programs (opens_at) where opens_at is not null;

-- The school's own words. Null: SolomonQuest's text, in the reader's language.
alter table public.school_admission_settings add column if not exists waitlist_title text;
alter table public.school_admission_settings add column if not exists waitlist_message text;
alter table public.school_admission_settings add column if not exists waitlist_email_subject text;
alter table public.school_admission_settings add column if not exists waitlist_email_message text;

-- Takes the next people to tell: p_people of them, with everything of theirs
-- that is open now. A program's list waits until the program AND the school
-- are open. Two servers never take the same person (the lock); a server that
-- stops half-way leaves them for ten minutes later.
create or replace function public.claim_application_waitlist(p_people integer default 25)
returns setof public.application_waitlist
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtext('application_waitlist'));
  return query
  with due as (
    select w.id, w.school_id, w.email, w.created_at
      from public.application_waitlist w
      join public.schools s on s.id = w.school_id and s.applications_open is true and s.is_active is not false and s.deleted_at is null
      left join public.programs p on p.id = w.program_id
     where w.notified_at is null and w.attempts < 12 and (w.next_try_at is null or w.next_try_at <= now())
       and (w.program_id is null or (p.is_active is not false and p.deleted_at is null))
  ), people as (
    select d.school_id, d.email from due d group by d.school_id, d.email order by min(d.created_at) limit greatest(1, least(p_people, 200))
  )
  update public.application_waitlist w
     set attempts = w.attempts + 1, next_try_at = now() + interval '10 minutes'
    from due d join people x on x.school_id = d.school_id and x.email = d.email
   where w.id = d.id
  returning w.*;
end;
$$;
revoke all on function public.claim_application_waitlist(integer) from public, anon, authenticated;
grant execute on function public.claim_application_waitlist(integer) to service_role;

-- Someone whose account is deleted for good leaves the lists too.
create or replace function public.sq_forget_waitlist()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.email is not null then
    delete from public.application_waitlist where email = lower(trim(old.email));
  end if;
  return null;
end;
$$;
revoke all on function public.sq_forget_waitlist() from public, anon, authenticated;
drop trigger if exists profiles_forget_waitlist on public.profiles;
create trigger profiles_forget_waitlist after delete on public.profiles for each row execute function public.sq_forget_waitlist();

notify pgrst, 'reload schema';
