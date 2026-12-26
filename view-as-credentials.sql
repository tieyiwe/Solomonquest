-- view-as-credentials.sql
-- No new password or sign-in e-mail during "View as".
--
-- Run in the Supabase SQL editor AFTER help-sessions-safety.sql, before deploying.
-- Idempotent: safe to run twice. Until it has run, everything works as before
-- (and the hole it closes stays open).
--
-- "View as" and Test Mode put a real sign-in of the person viewed in the
-- viewer's browser. Supabase Auth takes a new password or e-mail address from
-- that sign-in directly, without asking our API, so the viewer could take the
-- account over. Only the database sees every such change.
--
-- HOW A CHANGE IS TOLD APART
--   A trigger can't see which sign-in Supabase Auth is acting for. But when a
--   password changes, Supabase Auth ends every OTHER sign-in of the person in
--   the same transaction (all of them when the server or an administrator does
--   it). So the check runs at the very end of the transaction:
--     * the view's sign-in is still there: the change came from the view
--       (or from something that doesn't end sign-ins). Refused.
--     * the view's sign-in went with the change: the person themself, their
--       "Forgot password" link, or the server did it. Allowed, at once, and
--       the view is over.
--   A view that ended less than a minute ago in ANOTHER transaction also
--   refuses: otherwise the viewer could send the change and leave the view
--   while the change is still being worked out.
--   A new e-mail address ends no sign-ins, so it is refused while a view of
--   that person is open, whoever asks. The profile page ends the views of
--   one's own account first (POST /api/me/end-views). Confirming an address
--   that was asked for before the view is allowed.
--
-- WHEN A VIEW IS OPEN
--   For as long as its sign-in exists in Supabase Auth: until the viewer goes
--   back to their own account, signs out or the app locks, or until the
--   scheduled work ends it 12 hours after it began (an abandoned tab). Nothing
--   here goes by a clock alone: a view that is merely old, but whose sign-in
--   still works, still can't change a password.
--
-- NEVER AN OUTAGE
--   The trigger looks only when a password, e-mail or phone really changes, so
--   signing in, signing up and renewing never reach it (only if you switch on
--   encryption of stored passwords in Supabase Auth: it then rewrites an old one
--   at sign-in, which waits until nobody is viewing that person). If the table is missing
--   or can't be read, the change goes through as before.

alter table public.view_as_sessions add column if not exists user_id uuid;        -- whose account (no link: it outlives the account)
alter table public.view_as_sessions add column if not exists ended_at timestamptz;
alter table public.view_as_sessions add column if not exists ended_xact text;     -- the transaction that ended it
create index if not exists view_as_sessions_user_idx on public.view_as_sessions (user_id);

-- ─── When a view's sign-in ends, note when and by which transaction ─────────
create or replace function public.sq_view_sign_in_ended()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    update public.view_as_sessions
       set ended_at = clock_timestamp(), ended_xact = pg_current_xact_id()::text, user_id = coalesce(user_id, old.user_id)
     where session_id = old.id and ended_at is null;
  exception when others then
    null; -- signing out always works
  end;
  return null;
end;
$$;

-- ─── The check itself ───────────────────────────────────────────────────────
create or replace function public.sq_no_new_credentials_in_view()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_viewed boolean := false;
  o jsonb := to_jsonb(old);
  n jsonb := to_jsonb(new);
begin
  -- Only an address that was already waiting for its confirmation is being confirmed.
  if new.encrypted_password is not distinct from old.encrypted_password
     and coalesce(n ->> 'email_change', '') = ''
     and coalesce(n ->> 'phone', '') = coalesce(o ->> 'phone', '')
     and coalesce(n ->> 'phone_change', '') = coalesce(o ->> 'phone_change', '')
     and (new.email is not distinct from old.email
          or (coalesce(o ->> 'email_change', '') <> '' and lower(new.email) = lower(o ->> 'email_change'))) then
    return null;
  end if;
  begin
    select exists (
      select 1
        from public.view_as_sessions v
        join auth.sessions s on s.id = v.session_id
       where s.user_id = new.id
    ) or exists (
      select 1
        from public.view_as_sessions v
       where v.user_id = new.id
         and v.ended_at > clock_timestamp() - interval '1 minute'
         and v.ended_xact is distinct from pg_current_xact_id()::text
    ) into v_viewed;
  exception when others then
    return null; -- can't tell: as before this file, never an outage
  end;
  if v_viewed then
    raise exception 'view_as_open: the password and e-mail of this account can''t be changed while someone is viewing it'
      using errcode = '42501', hint = 'End the view first, or wait a minute after it ended.';
  end if;
  return null;
end;
$$;

revoke all on function public.sq_view_sign_in_ended() from public, anon, authenticated;
revoke all on function public.sq_no_new_credentials_in_view() from public, anon, authenticated;

-- Created once and then left alone: the functions above are what changes.
do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'sq_no_new_credentials_in_view' and tgrelid = 'auth.users'::regclass) then
    create constraint trigger sq_no_new_credentials_in_view
      after update on auth.users
      deferrable initially deferred
      for each row
      when (old.encrypted_password is distinct from new.encrypted_password
            or old.email is distinct from new.email
            or (to_jsonb(old) ->> 'email_change') is distinct from (to_jsonb(new) ->> 'email_change')
            or (to_jsonb(old) ->> 'phone') is distinct from (to_jsonb(new) ->> 'phone')
            or (to_jsonb(old) ->> 'phone_change') is distinct from (to_jsonb(new) ->> 'phone_change'))
      execute function public.sq_no_new_credentials_in_view();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'sq_view_sign_in_ended' and tgrelid = 'auth.sessions'::regclass) then
    begin
      create trigger sq_view_sign_in_ended
        after delete on auth.sessions
        for each row execute function public.sq_view_sign_in_ended();
    exception when insufficient_privilege then
      -- The main check above works without it (only the minute after a view ended isn't covered).
      raise notice 'No right to create a trigger on auth.sessions: verify-migrations.sql shows this file as not complete.';
    end;
  end if;
end $$;

-- ─── Ending views ───────────────────────────────────────────────────────────
-- Everything older than p_older_than (the scheduled work), or every view of
-- one account (its owner asked). Deleting the sign-in ends it in Supabase Auth
-- at once. Service role only.
create or replace function public.end_view_sign_ins(p_user uuid default null, p_older_than interval default null)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ids uuid[];
begin
  if p_user is null and p_older_than is null then
    raise exception 'end_view_sign_ins: say whose, or how old';
  end if;
  select coalesce(array_agg(v.session_id), '{}') into v_ids
    from public.view_as_sessions v
    join auth.sessions s on s.id = v.session_id
   where (p_user is null or s.user_id = p_user)
     and (p_older_than is null or v.created_at < now() - p_older_than);
  if cardinality(v_ids) = 0 then
    return 0;
  end if;
  delete from auth.sessions where id = any (v_ids);
  -- The account's owner ended them to change their address now: no minute's wait.
  update public.view_as_sessions
     set ended_at = case when p_user is null then clock_timestamp() else clock_timestamp() - interval '1 minute' end,
         ended_xact = pg_current_xact_id()::text
   where session_id = any (v_ids);
  return cardinality(v_ids);
end;
$$;
revoke all on function public.end_view_sign_ins(uuid, interval) from public, anon, authenticated;
grant execute on function public.end_view_sign_ins(uuid, interval) to service_role;

notify pgrst, 'reload schema';
