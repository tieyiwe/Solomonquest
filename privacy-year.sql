-- privacy-year.sql
-- What is kept about people, and for how long.
--
-- Run in the Supabase SQL editor AFTER courses-door.sql, before or after
-- deploying (until it has run, deleting and the daily clean-up work as before).
-- Idempotent: safe to run twice.
--
--   1. Deleting an account for good also deletes the notices OTHER people hold
--      about that person (a parent's "graded" notice, an admin's "Ana applied",
--      a teacher's "New submission: Ana"). Tied by id only, never by a name:
--      two pupils can share one.
--        * the person's id, in the notice's metadata (`about`, written by the
--          API from now on; older ones say studentId, userId, changedBy) or in
--          its link (/reports/students/<id>);
--        * for older notices, the thing it is about while it still exists:
--          their application, submission, quiz attempt, Zelle report, message,
--          card dispute, handover of the school, or the one-to-one chat.
--      Left alone: an older notice with no id at all (a message in a group
--      chat, "Eva deleted the program"). Read ones go after 90 days, the rest
--      after a year, as every notice does.
--      In the same transaction as the deletion: a refused or failed deletion
--      loses nothing. Leaving a school, an archived school and a deleted
--      program (which can all be undone) delete no notices.
--   2. After one year, by the daily clean-up (run_retention_cleanup):
--        * conversations with the AI assistant are deleted;
--        * e-mail addresses are taken out of the audit log; the event, who did
--          it and when stay;
--        * past grades imported for someone who never joined: the address is
--          replaced by a one-way fingerprint. The grades stay, and are still
--          theirs if they join later with that address. Kept as it is while an
--          invitation to it is open.
--      The records kept for the owner of a deleted school
--      (school-money-records.sql) keep their own seven years.

-- ─── 1. Notices about a deleted person ──────────────────────────────────────
create or replace function public.sq_forget_notices(p_users uuid[])
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_people text;       -- their ids, as a pattern
  v_things text[] := '{}';
  v_sponsored text[] := '{}';
  v_direct text[] := '{}';
  v_transfers text[] := '{}';
  v_more text[];
  v_n bigint;
  s record;
begin
  select string_agg(x::text, '|') into v_people from unnest(p_users) x where x is not null;
  if v_people is null then
    return 0;
  end if;
  -- Theirs, while it is still there. (A table that isn't: skipped.)
  for s in select * from (values
    ('student_applications', 'select id::text from public.student_applications where applicant_id = any ($1)'),
    ('submissions', 'select id::text from public.submissions where student_id = any ($1)'),
    ('quiz_attempts', 'select id::text from public.quiz_attempts where student_id = any ($1)'),
    ('manual_payment_reports', 'select id::text from public.manual_payment_reports where payer_id = any ($1) or student_id = any ($1)'),
    ('internal_messages', 'select id::text from public.internal_messages where from_user_id = any ($1)'),
    ('payment_disputes', 'select id::text from public.payment_disputes where student_id = any ($1)')
  ) q(tbl, ids) loop
    if to_regclass('public.' || s.tbl) is not null then
      execute 'select coalesce(array_agg(i), ''{}'') from (' || s.ids || ') t(i)' into v_more using p_users;
      v_things := v_things || v_more;
    end if;
  end loop;
  if to_regclass('public.application_sponsors') is not null then
    execute 'select coalesce(array_agg(application_id::text), ''{}'') from public.application_sponsors where sponsor_id = any ($1)' into v_sponsored using p_users;
  end if;
  if to_regclass('public.chat_channels') is not null then
    execute 'select coalesce(array_agg(distinct c.id::text), ''{}'') from public.chat_channels c join public.chat_channel_members m on m.channel_id = c.id
             where c.type = ''direct'' and m.user_id = any ($1)' into v_direct using p_users;
  end if;
  if to_regclass('public.school_ownership_transfers') is not null then
    execute 'select coalesce(array_agg(id::text), ''{}'') from public.school_ownership_transfers where from_user_id = any ($1) or to_user_id = any ($1)' into v_transfers using p_users;
  end if;

  delete from public.notifications n
   where (n.user_id is null or n.user_id <> all (p_users)) -- their own go with the account
     and (
       -- `by` is who gave the reader a power: the notice is the reader's, and doesn't name them.
       (n.metadata - 'by')::text ~* v_people
       or n.link ~* v_people
       or array_remove(array[n.metadata ->> 'applicationId', n.metadata ->> 'submissionId', n.metadata ->> 'attemptId',
                             n.metadata ->> 'reportId', n.metadata ->> 'message_id', n.metadata ->> 'disputeId'], null) && v_things
       -- The sponsor is named only in these; the applicant's other notices stay.
       or (n.type in ('application_received', 'admission_payment_received', 'admission_refund_owed') and n.metadata ->> 'applicationId' = any (v_sponsored))
       or (n.type = 'chat_message' and n.metadata ->> 'channelId' = any (v_direct))
       or (n.link like '/ownership-transfer/%' and substring(n.link from '^/ownership-transfer/([0-9a-fA-F-]{36})') = any (v_transfers))
     );
  get diagnostics v_n = row_count;
  -- The trigger below has nothing left to do in this transaction.
  perform set_config('sq.notices_forgotten', v_people, true);
  return v_n;
end;
$$;

-- However an account is deleted (the Supabase dashboard too).
create or replace function public.sq_forget_notices_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ids uuid[];
begin
  select array_agg(id) into v_ids from gone
   where position(id::text in coalesce(current_setting('sq.notices_forgotten', true), '')) = 0;
  if v_ids is not null then
    perform public.sq_forget_notices(v_ids);
  end if;
  return null;
end;
$$;

drop trigger if exists profiles_forget_notices on public.profiles;
create trigger profiles_forget_notices
  after delete on public.profiles
  referencing old table as gone
  for each statement execute function public.sq_forget_notices_trigger();

-- (also in purge-tools.sql: keep the two the same)
create or replace function public.purge_user(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_counts jsonb;
begin
  if exists (select 1 from public.profiles where id = p_user and role = 'super_admin') then
    raise exception 'purge_user: platform admins cannot be deleted here';
  end if;
  if exists (select 1 from public.schools where owner_id = p_user) then
    raise exception 'purge_user: this person owns a school; transfer ownership first';
  end if;
  -- Notices other people hold about them (privacy-year.sql), before what ties them goes.
  if to_regprocedure('public.sq_forget_notices(uuid[])') is not null then
    execute 'select public.sq_forget_notices($1)' using array[p_user];
  end if;
  v_counts := public.sq_purge_rows('public.profiles'::regclass, format('id = %L::uuid', p_user), 0, 'user');
  v_counts := v_counts || public.sq_purge_rows('auth.users'::regclass, format('id = %L::uuid', p_user), 0, 'user');
  return jsonb_build_object('user_id', p_user, 'rows', v_counts);
end;
$$;

-- (also in purge-tools.sql and platform-supervisor.sql: keep the three the same)
create or replace function public.purge_test_users(p_keep_emails text[], p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_keep uuid[];
  v_doomed uuid[];
  v_heir uuid;
  v_counts jsonb;
  v_result jsonb;
  v_missing text[];
begin
  -- Super admins and platform supervisors are always kept.
  select coalesce(array_agg(u.id), '{}') into v_keep
  from auth.users u
  left join public.profiles p on p.id = u.id
  where lower(u.email) = any (select lower(e) from unnest(p_keep_emails) e)
     or p.role in ('super_admin', 'platform_supervisor');

  select coalesce(array_agg(e), '{}') into v_missing
  from unnest(p_keep_emails) e
  where not exists (select 1 from auth.users u where lower(u.email) = lower(e));
  if array_length(v_missing, 1) > 0 then
    raise exception 'purge: no account found for %. Check the spelling; nothing was deleted.', v_missing;
  end if;
  if coalesce(array_length(v_keep, 1), 0) = 0 then
    raise exception 'purge: nobody to keep; nothing was deleted.';
  end if;

  select coalesce(array_agg(u.id), '{}') into v_doomed
  from auth.users u where u.id <> all (v_keep);

  -- Schools owned by removed accounts are handed to a kept super admin, so
  -- schools are only ever deleted deliberately (from the app).
  select p.id into v_heir from public.profiles p
  where p.id = any (v_keep) and p.role = 'super_admin'
  order by p.created_at nulls last limit 1;
  v_heir := coalesce(v_heir, v_keep[1]);
  update public.schools set owner_id = v_heir where owner_id = any (v_doomed);

  -- Notices other people hold about them (privacy-year.sql), before what ties them goes.
  if to_regprocedure('public.sq_forget_notices(uuid[])') is not null then
    execute 'select public.sq_forget_notices($1)' using v_doomed;
  end if;
  v_counts := public.sq_purge_rows('public.profiles'::regclass, format('id = any (%L::uuid[])', v_doomed), 0, 'user');
  v_counts := v_counts || public.sq_purge_rows('auth.users'::regclass, format('id = any (%L::uuid[])', v_doomed), 0, 'user');

  v_result := jsonb_build_object(
    'dry_run', p_dry_run,
    'keep', (select jsonb_agg(jsonb_build_object('email', u.email, 'role', p.role))
             from auth.users u left join public.profiles p on p.id = u.id where u.id = any (v_keep)),
    'accounts_removed', coalesce(array_length(v_doomed, 1), 0),
    'rows', v_counts
  );

  if p_dry_run then
    -- Undo everything by failing on purpose; the message carries the preview.
    raise exception 'PREVIEW ONLY, nothing was deleted: %', v_result::text;
  end if;
  return v_result;
end;
$$;

-- ─── 2. One year ────────────────────────────────────────────────────────────
-- An e-mail address anywhere in a text becomes "…"; in jsonb, every text in it
-- (never the document as one text: a "\n" before an address would be cut in two).
create or replace function public.sq_no_addresses(p_text text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select regexp_replace(p_text, '[^][[:space:]"''<>(){},;:|@]+@[^][[:space:]"''<>(){},;:|@]+', '…', 'g');
$$;

create or replace function public.sq_no_addresses(p_json jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $$
begin
  if p_json is null or p_json::text not like '%@%' then
    return p_json;
  end if;
  case jsonb_typeof(p_json)
    when 'object' then
      return (select jsonb_object_agg(public.sq_no_addresses(k), public.sq_no_addresses(v)) from jsonb_each(p_json) e(k, v));
    when 'array' then
      return (select jsonb_agg(public.sq_no_addresses(v) order by n) from jsonb_array_elements(p_json) with ordinality e(v, n));
    when 'string' then
      return to_jsonb(public.sq_no_addresses(p_json #>> '{}'));
    else
      return p_json;
  end case;
end;
$$;

-- What stands for an address nobody may read any more. The API makes the same
-- one from an address it is given (lib/priorGrades.ts), so the grades still
-- find their owner. Per school: one person's isn't recognised across schools.
create or replace function public.sq_address_print(p_school uuid, p_email text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select 'sha256:' || encode(sha256(convert_to(p_school::text || ':' || lower(btrim(p_email)), 'UTF8')), 'hex');
$$;

create index if not exists agent_conversations_created_idx on public.agent_conversations (created_at);

create or replace function public.sq_privacy_year()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_batch constant int := 5000;
  v_max_batches constant int := 40;
  v_before constant timestamptz := now() - interval '1 year';
  v_n int;
  v_messages bigint := 0;
  v_audit bigint := 0;
  v_grades bigint := 0;
begin
  if to_regclass('public.agent_conversations') is not null then
    for i in 1 .. v_max_batches loop
      delete from public.agent_conversations
       where id in (select id from public.agent_conversations where created_at < v_before limit v_batch);
      get diagnostics v_n = row_count;
      v_messages := v_messages + v_n;
      exit when v_n < v_batch;
    end loop;
  end if;

  -- Only rows that change are taken: a lone "@" is no address and never comes back.
  if to_regclass('public.platform_audit_log') is not null then
    for i in 1 .. v_max_batches loop
      update public.platform_audit_log l
         set actor_email = null,
             -- The whole name was the address: nothing to show.
             target_name = nullif(public.sq_no_addresses(l.target_name), '…'),
             details = public.sq_no_addresses(l.details),
             metadata = public.sq_no_addresses(l.metadata)
       where l.id in (
         select a.id from public.platform_audit_log a
          where a.created_at < v_before
            and (a.actor_email is not null
                 or (a.target_name like '%@%' and public.sq_no_addresses(a.target_name) <> a.target_name)
                 or (a.details::text like '%@%' and public.sq_no_addresses(a.details) <> a.details)
                 or (a.metadata::text like '%@%' and public.sq_no_addresses(a.metadata) <> a.metadata))
          limit v_batch);
      get diagnostics v_n = row_count;
      v_audit := v_audit + v_n;
      exit when v_n < v_batch;
    end loop;
  end if;

  -- A year since they were imported or last changed. Joined students' rows
  -- carry no address: claiming them takes it off.
  if to_regclass('public.prior_course_grades') is not null then
    for i in 1 .. v_max_batches loop
      with old as (
        select g.id, g.school_id, g.course_key, g.term_key, public.sq_address_print(g.school_id, g.pending_email) as print
          from public.prior_course_grades g
         where g.student_id is null and g.pending_email like '%@%' and g.updated_at < v_before
           and not exists (
             select 1 from public.invitations v
              where v.school_id = g.school_id and lower(v.email) = g.pending_email and v.status = 'pending' and not v.archived
                and (v.email_status = 'held' or v.expires_at > now()))
         limit v_batch
      ), older as (
        -- Imported once more after the first year: the later grade stands.
        delete from public.prior_course_grades d using old
         where d.school_id = old.school_id and d.student_key = 'email:' || old.print and d.course_key = old.course_key and d.term_key = old.term_key
        returning d.id
      )
      select count(*) into v_n from older;
      update public.prior_course_grades g
         set pending_email = public.sq_address_print(g.school_id, g.pending_email)
       where g.id in (
         select o.id from public.prior_course_grades o
          where o.student_id is null and o.pending_email like '%@%' and o.updated_at < v_before
            and not exists (
              select 1 from public.invitations v
               where v.school_id = o.school_id and lower(v.email) = o.pending_email and v.status = 'pending' and not v.archived
                 and (v.email_status = 'held' or v.expires_at > now()))
            and not exists (
              select 1 from public.prior_course_grades d
               where d.school_id = o.school_id and d.student_key = 'email:' || public.sq_address_print(o.school_id, o.pending_email)
                 and d.course_key = o.course_key and d.term_key = o.term_key)
          limit v_batch);
      get diagnostics v_n = row_count;
      v_grades := v_grades + v_n;
      exit when v_n < v_batch;
    end loop;
  end if;

  return jsonb_build_object(
    'assistant_messages_deleted', v_messages,
    'audit_addresses_removed', v_audit,
    'past_grade_addresses_removed', v_grades
  );
end;
$$;

-- (also in retention.sql and storage-cleanup.sql: keep the three the same)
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

-- ─── Only the server (service role) may run these ───────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'sq_forget_notices(uuid[])', 'sq_forget_notices_trigger()', 'sq_no_addresses(text)', 'sq_no_addresses(jsonb)',
    'sq_address_print(uuid, text)', 'sq_privacy_year()', 'purge_user(uuid)', 'purge_test_users(text[], boolean)', 'run_retention_cleanup()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
