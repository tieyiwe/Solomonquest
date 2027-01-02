-- Run in the Supabase SQL editor, AFTER school-memberships.sql and
-- rls-lockdown.sql (and before member-numbers.sql, which stays last).
--
-- OWNER-ONLY POWERS, GRANTED ADMIN BY ADMIN
-- =========================================
-- Three things belong to a school's owner (and the super admin), not to
-- every admin of the school:
--   payouts      where the school's money goes (Zelle recipient, Stripe
--                account, payment instructions)
--   web_address  the school's web address and its own domain
--   deletion     asking for the school to be deleted
-- The owner can allow each of them, one by one, to another admin of the
-- school. Nobody holds one by default.
--
--   * school_owner_power_grants: one row per (school, admin, power), with who
--     granted it and when. RLS on, no policies, no grants to the browser
--     roles: only the API's service role reads and writes it.
--   * A grant is only ever for a current admin of that school (checked when
--     the row is written, with the membership row locked so a demotion at the
--     same moment can't slip past).
--   * A grant ENDS, and does not come back, when the person stops being an
--     admin of that school (demoted, removed, left: their membership row
--     changes or goes), when their account is suspended, and for everyone in
--     the school when its owner changes, whichever code path changes it.
--
-- Idempotent: safe to re-run.

create table if not exists public.school_owner_power_grants (
  school_id  uuid not null references public.schools(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  power      text not null check (power in ('payouts', 'web_address', 'deletion')),
  granted_by uuid references public.profiles(id) on delete set null,
  granted_at timestamptz not null default now(),
  primary key (school_id, user_id, power)
);

create index if not exists school_owner_power_grants_user_idx
  on public.school_owner_power_grants (user_id);

alter table public.school_owner_power_grants enable row level security;
revoke all on table public.school_owner_power_grants from public, anon, authenticated;
grant all on table public.school_owner_power_grants to service_role;

-- Only a current admin of the school can hold a grant, and never its owner
-- (who needs none).
create or replace function public.sq_owner_power_grant_check()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- The membership row is locked first: a role being taken away at the same
  -- moment waits, or is seen here. Admin among the roles they HOLD here
  -- (several-roles.sql), whichever one they are using.
  perform 1 from public.school_memberships m
   where m.user_id = new.user_id and m.school_id = new.school_id
     for update;
  if not exists (select 1 from public.school_member_roles r
                  where r.user_id = new.user_id and r.school_id = new.school_id and r.role = 'admin') then
    raise exception 'owner power grant: the person is not an admin of this school' using errcode = '23514';
  end if;
  if exists (select 1 from public.profiles p where p.id = new.user_id and coalesce(p.is_suspended, false)) then
    raise exception 'owner power grant: the account is suspended' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists sq_owner_power_grant_check on public.school_owner_power_grants;
create trigger sq_owner_power_grant_check
  before insert or update on public.school_owner_power_grants
  for each row execute function public.sq_owner_power_grant_check();

-- No longer an admin of the school (demoted, removed, left): the grants end.
create or replace function public.sq_owner_power_grants_end_member()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- Using another of their roles is not a demotion (several-roles.sql).
  if tg_op = 'DELETE' or (new.role is distinct from 'admin' and not exists (
       select 1 from public.school_member_roles r
        where r.user_id = old.user_id and r.school_id = old.school_id and r.role = 'admin')) then
    delete from public.school_owner_power_grants g
    where g.user_id = old.user_id and g.school_id = old.school_id;
  end if;
  return null;
end;
$$;

drop trigger if exists sq_owner_power_grants_end_member on public.school_memberships;
create trigger sq_owner_power_grants_end_member
  after update of role or delete on public.school_memberships
  for each row execute function public.sq_owner_power_grants_end_member();

-- A suspended account, or one that became platform staff: its grants end everywhere.
create or replace function public.sq_owner_power_grants_end_account()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(new.is_suspended, false) or coalesce(new.role, '') in ('super_admin', 'platform_supervisor') then
    delete from public.school_owner_power_grants g where g.user_id = new.id;
  end if;
  return null;
end;
$$;

drop trigger if exists sq_owner_power_grants_end_account on public.profiles;
create trigger sq_owner_power_grants_end_account
  after update of is_suspended, role on public.profiles
  for each row execute function public.sq_owner_power_grants_end_account();

-- A new owner (transfer, hand-over accepted, platform change, owner removed):
-- what the previous owner allowed ends for everyone in the school.
create or replace function public.sq_owner_power_grants_end_owner()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.owner_id is distinct from old.owner_id then
    delete from public.school_owner_power_grants g where g.school_id = new.id;
  end if;
  return null;
end;
$$;

drop trigger if exists sq_owner_power_grants_end_owner on public.schools;
create trigger sq_owner_power_grants_end_owner
  after update of owner_id on public.schools
  for each row execute function public.sq_owner_power_grants_end_owner();

revoke execute on function public.sq_owner_power_grant_check() from public, anon, authenticated;
revoke execute on function public.sq_owner_power_grants_end_member() from public, anon, authenticated;
revoke execute on function public.sq_owner_power_grants_end_account() from public, anon, authenticated;
revoke execute on function public.sq_owner_power_grants_end_owner() from public, anon, authenticated;

-- Rows left from before a re-run that no longer belong to a current admin.
delete from public.school_owner_power_grants g
where not exists (
  select 1 from public.school_member_roles m
  where m.user_id = g.user_id and m.school_id = g.school_id and m.role = 'admin'
);

notify pgrst, 'reload schema';
