-- Run in the Supabase SQL editor (after rls-lockdown.sql and usage-tracking.sql).
--
-- RETENTION CLEANUP (Supabase storage growth)
-- ===========================================
-- Adds what the API server's daily retention job needs
-- (artifacts/api-server/src/lib/scheduledJobs.ts):
--
--   * public.scheduled_job_runs — one row per periodic job with the time it
--     last ran. RLS on, no policies, no browser grants (rls-lockdown.sql
--     convention): only the service role touches it.
--   * public.claim_scheduled_job(job, min_interval) — atomic "run at most
--     once per interval" claim. Returns true for exactly one caller per
--     interval, however many server instances / cron calls race for it.
--   * public.run_retention_cleanup() — deletes, in bounded batches:
--       - notifications that are READ and older than 90 days, and any
--         notification older than a year;
--       - usage_events older than 13 months (the super-admin usage charts
--         show at most 12 months);
--       - never-accepted invitations expired 90+ days ago, transcript share
--         links revoked/expired 90+ days ago, reminders sent 90+ days ago,
--         ended chat calls older than 180 days and finished parent-digest
--         run records older than 13 months (added by storage-cleanup.sql;
--         this file has the same function, so re-running either keeps it);
--       - what is kept for one year (assistant messages, addresses in the
--         audit log and with past grades), when privacy-year.sql has run;
--     and returns the counts as jsonb.
--     Typing indicators are Realtime broadcasts and presence is a single
--     profiles.online_at column, so there is no typing/presence table to
--     prune.
--   * A partial index so the notification delete doesn't scan the table.
--
-- Both functions are revoked from anon/authenticated: PostgREST exposes
-- every public function as /rpc/<name>, and these must only be callable by
-- the service role.
--
-- Until this file is run the API's retention job logs one notice and skips
-- (reminders and digests are unaffected).
--
-- Idempotent: safe to re-run.

create table if not exists public.scheduled_job_runs (
  job text primary key,
  last_run_at timestamptz not null,
  last_result jsonb
);

alter table public.scheduled_job_runs enable row level security;
revoke all on table public.scheduled_job_runs from anon, authenticated;

create index if not exists notifications_read_created_idx
  on public.notifications (created_at)
  where is_read = true;

create or replace function public.claim_scheduled_job(p_job text, p_min_interval interval)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_claimed text;
begin
  insert into public.scheduled_job_runs as r (job, last_run_at)
  values (p_job, now())
  on conflict (job) do update
    set last_run_at = now()
    where r.last_run_at <= now() - p_min_interval
  returning r.job into v_claimed;
  return v_claimed is not null;
end;
$$;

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

revoke all on function public.claim_scheduled_job(text, interval) from public, anon, authenticated;
revoke all on function public.run_retention_cleanup() from public, anon, authenticated;
grant execute on function public.claim_scheduled_job(text, interval) to service_role;
grant execute on function public.run_retention_cleanup() to service_role;
