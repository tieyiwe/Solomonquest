-- Run in the Supabase SQL editor (safe to run twice).
--
-- ROLE PERMISSIONS AT THE DATABASE DOOR
-- =====================================
-- Settings → Role Permissions lets a school switch chat, internal messages
-- and the forum off for its teachers, students or staff. The API refuses
-- those routes (lib/roleFeatures.ts), but the browser also reads a few tables
-- directly for live updates (rls-lockdown.sql section 3), and those reads
-- did not know about the switches: with chat off for students, a student
-- could still read (and receive live) every message of their channels with
-- their own sign-in token, straight from the database. The same for internal
-- messages and forum comments.
--
-- role_feature_on(feature): false when the school the caller is working in
-- (profiles.school_id) has switched that feature off for the caller's role
-- (profiles.role), the same rule the API applies. Admins, parents, platform
-- staff and accounts without a school are never switched off; a missing row
-- means on. The six live-update policies now ask it first.
--
-- rls-lockdown.sql creates the same function and the same policies, so
-- re-running that older file keeps this fix.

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

do $$
begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'internal_messages' and policyname = 'lockdown_internal_messages_select_party') then
    alter policy "lockdown_internal_messages_select_party" on public.internal_messages
      using (public.role_feature_on('messages') and (from_user_id = auth.uid() or to_user_id = auth.uid()));
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'chat_messages' and policyname = 'lockdown_chat_messages_select_member')
     and to_regclass('public.chat_direct_hides') is null then -- chat-delete-for-me.sql has the newer rule
    alter policy "lockdown_chat_messages_select_member" on public.chat_messages
      using (public.role_feature_on('chat') and (sender_id = auth.uid() or public.is_channel_member(channel_id)));
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'chat_channel_members' and policyname = 'lockdown_chat_channel_members_select_member') then
    alter policy "lockdown_chat_channel_members_select_member" on public.chat_channel_members
      using (public.role_feature_on('chat') and (user_id = auth.uid() or public.is_channel_member(channel_id)));
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'chat_calls' and policyname = 'lockdown_chat_calls_select_member') then
    alter policy "lockdown_chat_calls_select_member" on public.chat_calls
      using (public.role_feature_on('chat') and public.is_channel_member(channel_id));
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'chat_message_reactions' and policyname = 'lockdown_chat_message_reactions_select_member') then
    alter policy "lockdown_chat_message_reactions_select_member" on public.chat_message_reactions
      using (public.role_feature_on('chat') and (user_id = auth.uid() or public.can_view_chat_message(message_id)));
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'forum_comments' and policyname = 'lockdown_forum_comments_select_visible') then
    alter policy "lockdown_forum_comments_select_visible" on public.forum_comments
      using (public.role_feature_on('forum') and public.can_view_forum_topic(topic_id));
  end if;
end $$;

notify pgrst, 'reload schema';
