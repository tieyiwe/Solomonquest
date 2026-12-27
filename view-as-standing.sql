-- view-as-standing.sql
-- A "View as" ends when the reason it was allowed ends.
--
-- Run in the Supabase SQL editor AFTER view-as-credentials.sql, owner-powers.sql,
-- payment-disputes.sql and test-mode-admin-access.sql, before deploying.
-- Idempotent: safe to run twice. Until it has run, everything works as before
-- (and the hole it closes stays open).
--
-- "View as" and Test Mode put a real sign-in of the person viewed in the
-- viewer's browser. Who may view whom was checked when the view was opened,
-- and never again: for up to 12 hours afterwards
--   * an admin who was demoted, removed or suspended kept the sign-ins of the
--     teachers and students they had opened, and a tester whose Test Mode was
--     switched off kept theirs;
--   * a school admin's view of a teacher went on when that teacher joined
--     another school (where this school's admin has no say), was made an
--     admin, became the school's owner or was given one of the owner's powers:
--     each of them a person only a platform administrator may view.
-- Supabase Auth and the database take such a sign-in directly, past our API,
-- so only the database can end it on every path that changes these things.
--
-- WHAT ENDS WHICH VIEWS
--   The viewer changes:
--     their role in a school changes, or they leave one      every view they opened
--     their account is suspended (by the platform or a school), or deleted
--     Test Mode, or its admin access, is switched off
--     they stop being a super admin
--   The person viewed changes (a super admin's views go on, except the last):
--     they join a school, leave one, or get another role      views opened by school admins and testers
--     they become a school's owner, or get an owner's power
--     they become platform staff                              every view of them
--
-- NEVER IN THE WAY
--   Ending a view can't stop the change that causes it: whatever goes wrong
--   here is swallowed, and the change goes through. The view is first marked as
--   ended (the API refuses it from then on: lib/viewAs.ts), then its sign-in is
--   deleted in Supabase Auth.

create or replace function public.sq_end_views(p_by uuid default null, p_of uuid default null, p_of_all boolean default false)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ids uuid[];
begin
  if p_by is null and p_of is null then
    return 0;
  end if;
  begin
    select coalesce(array_agg(v.session_id), '{}') into v_ids
      from public.view_as_sessions v
      left join auth.sessions s on s.id = v.session_id
     where v.ended_at is null
       and ((p_by is not null and v.viewed_by = p_by)
         or (p_of is not null and coalesce(v.user_id, s.user_id) = p_of and (p_of_all or not coalesce(v.by_super_admin, false))));
    if cardinality(v_ids) = 0 then
      return 0;
    end if;
    update public.view_as_sessions
       set ended_at = clock_timestamp(), ended_xact = pg_current_xact_id()::text
     where session_id = any (v_ids) and ended_at is null;
  exception when others then
    return 0; -- view-as-credentials.sql not run, or the table can't be read: as before this file
  end;
  begin
    delete from auth.sessions where id = any (v_ids);
  exception when others then
    null; -- marked as ended all the same: the API refuses it
  end;
  return cardinality(v_ids);
end;
$$;
revoke all on function public.sq_end_views(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.sq_end_views(uuid, uuid, boolean) to service_role;

-- ─── A membership comes, goes, or gets another role ─────────────────────────
create or replace function public.sq_views_end_member()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    perform public.sq_end_views(p_of => new.user_id);
  elsif tg_op = 'DELETE' then
    perform public.sq_end_views(p_by => old.user_id);
    perform public.sq_end_views(p_of => old.user_id);
  elsif new.role is distinct from old.role then
    perform public.sq_end_views(p_by => new.user_id);
    perform public.sq_end_views(p_of => new.user_id);
  end if;
  return null;
end;
$$;

drop trigger if exists sq_views_end_member on public.school_memberships;
create trigger sq_views_end_member
  after insert or delete or update of role on public.school_memberships
  for each row execute function public.sq_views_end_member();

-- ─── The account is suspended, loses Test Mode, or changes platform role ────
create or replace function public.sq_views_end_account()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  o jsonb := to_jsonb(old);
  n jsonb := to_jsonb(new);
begin
  if (coalesce((n ->> 'is_suspended')::boolean, false) and not coalesce((o ->> 'is_suspended')::boolean, false))
     or (coalesce((o ->> 'test_mode_enabled')::boolean, false) and not coalesce((n ->> 'test_mode_enabled')::boolean, false))
     or (coalesce((o ->> 'test_mode_admin_access')::boolean, false) and not coalesce((n ->> 'test_mode_admin_access')::boolean, false))
     or (old.role = 'super_admin' and new.role is distinct from old.role) then
    perform public.sq_end_views(p_by => new.id);
  end if;
  -- Platform staff are never viewed, by anyone.
  if new.role in ('super_admin', 'platform_supervisor') and new.role is distinct from old.role then
    perform public.sq_end_views(p_of => new.id, p_of_all => true);
  end if;
  return null;
end;
$$;

drop trigger if exists sq_views_end_account on public.profiles;
create trigger sq_views_end_account
  after update of role, is_suspended, test_mode_enabled, test_mode_admin_access on public.profiles
  for each row execute function public.sq_views_end_account();

-- The account goes: before the row does, while the views still name it.
create or replace function public.sq_views_end_deleted()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.sq_end_views(p_by => old.id);
  return old;
end;
$$;

drop trigger if exists sq_views_end_deleted on public.profiles;
create trigger sq_views_end_deleted
  before delete on public.profiles
  for each row execute function public.sq_views_end_deleted();

-- ─── The person viewed becomes the owner, or is given an owner's power ──────
create or replace function public.sq_views_end_owner()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_table_name = 'schools' then
    if new.owner_id is not null and new.owner_id is distinct from old.owner_id then
      perform public.sq_end_views(p_of => new.owner_id);
    end if;
  else
    perform public.sq_end_views(p_of => new.user_id);
  end if;
  return null;
end;
$$;

drop trigger if exists sq_views_end_owner on public.schools;
create trigger sq_views_end_owner
  after update of owner_id on public.schools
  for each row execute function public.sq_views_end_owner();

do $$
begin
  if to_regclass('public.school_owner_power_grants') is not null then
    drop trigger if exists sq_views_end_owner on public.school_owner_power_grants;
    create trigger sq_views_end_owner
      after insert on public.school_owner_power_grants
      for each row execute function public.sq_views_end_owner();
  end if;
end $$;

-- ─── A school closes the viewer out (a disputed payment) ────────────────────
create or replace function public.sq_views_end_closed_out()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.sq_end_views(p_by => new.user_id);
  return null;
end;
$$;

do $$
begin
  if to_regclass('public.school_member_suspensions') is not null then
    drop trigger if exists sq_views_end_closed_out on public.school_member_suspensions;
    create trigger sq_views_end_closed_out
      after insert on public.school_member_suspensions
      for each row execute function public.sq_views_end_closed_out();
  end if;
end $$;

revoke all on function public.sq_views_end_member() from public, anon, authenticated;
revoke all on function public.sq_views_end_account() from public, anon, authenticated;
revoke all on function public.sq_views_end_deleted() from public, anon, authenticated;
revoke all on function public.sq_views_end_owner() from public, anon, authenticated;
revoke all on function public.sq_views_end_closed_out() from public, anon, authenticated;

notify pgrst, 'reload schema';
