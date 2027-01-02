-- school-archive-expiry.sql
-- Archived schools are permanently deleted once their 30-day restore window
-- ends. Before this, "restorable for 30 days" was only a label: nothing ever
-- removed an archived school, so it stayed in the database indefinitely.
--
-- Run in the Supabase SQL editor AFTER purge-tools.sql, scheduled-work.sql
-- and program-soft-delete.sql. Idempotent: safe to re-run.
--
-- purge_expired_school_archives(): for every archive entry that was not
-- restored, is not yet permanently deleted, whose restore deadline has
-- passed, and whose school is still archived (deleted_at set), runs
-- purge_school() and stamps permanently_deleted_at. A school that was
-- restored (deleted_at cleared) is never touched. Service role only.
-- run_db_maintenance() (called hourly by the scheduled GitHub Action) now
-- calls it on every run.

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

create or replace function public.run_db_maintenance()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  result jsonb;
  activity_deleted bigint := 0;
  programs_purged jsonb := null;
  schools_purged jsonb := null;
begin
  -- Every run (hourly), not only the daily retention slot: a program is
  -- purged within the hour its 10 days end; an archived school within the
  -- hour its 30-day restore window ends.
  if to_regprocedure('public.purge_deleted_programs()') is not null then
    programs_purged := public.purge_deleted_programs();
  end if;
  if to_regprocedure('public.purge_expired_school_archives()') is not null then
    schools_purged := public.purge_expired_school_archives();
  end if;
  if not public.claim_scheduled_job('retention', interval '23 hours') then
    return jsonb_build_object('retention', 'not_due', 'programs', programs_purged, 'schools', schools_purged);
  end if;
  result := public.run_retention_cleanup();
  if to_regclass('public.user_activity_days') is not null then
    execute 'delete from public.user_activity_days where day < (current_date - interval ''13 months'')';
    get diagnostics activity_deleted = row_count;
  end if;
  return jsonb_build_object('retention', result, 'user_activity_deleted', activity_deleted, 'programs', programs_purged, 'schools', schools_purged);
end;
$$;

revoke all on function public.run_db_maintenance() from public, anon, authenticated;
grant execute on function public.run_db_maintenance() to service_role;
