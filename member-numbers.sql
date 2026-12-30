-- member-numbers.sql
-- Run in the Supabase SQL editor AFTER every other file (it is the last one in
-- the run order). Safe to run more than once. If you later re-run
-- supabase-schema.sql or supabase-schema-extended.sql (they re-create the
-- sign-up trigger), run this file again afterwards.
--
-- ONE ACCOUNT, A MEMBER NUMBER PER SCHOOL
-- =======================================
-- Until now an account had ONE visible ID, profiles.unique_student_id (for
-- example T-AL-12345678: the school's first two letters, T- for a teacher,
-- S- for staff). A trigger (handle_role_change_id) rewrote its letters and
-- prefix whenever profiles.role changed. Since one account can belong to
-- several schools (school-memberships.sql), profiles.role / school_id change
-- on every school switch, so for a teacher of Alpha who is a student of Beta
-- the ID flipped between T-AL-… and BE-… each time they switched, and every
-- school saw whatever the last switch left: transcripts, progress reports,
-- search, parent pages, user lists, CSV exports and bulk import (which
-- matched students by that ID) showed or used the other school's letters.
--
-- Now:
--   * school_member_numbers: one number per (school, person), assigned once
--     when the person first becomes a member of that school, and never
--     changed by a school switch. Format: <prefix><school code>-<8 digits>,
--     the code being the school's first two letters (SQ when it has fewer)
--     and the prefix T- for a teacher, S- for staff of THAT school.
--     Unique worldwide (letters + digits, ignoring the T-/S- prefix and case).
--     The row stays when someone leaves the school, so a person who is
--     removed and added back gets their old number again.
--   * A role change INSIDE a school updates only the T-/S- prefix of that
--     school's number (the letters and digits never change): the prefix says
--     what the person is in that school, and lookups ignore it.
--   * New memberships get their number from a trigger on school_memberships
--     (sq_member_number_on_membership), whatever code path adds them.
--   * Backfill: everyone who belongs to schools gets a number in each. A
--     person in one school keeps their current unique_student_id there,
--     exactly as it is. A person in several keeps it in the school its
--     letters belong to (or else their earliest membership), with the prefix
--     of their role there, and gets new numbers in their other schools.
--   * handle_role_change_id and its trigger are dropped. The sign-up trigger
--     (handle_new_user) no longer makes an ID: its "school initials" came
--     from an arbitrary school (the first one the database returned) and the
--     digits from the clock's seconds, so everyone who signed up in the same
--     second got the same ID (or, where the column is unique, the second
--     sign-up failed). Where internal_email is unique, two people with the
--     same name signing up at once no longer fail either: it picks again.
--   * profiles.unique_student_id is kept (nothing writes or shows it any
--     more) so older code keeps working until the API is redeployed.
--   * RLS on, no policies, no grants for the browser roles (rls-lockdown.sql
--     convention): only the API's service role reads the numbers.

-- ─── 1. Table ───────────────────────────────────────────────────────────────
create table if not exists public.school_member_numbers (
  school_id     uuid not null references public.schools(id) on delete cascade,
  user_id       uuid not null references public.profiles(id) on delete cascade,
  member_number text not null check (length(member_number) between 1 and 64),
  created_at    timestamptz not null default now(),
  primary key (school_id, user_id)
);

-- Worldwide unique, ignoring the T-/S- prefix and letter case: a prefix
-- change can never make two people share a number, and lookups ignore both.
create unique index if not exists school_member_numbers_number_key
  on public.school_member_numbers ((lower(regexp_replace(member_number, '^[TtSs]-', ''))));
create index if not exists school_member_numbers_user_idx
  on public.school_member_numbers (user_id);

alter table public.school_member_numbers enable row level security;
revoke all on table public.school_member_numbers from anon, authenticated;

