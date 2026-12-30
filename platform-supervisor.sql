-- platform-supervisor.sql
-- PLATFORM SUPERVISORS ("platform admins"): a role one level below the super
-- admin. A supervisor is not part of any school (profiles.school_id stays
-- null, no school_memberships) and can only do the platform-console actions
-- a super admin has granted them. Only a super admin can invite, change,
-- suspend or remove a supervisor (enforced in the API, routes/
-- platform-team.ts; the permission catalogue is lib/platformPermissions.ts).
--
-- Run in the Supabase SQL editor AFTER rls-lockdown.sql, school-memberships
-- .sql, purge-tools.sql and school-archive-expiry.sql. Idempotent: safe to
-- re-run. Until it has run, the API keeps working and the console's
-- "Platform team" section says to run this file.
--
-- What it does
--   1. profiles.role may be 'platform_supervisor'.
--   2. platform_supervisor_permissions: one row per supervisor with the
--      permission ids granted to them (default: schools.toggle_active).
--      Server-only (RLS on, no policies, revoked from anon/authenticated).
--      Deliberately NOT a profiles<->schools junction and with only one
--      foreign key to profiles, so no PostgREST embed becomes ambiguous.
--   3. Membership triggers and the purge tools treat supervisors like super
--      admins: never given a school membership as a school owner, never
--      moved into a school when a membership is removed, and kept by
--      purge_test_users().

-- ─── 1. Role ────────────────────────────────────────────────────────────────
do $$
declare
  ck_name text;
begin
  for ck_name in
    select conname from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%role%'
      and pg_get_constraintdef(oid) like '%super_admin%'
  loop
    execute format('alter table public.profiles drop constraint %I', ck_name);
  end loop;
end $$;

alter table public.profiles
  add constraint profiles_role_check
  check (role in ('super_admin', 'platform_supervisor', 'admin', 'teacher', 'staff', 'student', 'parent'));

-- ─── 2. Permissions ─────────────────────────────────────────────────────────
create table if not exists public.platform_supervisor_permissions (
  user_id     uuid primary key references public.profiles(id) on delete cascade,
  permissions text[] not null default array['schools.toggle_active']::text[],
  granted_by  uuid,           -- the super admin who last changed them (no FK on purpose)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table public.platform_supervisor_permissions enable row level security;
revoke all on table public.platform_supervisor_permissions from anon, authenticated;
grant select, insert, update, delete on table public.platform_supervisor_permissions to service_role;

-- ─── 3. Membership triggers (school-memberships.sql) ────────────────────────
create or replace function public.sq_membership_from_owner()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.owner_id is not null then
    insert into public.school_memberships (user_id, school_id, role)
    select p.id, new.id, 'admin'
    from public.profiles p
    where p.id = new.owner_id and coalesce(p.role, '') not in ('super_admin', 'platform_supervisor')
    on conflict (user_id, school_id) do nothing;
  end if;
  return null;
end;
$$;

create or replace function public.sq_membership_removed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_next record;
begin
  select m.school_id, m.role into v_next
  from public.school_memberships m
  join public.schools s on s.id = m.school_id
  where m.user_id = old.user_id
  -- An open school first, then a suspended one, then a deleted (archived) one.
  order by (s.deleted_at is null) desc, (coalesce(s.is_active, true)) desc, s.name, s.id
  limit 1;
  if found then
    update public.profiles
      set school_id = v_next.school_id, role = v_next.role
      where id = old.user_id
        and (school_id is null or school_id = old.school_id)
        and coalesce(role, '') not in ('super_admin', 'platform_supervisor');
  end if;
  -- Test Mode is granted by one school: it never outlives a membership.
  begin
    update public.profiles
       set test_mode_enabled = false, test_mode_admin_access = false
     where id = old.user_id
       and (test_mode_enabled or test_mode_admin_access);
  exception when undefined_column then
    null; -- test-mode-admin-access.sql not run: nothing to take off
  end;
  return null;
end;
$$;

revoke execute on function public.sq_membership_from_owner() from public, anon, authenticated;
revoke execute on function public.sq_membership_removed() from public, anon, authenticated;

-- ─── 4. Purge tools (purge-tools.sql): keep supervisors too ─────────────────
create or replace function public.purge_test_users(p_keep_emails text[], p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_keep uuid[];
  v_doomed uuid[];
  v_heir uuid;
  v_counts jsonb;
  v_result jsonb;
  v_missing text[];
begin
  -- Super admins and platform supervisors are always kept.
  select coalesce(array_agg(u.id), '{}') into v_keep
  from auth.users u
  left join public.profiles p on p.id = u.id
  where lower(u.email) = any (select lower(e) from unnest(p_keep_emails) e)
     or p.role in ('super_admin', 'platform_supervisor');

  select coalesce(array_agg(e), '{}') into v_missing
  from unnest(p_keep_emails) e
  where not exists (select 1 from auth.users u where lower(u.email) = lower(e));
  if array_length(v_missing, 1) > 0 then
    raise exception 'purge: no account found for %. Check the spelling; nothing was deleted.', v_missing;
  end if;
  if coalesce(array_length(v_keep, 1), 0) = 0 then
    raise exception 'purge: nobody to keep; nothing was deleted.';
  end if;

  select coalesce(array_agg(u.id), '{}') into v_doomed
  from auth.users u where u.id <> all (v_keep);

  -- Schools owned by removed accounts are handed to a kept super admin, so
  -- schools are only ever deleted deliberately (from the app).
  select p.id into v_heir from public.profiles p
  where p.id = any (v_keep) and p.role = 'super_admin'
  order by p.created_at nulls last limit 1;
  v_heir := coalesce(v_heir, v_keep[1]);
  update public.schools set owner_id = v_heir where owner_id = any (v_doomed);

  -- Notices other people hold about them (privacy-year.sql), before what ties them goes.
  if to_regprocedure('public.sq_forget_notices(uuid[])') is not null then
    execute 'select public.sq_forget_notices($1)' using v_doomed;
  end if;
  v_counts := public.sq_purge_rows('public.profiles'::regclass, format('id = any (%L::uuid[])', v_doomed), 0, 'user');
  v_counts := v_counts || public.sq_purge_rows('auth.users'::regclass, format('id = any (%L::uuid[])', v_doomed), 0, 'user');

  v_result := jsonb_build_object(
    'dry_run', p_dry_run,
    'keep', (select jsonb_agg(jsonb_build_object('email', u.email, 'role', p.role))
             from auth.users u left join public.profiles p on p.id = u.id where u.id = any (v_keep)),
    'accounts_removed', coalesce(array_length(v_doomed, 1), 0),
    'rows', v_counts
  );

  if p_dry_run then
    -- Undo everything by failing on purpose; the message carries the preview.
    raise exception 'PREVIEW ONLY, nothing was deleted: %', v_result::text;
  end if;
  return v_result;
end;
$$;

revoke all on function public.purge_test_users(text[], boolean) from public, anon, authenticated;
