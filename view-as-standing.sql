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
-- WHAT ELSE A VIEW MAY NOT DO
--   * Give the account another way in, or lock its owner out: a view could
--     register its own code app (two-step sign-in) or link its own Google
--     account in Supabase Auth, past our API. With a code app registered,
--     Supabase Auth refuses the owner's new passwords, "Forgot password" too.
--   * Read on after it ended: the database takes a token until it runs out (up
--     to an hour), so chats, messages and files stayed open to an ended view.
--   * Change what Supabase Auth knows of the person: opening a view counted as
--     their having signed in and confirmed their address, and the set-up or
--     "Forgot password" link in their mailbox stopped working. A student
--     approved this morning and viewed at noon couldn't choose a password, and
--     "Resend" sent them to a sign-in page they had no password for. The API
--     asks sq_view_before, opens the view, and sq_view_after puts it back.
--   * Look like the person in the logs: school_change_log.view_as says which
--     view a change was made in.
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

-- ─── No new way into the account from a view ────────────────────────────────
create or replace function public.sq_no_new_way_in_from_view()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_viewed boolean := false;
begin
  begin
    select exists (
      select 1 from public.view_as_sessions v join auth.sessions s on s.id = v.session_id
       where s.user_id = new.user_id and v.ended_at is null
    ) into v_viewed;
  exception when others then
    return new; -- can't tell: as before this file
  end;
  if v_viewed then
    raise exception 'view_as_open: no new way to sign in can be added to this account while someone is viewing it' using errcode = '42501';
  end if;
  return new;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array['mfa_factors', 'identities', 'webauthn_credentials'] loop
    if to_regclass('auth.' || t) is null
       or not exists (select 1 from pg_attribute where attrelid = to_regclass('auth.' || t) and attname = 'user_id' and not attisdropped)
       or exists (select 1 from pg_trigger where tgname = 'sq_no_new_way_in_from_view' and tgrelid = to_regclass('auth.' || t)) then
      continue;
    end if;
    begin
      execute format('create trigger sq_no_new_way_in_from_view before insert on auth.%I for each row execute function public.sq_no_new_way_in_from_view()', t);
    exception when insufficient_privilege then
      raise notice 'No right to create a trigger on auth.%: verify-migrations.sql says so. Switch multi-factor sign-in off in Supabase (Authentication, Multi-Factor) instead.', t;
    end;
  end loop;
end $$;

-- ─── An ended view reads nothing more, straight from the database either ────
-- Asked by the rules below about the caller's own token only.
create or replace function public.sq_sign_in_open()
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(auth.jwt() ->> 'session_id', '') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    return true;
  end if;
  return not exists (select 1 from public.view_as_sessions v where v.session_id = (auth.jwt() ->> 'session_id')::uuid and v.ended_at is not null);
exception when undefined_table or undefined_column then
  return true; -- the earlier files haven't been run: as before this file
end;
$$;
revoke all on function public.sq_sign_in_open() from public, anon;
grant execute on function public.sq_sign_in_open() to authenticated, service_role;

do $$
declare
  t text;
begin
  foreach t in array array[
    'public.chat_calls', 'public.chat_channel_members', 'public.chat_message_reactions', 'public.chat_messages', 'public.courses',
    'public.forum_comments', 'public.internal_messages', 'public.notifications', 'public.profiles', 'realtime.messages', 'storage.objects'
  ] loop
    if to_regclass(t) is null then
      continue;
    end if;
    begin
      execute format('drop policy if exists sq_ended_views_out on %s', t);
      execute format('create policy sq_ended_views_out on %s as restrictive for all to authenticated using ((select public.sq_sign_in_open())) with check ((select public.sq_sign_in_open()))', t);
    exception when insufficient_privilege then
      raise notice 'No right to create a rule on %: verify-migrations.sql says so.', t;
    end;
  end loop;
end $$;

-- ─── Opening a view leaves the person's own sign-in as it was ───────────────
create or replace function public.sq_view_before(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v jsonb;
  v_link jsonb;
begin
  select jsonb_build_object('at', clock_timestamp(), 'confirmed', u.email_confirmed_at, 'last', u.last_sign_in_at,
                            'token', to_jsonb(u) ->> 'recovery_token', 'sent', to_jsonb(u) ->> 'recovery_sent_at')
    into v from auth.users u where u.id = p_user;
  if to_regclass('auth.one_time_tokens') is not null then
    execute 'select to_jsonb(t) from auth.one_time_tokens t where t.user_id = $1 and t.token_type::text = ''recovery_token'' limit 1' into v_link using p_user;
  end if;
  return v || jsonb_build_object('link', v_link);
end;
$$;

create or replace function public.sq_view_after(p_session uuid, p_user uuid, p_before jsonb)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now text;
begin
  if p_before is null or p_before ->> 'at' is null then
    return false;
  end if;
  select to_jsonb(u) ->> 'recovery_token' into v_now from auth.users u where u.id = p_user for update;
  if not found then
    return false;
  end if;
  -- They signed in themselves meanwhile: what is there now is theirs.
  if exists (select 1 from auth.sessions s
              where s.user_id = p_user and s.id <> p_session and s.created_at >= (p_before ->> 'at')::timestamptz
                and not exists (select 1 from public.view_as_sessions v where v.session_id = s.id)) then
    return false;
  end if;
  update auth.users
     set last_sign_in_at = (p_before ->> 'last')::timestamptz,
         email_confirmed_at = case when p_before ->> 'confirmed' is null then null else email_confirmed_at end
   where id = p_user;
  -- The link in their mailbox, unless a newer one was asked for just now.
  if coalesce(p_before ->> 'token', '') <> '' and coalesce(v_now, '') = '' then
    begin
      update auth.users set recovery_token = p_before ->> 'token' where id = p_user;
      if p_before ->> 'sent' is not null then
        execute 'update auth.users set recovery_sent_at = $1 where id = $2' using (p_before ->> 'sent')::timestamptz, p_user;
      end if;
      if jsonb_typeof(p_before -> 'link') = 'object' then
        execute 'insert into auth.one_time_tokens select (jsonb_populate_record(null::auth.one_time_tokens, $1)).* on conflict do nothing' using p_before -> 'link';
      end if;
    exception when others then
      raise warning 'sq_view_after: the link in the person''s mailbox could not be put back (%)', sqlerrm;
    end;
  end if;
  return true;
end;
$$;
revoke all on function public.sq_view_before(uuid) from public, anon, authenticated;
revoke all on function public.sq_view_after(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.sq_view_before(uuid) to service_role;
grant execute on function public.sq_view_after(uuid, uuid, jsonb) to service_role;

-- ─── Which view a change was made in ────────────────────────────────────────
alter table if exists public.school_change_log add column if not exists view_as uuid;

revoke all on function public.sq_no_new_way_in_from_view() from public, anon, authenticated;
revoke all on function public.sq_views_end_member() from public, anon, authenticated;
revoke all on function public.sq_views_end_account() from public, anon, authenticated;
revoke all on function public.sq_views_end_deleted() from public, anon, authenticated;
revoke all on function public.sq_views_end_owner() from public, anon, authenticated;
revoke all on function public.sq_views_end_closed_out() from public, anon, authenticated;

notify pgrst, 'reload schema';
