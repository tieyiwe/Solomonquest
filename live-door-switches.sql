-- Run in the Supabase SQL editor (safe to run twice).
--
-- THE LIVE-UPDATE DOOR FOLLOWS THE SCHOOL'S SWITCHES AND SUSPENSIONS
-- ==================================================================
-- The browser reads a few tables directly for live updates (chat, internal
-- messages, forum comments: rls-lockdown.sql section 3). role-permission-rls.sql
-- taught those reads the school's own Role Permissions switches. Three other
-- things the API refuses were still open at that door, with the person's own
-- sign-in token:
--
--   * the platform console's switch for the school (Schools, Features: chat
--     or forum off for the whole school): every /chat and /forum route
--     refused, and the messages could still be read, and arrived live;
--   * a school that is switched off (is_active false) or deleted: its people
--     are refused everywhere, and still read their internal messages and
--     forum comments;
--   * a suspended account (by the platform, or by the school they work in):
--     refused everywhere, and still read its internal messages.
--
-- role_feature_on(feature) now answers false in those cases too. Super
-- admins, platform supervisors and accounts without a school are never
-- switched off, as before; a missing row or key means on.
--
-- rls-lockdown.sql and role-permission-rls.sql carry the same definition, so
-- re-running those older files keeps this fix.

create or replace function public.role_feature_on(p_feature text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := public.current_user_role();
  v_school uuid := public.current_user_school_id();
  v_own boolean;
  v_school_row jsonb;
begin
  if v_role is null then
    -- Suspended by the platform, or by the school they are working in: the
    -- API refuses every request, and this door is shut too. An account that
    -- has no role yet keeps reading what is its own.
    return not exists (
      select 1 from public.profiles p
       where p.id = auth.uid()
         and (p.role is not null or coalesce(nullif(to_jsonb(p)->>'is_suspended', '')::boolean, false))
    );
  end if;
  if v_role = 'super_admin' or v_school is null then return true; end if;
  -- The platform's own switch for the school (console, Features: read via
  -- jsonb so this works before feature-flags.sql), and a school that is
  -- suspended or deleted: off for everyone in it, as in the API.
  select to_jsonb(s) into v_school_row from public.schools s where s.id = v_school;
  if v_school_row is not null and (
       v_school_row->'enabled_features'->>p_feature = 'false'
       or v_school_row->>'is_active' = 'false'
       or nullif(v_school_row->>'deleted_at', '') is not null
     ) then
    return false;
  end if;
  if v_role not in ('teacher', 'student', 'staff', 'parent') then return true; end if;
  -- What was chosen for this person in this role comes first (several-roles.sql).
  if to_regclass('public.school_member_privileges') is not null then
    select mp.is_enabled into v_own from public.school_member_privileges mp
     where mp.user_id = auth.uid() and mp.school_id = v_school and mp.role = v_role and mp.feature = p_feature;
    if v_own is not null then return v_own; end if;
  end if;
  return not exists (
    select 1 from public.role_permissions rp
     where rp.school_id = v_school and rp.role = v_role
       and rp.feature = p_feature and rp.is_enabled = false
  );
end;
$$;

-- Policies call it as the signed-in user; it only ever answers about the caller.
revoke execute on function public.role_feature_on(text) from public, anon;
grant execute on function public.role_feature_on(text) to authenticated, service_role;

notify pgrst, 'reload schema';
