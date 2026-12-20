-- notifications-delivery.sql
-- Run once in the Supabase SQL editor (safe to run again).
--
-- 1. Which school a notification is from.
--    One account can belong to several schools (school-memberships.sql), but
--    every notification lands in the same bell. notifications.school_id lets
--    the bell and the Notifications page say which school each one is from,
--    and opening one switches to that school first, so its link opens in the
--    right school. Purging a school removes its notifications with it.
--
-- 2. Exactly-once delivery.
--    A double click, a retry or two server instances could fire the same
--    event twice (a resource published twice, a grade saved twice), and each
--    recipient got the notification and the e-mail twice.
--    claim_notification_event(key, window) records an event key once; a
--    second claim of the same key (within the window, when one is given)
--    returns false and the sender stops. Only the API (service role) calls it.

alter table public.notifications add column if not exists school_id uuid;

do $$
begin
  if to_regclass('public.notifications') is not null
     and not exists (
       select 1 from pg_constraint
       where conrelid = to_regclass('public.notifications') and conname = 'notifications_school_id_fkey'
     ) then
    -- Rows naming a school that no longer exists can't keep a dangling id.
    update public.notifications n set school_id = null
      where n.school_id is not null and not exists (select 1 from public.schools s where s.id = n.school_id);
    alter table public.notifications
      add constraint notifications_school_id_fkey
      foreign key (school_id) references public.schools(id) on delete cascade;
  end if;
end $$;

create index if not exists notifications_school_id_idx on public.notifications (school_id);
create index if not exists notifications_user_unread_idx on public.notifications (user_id) where is_read = false;

create table if not exists public.notification_events (
  key text primary key,
  created_at timestamptz not null default now()
);
alter table public.notification_events enable row level security;
revoke all on public.notification_events from anon, authenticated;
grant select, insert, update, delete on public.notification_events to service_role;
create index if not exists notification_events_created_idx on public.notification_events (created_at);

-- True for the first claim of p_key. With p_window_seconds, a key claimed
-- longer ago than that may be claimed again (e.g. "assignment due soon" for a
-- new due date, or at most one chat e-mail per conversation per hour).
create or replace function public.claim_notification_event(p_key text, p_window_seconds integer default null)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claimed boolean;
begin
  if p_key is null or length(p_key) = 0 or length(p_key) > 500 then
    return false;
  end if;
  insert into public.notification_events as e (key, created_at)
  values (p_key, now())
  on conflict (key) do update set created_at = now()
    where p_window_seconds is not null
      and e.created_at < now() - make_interval(secs => greatest(p_window_seconds, 1))
  returning true into v_claimed;
  return coalesce(v_claimed, false);
end;
$$;

revoke execute on function public.claim_notification_event(text, integer) from public, anon, authenticated;
grant execute on function public.claim_notification_event(text, integer) to service_role;

-- Old claims are only needed while a repeat could still arrive.
create or replace function public.prune_notification_events(p_older_than_days integer default 120)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_n integer;
begin
  delete from public.notification_events
    where created_at < now() - make_interval(days => greatest(p_older_than_days, 1));
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke execute on function public.prune_notification_events(integer) from public, anon, authenticated;
grant execute on function public.prune_notification_events(integer) to service_role;
