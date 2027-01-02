-- chat-delete-for-me.sql
-- Deleting a direct conversation hides it for oneself only (owner's decision,
-- 2026-12-26). Run by hand in the Supabase SQL editor. Safe to run twice.
--
-- One row per person and conversation they deleted: everything up to
-- cleared_at is gone for that person, and the conversation is off their list
-- while `hidden` is true and nothing newer was written in it. The other
-- person keeps everything and is told nothing: that is why this is a table of
-- its own, closed to browsers, and not a column of chat_channel_members (both
-- people of a conversation can read those rows, live).
--
-- Until this file has run, deleting a direct conversation is refused with a
-- message; everything else in chat works as before.

create table if not exists public.chat_direct_hides (
  channel_id uuid not null references public.chat_channels(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  cleared_at timestamptz not null,
  hidden boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (channel_id, user_id)
);
create index if not exists chat_direct_hides_user_idx on public.chat_direct_hides (user_id);

alter table public.chat_direct_hides enable row level security;
revoke all on table public.chat_direct_hides from anon, authenticated;
grant all on table public.chat_direct_hides to service_role;

-- Realtime and direct reads follow the same rule: what the reader deleted for
-- themselves is not served to them again (their own messages in it included).
create or replace function public.sq_chat_not_cleared(p_channel uuid, p_created timestamptz)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select not exists (
    select 1 from public.chat_direct_hides h
     where h.channel_id = p_channel and h.user_id = auth.uid() and p_created <= h.cleared_at
  );
$$;
revoke all on function public.sq_chat_not_cleared(uuid, timestamptz) from public, anon;
grant execute on function public.sq_chat_not_cleared(uuid, timestamptz) to authenticated, service_role;

create or replace function public.can_view_chat_message(p_message_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_channel uuid;
  v_created timestamptz;
begin
  if auth.uid() is null or p_message_id is null then return false; end if;
  select msg.channel_id, msg.created_at into v_channel, v_created from public.chat_messages msg where msg.id = p_message_id;
  return v_channel is not null and public.is_channel_member(v_channel) and public.sq_chat_not_cleared(v_channel, v_created);
end;
$$;
revoke execute on function public.can_view_chat_message(uuid) from public, anon;
grant execute on function public.can_view_chat_message(uuid) to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'chat_messages' and policyname = 'lockdown_chat_messages_select_member') then
    alter policy "lockdown_chat_messages_select_member" on public.chat_messages
      using (public.role_feature_on('chat') and (sender_id = auth.uid() or public.is_channel_member(channel_id))
             and public.sq_chat_not_cleared(channel_id, created_at));
  end if;
end $$;

notify pgrst, 'reload schema';
