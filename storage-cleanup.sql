-- Run in the Supabase SQL editor, after retention.sql (any time after the
-- other migrations; every table it touches is optional).
--
-- STORAGE AND DATABASE CLEANUP
-- ============================
-- 1. public.find_orphan_storage(p_dry_run, p_grace_days, p_limit)
--    Lists uploaded files that no database row refers to any more, so they
--    can be deleted to save Supabase Storage space:
--      school-assets     avatars/<user>/...        old profile photos (e.g. a
--                                                   .jpg replaced by a .png)
--                        school-logos/<school>/... replaced logos, certificate
--                                                   signatures/seals, Zelle QR codes
--      course-resources  courses/<course>/...      files of deleted resources,
--                                                   lessons and lesson images
--      submission-files  <assignment>/<student>/... uploads never handed in, or
--                                                   whose submission was deleted
--      chat-attachments  <channel>/...             attachments of deleted messages
--                                                   or channels
--
--    It only READS. Files are deleted through the Storage API, which removes
--    the stored file itself (deleting rows from storage.objects in SQL would
--    leave the file behind, and Supabase blocks it): a super admin previews
--    and deletes them with
--      POST /api/super-admin/storage/orphans  {"dryRun": true}
--      POST /api/super-admin/storage/orphans  {"dryRun": false, "confirm": "DELETE"}
--    (the API calls this function again at delete time, so nothing that
--    gained a reference in between is removed). p_dry_run => false is
--    refused for the same reason.
--
--    How "referenced" is decided (conservative: when in doubt, a file is kept)
--      * Every text, varchar, json/jsonb and text-array column of every table
--        in the public schema is scanned, plus auth.users metadata. Nothing
--        is hard-coded per column, so a column added later is covered too.
--        Not scanned: the append-only logs platform_audit_log,
--        course_audit_log, attendance_audit, usage_events, digest_runs and
--        scheduled_job_runs (a file mentioned only in a log is not in use).
--      * Every storage-path-like run of characters in those values counts
--        ("a/b/c" made of letters, digits, ".", "_", "-"), whether it is a
--        full public/signed URL (with or without ?v=... or ?token=...), a
--        bare object path, or a link inside lesson text or HTML; "%2F" is
--        read as "/". A file is kept when any such path, or any tail of one,
--        starts with the file's name (names with spaces or other characters
--        are compared up to the first such character, so URL-encoded
--        references still match).
--      * Only files in the four buckets above and in the folder layout the
--        app uploads to are ever listed; anything else is left alone.
--      * Files created or replaced within the last p_grace_days (default 7,
--        at least 1) are never listed, so an upload whose row is about to be
--        saved is safe.
--
--    Preview in the SQL editor:
--      select * from public.find_orphan_storage();
--      select bucket, count(*), pg_size_pretty(sum(size_bytes))
--        from public.find_orphan_storage() group by bucket;
--
-- 2. public.run_retention_cleanup() gains more pruning (same function as in
--    retention.sql, which has been updated to match: re-running either file
--    gives the same function). It runs once a day from the API scheduler or
--    the hourly "Scheduled jobs" GitHub Action (run_db_maintenance()).
--    Deleted, in bounded batches:
--      - notifications: read and older than 90 days (as before), and unread
--        ones older than 1 year;
--      - usage_events older than 13 months (as before);
--      - invitations never accepted whose link expired more than 90 days ago;
--      - transcript share links revoked or expired more than 90 days ago;
--      - reminders already sent more than 90 days ago;
--      - ended chat calls older than 180 days (attendance taken during a call
--        is stored separately and is kept);
--      - finished parent-digest run records older than 13 months;
--      - what is kept for one year, when privacy-year.sql has run.
--    Never deleted: grades, submissions, quiz attempts, payments, ledger
--    entries, receipts, attendance, applications, certificates, transcripts
--    or audit logs.
--
-- Both functions are SECURITY DEFINER / service-role only: revoked from
-- public, anon and authenticated (PostgREST exposes every public function as
-- /rpc/<name>).
--
-- Idempotent: safe to re-run.

