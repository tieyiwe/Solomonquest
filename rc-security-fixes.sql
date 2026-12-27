-- rc-security-fixes.sql
-- Security fixes from the release-candidate audit. Run in the Supabase SQL
-- editor LAST: after every other file, including platform-supervisor.sql,
-- prior-grades.sql, final-fixes.sql and school-archive-expiry.sql. Safe to
-- run more than once. (If you later re-run supabase-perf-denormalize-email.sql,
-- supabase-schema.sql, school-archive-expiry.sql or rls-lockdown.sql, run this
-- file again afterwards: those files re-create the functions below.)
--
-- 1. ARCHIVED SCHOOLS: A RESTORE THAT RACES THE EXPIRY PURGE
--    purge_expired_school_archives() (hourly, from run_db_maintenance())
--    picked the expired archive entries first and purged them one by one. A
--    super admin restoring one of those schools in between (the restore
--    deadline is checked by the API a moment earlier) had their restore
--    reported as done while the purge then deleted the school anyway. Each
--    school is now locked and re-checked (still archived, entry not
--    restored) right before it is purged; a restored school is skipped.
--    The API's restore now only clears deleted_at on a school that is still
--    archived, so a school the purge got to first answers "can no longer be
--    restored" instead of "restored".
--
-- 2. SECURITY DEFINER FUNCTIONS WITHOUT A FIXED search_path
--    The sign-up / email / role triggers (handle_new_user,
--    handle_new_user_email, handle_auth_user_email_update,
--    handle_role_change_id) and generate_internal_email() run with the
--    owner's rights but took their search_path from whoever fired them, and
--    the triggers could be called by anon and authenticated. They now run
--    with search_path = public, pg_temp, and only the database (triggers) and
--    the service role can execute them. The RLS helper functions
--    (can_view_chat_message, can_view_forum_topic, current_user_role,
--    current_user_school_id, is_channel_member) keep their EXECUTE grants
--    (RLS policies call the helpers as the signed-in user) and, like
--    upsert_video_watch_progress (service role only: rls-lockdown.sql and
--    video-watch-progress-atomic-upsert.sql), get pg_temp pinned last in
--    their search_path, so a session's temporary tables can never shadow the
--    tables they read.

-- ─── 1. Expiry purge vs restore ─────────────────────────────────────────────
create or replace function public.purge_expired_school_archives()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  e record;
  v_done jsonb := '[]'::jsonb;
begin
  if to_regclass('public.school_archive') is null or to_regprocedure('public.purge_school(uuid)') is null then
    return v_done;
  end if;
  for e in
    select a.id, a.school_id
    from public.school_archive a
    join public.schools s on s.id = a.school_id
    where a.restored_at is null
      and a.permanently_deleted_at is null
      and a.restore_deadline < now()
      and s.deleted_at is not null
    order by a.restore_deadline
  loop
    exit when jsonb_array_length(v_done) >= 20;
    -- Lock and re-check: a restore that committed after the list above was
    -- read (or is committing now: this waits for it) wins.
    perform 1 from public.schools s where s.id = e.school_id and s.deleted_at is not null for update;
    if not found then continue; end if;
    perform 1 from public.school_archive a
      where a.id = e.id and a.restored_at is null and a.permanently_deleted_at is null and a.restore_deadline < now()
      for update;
    if not found then continue; end if;
    -- One that can't go (it still owes money: purge_school refuses) stays
    -- archived, and never stops the others or the rest of the hourly work.
    begin
      perform public.purge_school(e.school_id);
      update public.school_archive set permanently_deleted_at = now() where id = e.id;
      v_done := v_done || jsonb_build_array(e.school_id);
    exception when others then
      raise warning 'purge_expired_school_archives: school % kept: %', e.school_id, sqlerrm;
    end;
  end loop;
  -- Entries whose school row is already gone (deleted another way): close them.
  update public.school_archive a
     set permanently_deleted_at = now()
   where a.restored_at is null
     and a.permanently_deleted_at is null
     and a.restore_deadline < now()
     and not exists (select 1 from public.schools s where s.id = a.school_id);
  return v_done;
end;
$$;

revoke all on function public.purge_expired_school_archives() from public, anon, authenticated;
grant execute on function public.purge_expired_school_archives() to service_role;

-- ─── 2. SECURITY DEFINER hardening ──────────────────────────────────────────
do $$
declare
  f record;
begin
  -- Trigger / internal functions: fixed search_path, no client EXECUTE.
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and p.proname in ('handle_new_user', 'handle_new_user_email', 'handle_auth_user_email_update',
                        'handle_role_change_id', 'generate_internal_email')
  loop
    execute format('alter function %s set search_path = public, pg_temp', f.sig);
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
  -- RLS helpers: keep EXECUTE for signed-in users, pin pg_temp last.
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and p.proname in ('can_view_chat_message', 'can_view_forum_topic', 'current_user_role',
                        'current_user_school_id', 'is_channel_member', 'upsert_video_watch_progress')
  loop
    execute format('alter function %s set search_path = public, pg_temp', f.sig);
  end loop;
end $$;