-- ─── 2. Helpers ─────────────────────────────────────────────────────────────
-- T- for a teacher, S- for staff, nothing for anyone else.
create or replace function public.sq_member_prefix(p_role text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_role when 'teacher' then 'T-' when 'staff' then 'S-' else '' end;
$$;

-- The school's code: its first two letters, upper case (SQ when it has fewer).
create or replace function public.sq_school_code(p_school_id uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case when length(c) >= 2 then c else 'SQ' end
  from (
    select upper(left(regexp_replace(coalesce((select name from public.schools where id = p_school_id), ''), '[^A-Za-z]', '', 'g'), 2)) as c
  ) x;
$$;

-- The person's number in the school: kept if they have one (only the T-/S-
-- prefix follows their role there), otherwise a new one. Safe when called
-- for the same person at the same moment (one number wins) and when two
-- people draw the same digits (the loser draws again).
create or replace function public.sq_assign_member_number(p_user_id uuid, p_school_id uuid, p_role text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current text;
  v_wanted text;
  v_code text;
  v_candidate text;
  v_role text;
  v_held text[];
begin
  if p_user_id is null or p_school_id is null then
    return null;
  end if;
  -- Someone with several roles here (several-roles.sql) keeps ONE number. A
  -- second role leaves it as it is (it is on their transcripts), and so does
  -- switching: its letter changes only once they no longer hold a role it
  -- stands for, to that of the first of these they do.
  -- (Asked only when the table is there: this file may run before that one.)
  if to_regclass('public.school_member_roles') is not null then
    select array_agg(r.role::text order by array_position(array['teacher', 'staff', 'admin', 'student', 'parent'], r.role::text)) into v_held
      from public.school_member_roles r
     where r.user_id = p_user_id and r.school_id = p_school_id;
  end if;
  v_role := coalesce(v_held[1], p_role);
  for attempt in 1..25 loop
    select member_number into v_current
      from public.school_member_numbers
     where school_id = p_school_id and user_id = p_user_id;
    if found then
      if exists (select 1 from unnest(v_held) as h(role)
                  where public.sq_member_prefix(h.role) = upper(coalesce(substring(v_current from '^[TtSs]-'), ''))) then
        return v_current;
      end if;
      v_wanted := public.sq_member_prefix(v_role) || regexp_replace(v_current, '^[TtSs]-', '');
      if v_wanted is distinct from v_current then
        update public.school_member_numbers
           set member_number = v_wanted
         where school_id = p_school_id and user_id = p_user_id;
      end if;
      return v_wanted;
    end if;
    v_code := coalesce(v_code, public.sq_school_code(p_school_id));
    v_candidate := public.sq_member_prefix(v_role) || v_code || '-'
      || lpad((floor(random() * 100000000))::bigint::text, 8, '0');
    begin
      insert into public.school_member_numbers (school_id, user_id, member_number)
      values (p_school_id, p_user_id, v_candidate);
      return v_candidate;
    exception when unique_violation then
      -- Either this person got their number a moment ago (the loop then
      -- returns it) or someone else has these digits (draw again).
      null;
    end;
  end loop;
  raise exception 'could not assign a member number in school %', p_school_id;
end;
$$;

-- ─── 3. Every new membership (and every role change in a school) ────────────
create or replace function public.sq_member_number_on_membership()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' and new.role is not distinct from old.role and new.school_id = old.school_id and new.user_id = old.user_id then
    return null;
  end if;
  perform public.sq_assign_member_number(new.user_id, new.school_id, new.role);
  return null;
end;
$$;

drop trigger if exists sq_member_number_on_membership on public.school_memberships;
create trigger sq_member_number_on_membership
  after insert or update of role, school_id, user_id on public.school_memberships
  for each row execute function public.sq_member_number_on_membership();

-- ─── 4. The old one-ID-per-account machinery ────────────────────────────────
drop trigger if exists on_role_change_update_id on public.profiles;
drop function if exists public.handle_role_change_id();

-- The sign-up trigger: the profile, without an ID (numbers come with
-- memberships). Where internal_email has a unique constraint, two people
-- with the same name signing up at once collided on it: it now picks again,
-- then falls back to a random suffix, instead of failing the sign-up.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_first_name text;
  v_last_name text;
  v_internal text;
begin
  v_first_name := coalesce(new.raw_user_meta_data->>'first_name',
                           split_part(coalesce(new.raw_user_meta_data->>'full_name', ''), ' ', 1), '');
  v_last_name := coalesce(new.raw_user_meta_data->>'last_name',
                          split_part(coalesce(new.raw_user_meta_data->>'full_name', ''), ' ', 2), '');
  for attempt in 1..6 loop
    v_internal := public.generate_internal_email(v_first_name, v_last_name);
    if attempt = 6 then
      v_internal := split_part(v_internal, '@', 1) || substr(md5(new.id::text || clock_timestamp()::text), 1, 6) || '@solomonquest.com';
    end if;
    begin
      insert into public.profiles (id, first_name, last_name, internal_email)
      values (new.id, v_first_name, v_last_name, v_internal)
      on conflict (id) do nothing;
      return new;
    exception when unique_violation then
      null; -- someone took this internal address a moment ago: pick again
    end;
  end loop;
  -- Never fail a sign-up over the internal address: make the profile without it.
  insert into public.profiles (id, first_name, last_name)
  values (new.id, v_first_name, v_last_name)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ─── 5. Backfill ────────────────────────────────────────────────────────────
-- 5a. The current ID, for people who have no number anywhere yet: kept in
--     the school its letters belong to, else their earliest membership.
do $$
declare
  r record;
  v_home uuid;
  v_role text;
  v_count int;
  v_number text;
  v_letters text;
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'profiles' and column_name = 'unique_student_id') then
    return;
  end if;
  for r in
    select p.id, btrim(p.unique_student_id) as legacy
      from public.profiles p
     where nullif(btrim(p.unique_student_id), '') is not null
       and exists (select 1 from public.school_memberships m where m.user_id = p.id)
       and not exists (select 1 from public.school_member_numbers n where n.user_id = p.id)
  loop
    select count(*) into v_count from public.school_memberships m where m.user_id = r.id;
    -- The letters of the current ID (without its T-/S- prefix): "AL" in T-AL-12345678.
    v_letters := upper(split_part(regexp_replace(r.legacy, '^[TtSs]-', ''), '-', 1));
    -- The school the letters belong to first, then the earliest membership.
    select m.school_id, m.role into v_home, v_role
      from public.school_memberships m
     where m.user_id = r.id
     order by (public.sq_school_code(m.school_id) <> v_letters), m.created_at nulls last, m.school_id
     limit 1;
    -- One school: exactly as it is. Several: the prefix of their role in that school.
    v_number := case when v_count = 1 then r.legacy
                     else public.sq_member_prefix(v_role) || regexp_replace(r.legacy, '^[TtSs]-', '') end;
    begin
      insert into public.school_member_numbers (school_id, user_id, member_number)
      values (v_home, r.id, left(v_number, 64))
      on conflict do nothing;
    exception when check_violation then
      null; -- unusable old value: they get a new number below
    end;
  end loop;
end $$;

-- 5b. Everyone else, and every other school of a multi-school person: a new number.
do $$
declare
  m record;
begin
  for m in
    select sm.user_id, sm.school_id, sm.role
      from public.school_memberships sm
     where not exists (select 1 from public.school_member_numbers n
                        where n.school_id = sm.school_id and n.user_id = sm.user_id)
     order by sm.created_at nulls last, sm.school_id, sm.user_id
  loop
    perform public.sq_assign_member_number(m.user_id, m.school_id, m.role);
  end loop;
end $$;

-- ─── 6. Grants ──────────────────────────────────────────────────────────────
revoke execute on function public.sq_member_prefix(text) from public, anon, authenticated;
revoke execute on function public.sq_school_code(uuid) from public, anon, authenticated;
revoke execute on function public.sq_assign_member_number(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.sq_member_number_on_membership() from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
grant execute on function public.sq_assign_member_number(uuid, uuid, text) to service_role;
grant execute on function public.handle_new_user() to service_role;