-- ── 1. Orphaned storage files ───────────────────────────────────────────────
create or replace function public.find_orphan_storage(
  p_dry_run boolean default true,
  p_grace_days integer default 7,
  p_limit integer default 10000
)
returns table (bucket text, name text, size_bytes bigint, last_modified timestamptz, reason text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_grace interval := make_interval(days => greatest(coalesce(p_grace_days, 7), 1));
  v_limit integer := least(greatest(coalesce(p_limit, 10000), 1), 100000);
  v_col record;
  v_has_updated boolean;
  v_refs bigint;
begin
  if p_dry_run is distinct from true then
    raise exception 'find_orphan_storage only lists files. Delete them with POST /api/super-admin/storage/orphans {"dryRun": false, "confirm": "DELETE"} (the Storage API removes the stored file; deleting storage.objects rows in SQL does not).'
      using errcode = '0A000';
  end if;
  if to_regclass('storage.objects') is null then
    return;
  end if;

  if to_regclass('pg_temp.sq_orphan_tokens') is not null then drop table pg_temp.sq_orphan_tokens; end if;
  if to_regclass('pg_temp.sq_orphan_refs') is not null then drop table pg_temp.sq_orphan_refs; end if;
  create temp table sq_orphan_tokens (t text) on commit drop;
  create temp table sq_orphan_refs (r text collate "C") on commit drop;

  -- Every path-like string in every text-ish column of the public schema.
  for v_col in
    select c.relname as tbl, a.attname as col
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid
    where n.nspname = 'public'
      and c.relkind in ('r', 'p', 'm')
      and a.attnum > 0 and not a.attisdropped
      and a.atttypid in ('text'::regtype, 'varchar'::regtype, 'bpchar'::regtype,
                         'json'::regtype, 'jsonb'::regtype,
                         'text[]'::regtype, 'varchar[]'::regtype)
      and c.relname not in ('platform_audit_log', 'course_audit_log', 'attendance_audit',
                            'usage_events', 'digest_runs', 'scheduled_job_runs')
  loop
    execute format(
      'insert into sq_orphan_tokens (t)
         select distinct m[1]
         from public.%1$I x
         cross join lateral regexp_matches(
           replace(replace(x.%2$I::text, ''%%2F'', ''/''), ''%%2f'', ''/''),
           ''[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)+'', ''g'') m
         where x.%2$I is not null',
      v_col.tbl, v_col.col);
  end loop;

  -- auth.users metadata (e.g. an avatar_url set at sign-up).
  if to_regclass('auth.users') is not null then
    for v_col in
      select a.attname as col
      from pg_attribute a
      where a.attrelid = 'auth.users'::regclass
        and a.attname in ('raw_user_meta_data', 'raw_app_meta_data')
        and not a.attisdropped
    loop
      execute format(
        'insert into sq_orphan_tokens (t)
           select distinct m[1]
           from auth.users x
           cross join lateral regexp_matches(
             replace(replace(x.%1$I::text, ''%%2F'', ''/''), ''%%2f'', ''/''),
             ''[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)+'', ''g'') m
           where x.%1$I is not null',
        v_col.col);
    end loop;
  end if;

  -- Every tail of every path ("x.supabase.co/storage/v1/object/public/b/a/c"
  -- -> ..., "b/a/c", "a/c"), so URLs and bare paths compare the same way.
  insert into sq_orphan_refs (r)
  select distinct array_to_string(p.parts[i:], '/')
  from (select distinct t, string_to_array(t, '/') as parts from sq_orphan_tokens) p
  cross join lateral generate_series(1, array_length(p.parts, 1) - 1) i;
  create index on sq_orphan_refs (r collate "C");
  analyze sq_orphan_refs;

  -- A scan that found no references at all while files exist means
  -- something is off (e.g. no access to the tables): refuse rather than
  -- list every file as unused.
  select count(*) into v_refs from sq_orphan_refs;
  if v_refs = 0 and exists (
    select 1 from storage.objects o
    where o.bucket_id in ('school-assets', 'course-resources', 'submission-files', 'chat-attachments')
  ) then
    raise exception 'find_orphan_storage: no file references were found in the database; refusing to list every file as unused'
      using errcode = 'P0001';
  end if;

  v_has_updated := exists (
    select 1 from information_schema.columns
    where table_schema = 'storage' and table_name = 'objects' and column_name = 'updated_at');

  return query execute format($q$
    with candidates as (
      select o.bucket_id::text as bucket,
             o.name::text as name,
             nullif(o.metadata ->> 'size', '')::bigint as size_bytes,
             greatest(o.created_at, %1$s) as last_modified,
             substring(o.name from '^[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*') as key,
             case
               when o.bucket_id = 'school-assets' and o.name ~ '^avatars/[^/]+/[^/]' then 'profile photo no longer used'
               when o.bucket_id = 'school-assets' and o.name ~ '^school-logos/[^/]+/[^/]' then 'school image (logo, certificate or Zelle QR) no longer used'
               when o.bucket_id = 'course-resources' and o.name ~ '^courses/[^/]+/[^/]' then 'course file or lesson image no longer used'
               when o.bucket_id = 'submission-files' and o.name ~ '^[^/]+/[^/]+/[^/]' then 'submission file not attached to any submission'
               when o.bucket_id = 'chat-attachments' and o.name ~ '^[^/]+/[^/]' then 'chat attachment of a deleted message'
             end as reason
      from storage.objects o
      where o.bucket_id in ('school-assets', 'course-resources', 'submission-files', 'chat-attachments')
        and o.name is not null
        and o.name !~ '(^|/)\.emptyFolderPlaceholder$'
    )
    select c.bucket, c.name, c.size_bytes, c.last_modified, c.reason
    from candidates c
    where c.reason is not null
      and c.last_modified < now() - $1
      and c.key ~ '/'
      and not exists (
        select 1 from sq_orphan_refs r
        where r.r >= (c.key collate "C")
          and r.r < ((c.key || chr(1114111)) collate "C")
      )
    order by c.bucket, c.name
    limit $2
  $q$, case when v_has_updated then 'coalesce(o.updated_at, o.created_at)' else 'o.created_at' end)
  using v_grace, v_limit;
end;
$$;

revoke all on function public.find_orphan_storage(boolean, integer, integer) from public, anon, authenticated;
grant execute on function public.find_orphan_storage(boolean, integer, integer) to service_role;

-- ── 2. Retention (keep identical to retention.sql) ──────────────────────────
create or replace function public.run_retention_cleanup()
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_batch constant int := 5000;
  v_max_batches constant int := 40; -- at most 200k rows per table per run
  v_i int;
  v_n int;
  v_notifications bigint := 0;
  v_usage bigint := 0;
  v_invitations bigint := 0;
  v_shares bigint := 0;
  v_reminders bigint := 0;
  v_calls bigint := 0;
  v_digest_runs bigint := 0;
  v_year jsonb;
  v_result jsonb;
begin
  -- Notifications: read ones after 90 days, unread ones after a year.
  for v_i in 1 .. v_max_batches loop
    delete from public.notifications
    where id in (
      select id from public.notifications
      where is_read = true and created_at < now() - interval '90 days'
      limit v_batch
    );
    get diagnostics v_n = row_count;
    v_notifications := v_notifications + v_n;
    exit when v_n < v_batch;
  end loop;
  for v_i in 1 .. v_max_batches loop
    delete from public.notifications
    where id in (
      select id from public.notifications
      where created_at < now() - interval '1 year'
      limit v_batch
    );
    get diagnostics v_n = row_count;
    v_notifications := v_notifications + v_n;
    exit when v_n < v_batch;
  end loop;

  if to_regclass('public.usage_events') is not null then
    for v_i in 1 .. v_max_batches loop
      delete from public.usage_events
      where id in (
        select id from public.usage_events
        where created_at < now() - interval '13 months'
        limit v_batch
      );
      get diagnostics v_n = row_count;
      v_usage := v_usage + v_n;
      exit when v_n < v_batch;
    end loop;
  end if;

  -- Invitation links never used, expired more than 90 days ago.
  if to_regclass('public.invitations') is not null
     and exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'invitations' and column_name = 'expires_at') then
    delete from public.invitations
    where accepted_at is null
      and coalesce(status, '') <> 'accepted'
      and expires_at < now() - interval '90 days';
    get diagnostics v_invitations = row_count;
  end if;

  -- Transcript share links revoked or expired more than 90 days ago.
  if to_regclass('public.transcript_shares') is not null then
    delete from public.transcript_shares
    where revoked_at < now() - interval '90 days'
       or expires_at < now() - interval '90 days';
    get diagnostics v_shares = row_count;
  end if;

  -- Reminders sent more than 90 days ago.
  if to_regclass('public.reminders') is not null then
    delete from public.reminders
    where sent = true and send_at < now() - interval '90 days';
    get diagnostics v_reminders = row_count;
  end if;

  -- Ended chat calls after 180 days (an active call is never touched).
  if to_regclass('public.chat_calls') is not null then
    delete from public.chat_calls
    where status is distinct from 'active'
      and coalesce(ended_at, started_at) < now() - interval '180 days';
    get diagnostics v_calls = row_count;
  end if;

  -- Finished parent-digest run records after 13 months.
  if to_regclass('public.digest_runs') is not null then
    delete from public.digest_runs
    where status is distinct from 'running'
      and coalesce(finished_at, started_at) < now() - interval '13 months';
    get diagnostics v_digest_runs = row_count;
  end if;

  v_result := jsonb_build_object(
    'notifications_deleted', v_notifications,
    'usage_events_deleted', v_usage,
    'invitations_deleted', v_invitations,
    'transcript_shares_deleted', v_shares,
    'reminders_deleted', v_reminders,
    'chat_calls_deleted', v_calls,
    'digest_runs_deleted', v_digest_runs
  );
  -- What is kept for one year only (privacy-year.sql; without it, as before).
  if to_regprocedure('public.sq_privacy_year()') is not null then
    execute 'select public.sq_privacy_year()' into v_year;
    v_result := v_result || coalesce(v_year, '{}'::jsonb);
  end if;
  update public.scheduled_job_runs set last_result = v_result where job = 'retention';
  return v_result;
end;
$$;

revoke all on function public.run_retention_cleanup() from public, anon, authenticated;
grant execute on function public.run_retention_cleanup() to service_role;
