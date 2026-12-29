-- =============================================================
-- SolomonQuest: the picture families scan to pay, and what a tester may
-- throw away, at the storage door (deepsweep, 2026-12-29)
--
-- Where the school's money goes is the OWNER's to change, or an admin the
-- owner allows ("payouts", owner-powers.sql). The API checks it. But the
-- Zelle QR code is a file in the school's own storage folder, and storage let
-- EVERY admin of the school replace any file there: a second admin could put
-- a QR code of their own in place of the school's, under the same address.
-- Families would have paid them, and nobody would have been told.
--
-- And a tester viewing as an admin (Test Mode) deletes nothing (the owner's
-- decision), which the API keeps to and storage did not know about.
--
-- Two rules on top of those of storage-buckets.sql (they only ever take
-- away, and running storage-buckets.sql again doesn't undo them):
--   * a school's zelle-qr-* files are added, replaced and deleted only by the
--     school's owner, an admin holding "payouts", or a super admin;
--   * a tester's view replaces and deletes no file (the photo of the account
--     apart); adding one stays allowed.
--
-- Run in the Supabase SQL editor after view-as-standing.sql. Safe to run
-- more than once.
-- =============================================================

create or replace function public.sq_storage_change_allowed(p_name text, p_adding boolean)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_school text;
  v_role text;
  v_owner uuid;
  v_tester boolean := false;
begin
  if auth.uid() is null or p_name is null then return false; end if;

  -- A tester's view: a real sign-in of the admin, opened by someone who isn't one.
  if not p_adding and p_name !~ '^avatars/' then
    if coalesce(auth.jwt() ->> 'session_id', '') ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
       and to_regclass('public.view_as_sessions') is not null then
      select exists (select 1 from public.view_as_sessions v
                      where v.session_id = (auth.jwt() ->> 'session_id')::uuid and not coalesce(v.by_super_admin, false))
        into v_tester;
    end if;
    if v_tester then return false; end if;
  end if;

  if p_name !~* '^school-logos/[^/]+/zelle-qr' then return true; end if;
  v_school := split_part(p_name, '/', 2);
  if not public.sq_storage_can_manage_school(v_school) then return false; end if;
  select p.role into v_role from public.profiles p where p.id = auth.uid();
  if v_role = 'super_admin' then return true; end if;
  -- A school with no owner: nobody in it holds this (lib/ownerPowers.ts).
  select s.owner_id into v_owner from public.schools s where s.id::text = v_school;
  if v_owner is null then return false; end if;
  if v_owner = auth.uid() then return true; end if;
  return to_regclass('public.school_owner_power_grants') is not null
     and exists (select 1 from public.school_owner_power_grants g
                  where g.school_id::text = v_school and g.user_id = auth.uid() and g.power = 'payouts');
end;
$$;

revoke all on function public.sq_storage_change_allowed(text, boolean) from public, anon;
grant execute on function public.sq_storage_change_allowed(text, boolean) to authenticated, service_role;

drop policy if exists sq_storage_change_allowed_insert on storage.objects;
drop policy if exists sq_storage_change_allowed_update on storage.objects;
drop policy if exists sq_storage_change_allowed_delete on storage.objects;

create policy sq_storage_change_allowed_insert on storage.objects as restrictive
  for insert to authenticated
  with check (public.sq_storage_change_allowed(name, true));

-- The name it has, and the one it would get (a file can be moved onto another's name).
create policy sq_storage_change_allowed_update on storage.objects as restrictive
  for update to authenticated
  using (public.sq_storage_change_allowed(name, false))
  with check (public.sq_storage_change_allowed(name, false));

create policy sq_storage_change_allowed_delete on storage.objects as restrictive
  for delete to authenticated
  using (public.sq_storage_change_allowed(name, false));
