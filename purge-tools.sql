-- Purge tools: remove test users before launch, and permanently delete
-- archived schools (freeing their web address).
--
-- Run once in the Supabase SQL editor. Safe to run again (it replaces the
-- functions). It deletes nothing by itself; see "How to use" below.
--
-- How the purge works: every foreign key that points at a row being removed
-- is found automatically. Optional links (nullable columns, e.g. "graded_by")
-- are cleared; required links (e.g. a submission's student) remove that row
-- too, following the chain down. Everything runs in one transaction, so it
-- either all happens or nothing does.
--
-- How to use
-- ----------
-- 1. PREVIEW (deletes nothing; the result shows what would happen):
--      select public.purge_test_users(array['you@example.com', 'lorna@example.com'], true);
--    Super admins are always kept. Check the "keep" list in the result.
-- 2. DO IT:
--      select public.purge_test_users(array['you@example.com', 'lorna@example.com'], false);
--
-- Permanently deleting an archived school is done from the app (Platform
-- admin > Archive > Delete permanently), which calls purge_school().

-- ---------------------------------------------------------------------------
-- Internal: remove rows of p_table matching p_cond, first clearing or
-- removing everything that references them. Returns per-table counts.
create or replace function public.sq_purge_rows(
  p_table regclass,
  p_cond text,
  p_depth int default 0,
  p_mode text default null  -- 'user' or 'school': how to treat optional links at the top level
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  fk record;
  v_cond text;
  v_n bigint;
  v_counts jsonb := '{}'::jsonb;
  v_child jsonb;
  v_key text;
begin
  if p_depth > 12 then
    raise exception 'purge: references nested too deeply at %', p_table;
  end if;

  for fk in
    select c.conrelid::regclass as child,
           a.attname as child_col,
           pa.attname as parent_col,
           a.attnotnull as not_null,
           c.confdeltype as on_delete,
           (select n.nspname from pg_class k join pg_namespace n on n.oid = k.relnamespace where k.oid = c.conrelid) as child_schema
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    join pg_attribute pa on pa.attrelid = c.confrelid and pa.attnum = c.confkey[1]
    where c.contype = 'f'
      and c.confrelid = p_table
      and array_length(c.conkey, 1) = 1
  loop
    -- Supabase's own tables (auth.identities, auth.sessions, ...) are cleaned
    -- up by their own ON DELETE rules; leave them to the database.
    if fk.child_schema <> 'public' and fk.on_delete in ('c', 'n', 'd') then
      continue;
    end if;

    v_cond := format('%I in (select %I from %s where %s)', fk.child_col, fk.parent_col, p_table, p_cond);

    if fk.child = p_table then
      -- Self-reference (e.g. replies to a message): unlink, or skip if required;
      -- the rows themselves are removed by the delete below.
      if not fk.not_null then
        execute format('update %s set %I = null where %s', fk.child, fk.child_col, v_cond);
      end if;
    elsif not fk.not_null and (
      -- "Done by" links (graded_by, created_by, teacher_id, owner_id...) and
      -- people's school link are cleared, so shared records and accounts stay.
      -- Every other link means "belongs to", so the row goes with its parent
      -- (a removed user's own messages and submissions; a removed school's
      -- courses, assignments and channels) instead of being left orphaned.
      fk.child_col ~ '_by$'
      or fk.child_col in ('teacher_id', 'owner_id', 'actor_id', 'admin_id', 'reviewer_id', 'approver_id')
      or fk.child = 'public.profiles'::regclass
      -- Records that outlive what they point at (sq_purge_keeps_records): the
      -- row stays, without the link. Money held for an application (a deposit
      -- to give back) when the applicant's account or the course goes; what
      -- the change log and the course history say a deleted person did; a
      -- sponsorship when the sponsor's account goes; a request to join a
      -- course when the course goes. Their own keys say ON DELETE SET NULL,
      -- but this walker used to delete them as "belonging to" the parent.
      or (fk.on_delete = 'n' and (fk.child::text || '.' || fk.child_col) in (
        'admission_payments.application_id',
        -- A charge (and the payments recorded on it) never goes because the
        -- program, course or plan it was for goes. purge_program detached
        -- program_id and course_id by hand but not part_of_program_id
        -- (registration-in-tuition.sql), so a registration fee that was
        -- part of a program's price left the books with the program.
        'tuition_payments.part_of_program_id',
        'tuition_payments.program_id',
        'tuition_payments.course_id',
        'tuition_payments.tuition_plan_id',
        'certificates.program_id',
        'certificates.course_id',
        'school_change_log.user_id',
        'course_audit_log.previous_teacher_id',
        'course_audit_log.new_teacher_id',
        'school_ownership_transfers.from_user_id',
        'application_sponsors.sponsor_id',
        'student_applications.enroll_course_id',
        -- The log of who helped whom with what (help-sessions.sql).
        'help_sessions.helped_id',
        'help_sessions.helper_id'
      ))
    ) then
      execute format('update %s set %I = null where %s', fk.child, fk.child_col, v_cond);
      get diagnostics v_n = row_count;
      if v_n > 0 then
        v_key := fk.child::text || '.' || fk.child_col || ' (cleared)';
        v_counts := v_counts || jsonb_build_object(v_key, coalesce((v_counts ->> v_key)::bigint, 0) + v_n);
      end if;
    else
      v_child := public.sq_purge_rows(fk.child, v_cond, p_depth + 1, null);
      for v_key in select jsonb_object_keys(v_child) loop
        v_counts := v_counts || jsonb_build_object(v_key, coalesce((v_counts ->> v_key)::bigint, 0) + (v_child ->> v_key)::bigint);
      end loop;
    end if;
  end loop;

  execute format('delete from %s where %s', p_table, p_cond);
  get diagnostics v_n = row_count;
  if v_n > 0 then
    v_key := p_table::text;
    v_counts := v_counts || jsonb_build_object(v_key, coalesce((v_counts ->> v_key)::bigint, 0) + v_n);
  end if;
  return v_counts;
end;
$$;

-- ---------------------------------------------------------------------------
-- Remove every account except super admins and the given emails.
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

-- ---------------------------------------------------------------------------
-- Permanently delete one school and everything that belongs to it. Accounts
-- of its members are kept (they lose their school link and can join another).
-- Refused while the school owes someone money, holds a payment, or a bank has
-- a payment of its under dispute; its money records are kept for its owner
-- first (school-money-records.sql; without that file, as before).
create or replace function public.purge_school(p_school uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_counts jsonb;
  v_owed text;
begin
  -- Locked: a payment that arrives while it is being deleted waits, and then finds no school.
  perform 1 from public.schools where id = p_school for update;
  if not found then
    raise exception 'purge_school: school not found';
  end if;
  if to_regprocedure('public.sq_money_owed(uuid,uuid)') is not null then
    execute 'select string_agg(distinct o.kind, '','') from public.sq_money_owed($1, null) o where o.kind <> ''balance''' into v_owed using p_school;
    if v_owed is not null then
      raise exception 'money_owed: %', v_owed;
    end if;
    execute 'select public.keep_school_money_records($1)' using p_school;
  end if;
  v_counts := public.sq_purge_rows('public.schools'::regclass, format('id = %L::uuid', p_school), 0, 'school');
  return jsonb_build_object('school_id', p_school, 'rows', v_counts);
end;
$$;

-- ---------------------------------------------------------------------------
-- Delete one account and everything that belongs to it (used by "Delete user"
-- in the app). Shared records keep existing with the link cleared. Refuses
-- super admins and anyone who owns a school (transfer the school first).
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

-- Only the server (service role) may run these.
drop function if exists public.sq_purge_rows(regclass, text, int);
revoke all on function public.sq_purge_rows(regclass, text, int, text) from public, anon, authenticated;
revoke all on function public.purge_test_users(text[], boolean) from public, anon, authenticated;
revoke all on function public.purge_school(uuid) from public, anon, authenticated;
revoke all on function public.purge_user(uuid) from public, anon, authenticated;
grant execute on function public.purge_user(uuid) to service_role;
grant execute on function public.purge_school(uuid) to service_role;
