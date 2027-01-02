-- Run in the Supabase SQL editor (after school-memberships.sql). Safe to run twice.
--
-- The school an audit row happened in (2026-12-22 sweep).
--
-- platform_audit_log had no school. A school's Activity Log listed the rows of
-- everyone whose profile pointed at the school right now, so the actions of
-- someone who administers Alpha and also works at Beta (role changes, removed
-- people, deleted courses, Zelle confirmations: names and details) showed up
-- in Beta's log whenever they were working there, and vanished from Alpha's.
-- From now on every row carries the school it happened in, written by the API
-- (lib/auditLog.ts), and a school reads only its own rows.
--
-- Older rows are given a school once, when the column is added:
--   1. the school the row itself names (metadata.schoolId / school_id, or a
--      row about a school), when a member of a school did it;
--   2. else the performer's school, when they belong to exactly one.
-- Rows that fit neither (someone in several schools, no school named) keep no
-- school and stay out of every school's log; the platform console still has
-- them. A second run never guesses again: memberships change over time.

do $$
declare
  v_new boolean := not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'platform_audit_log' and column_name = 'school_id');
begin
  if to_regclass('public.platform_audit_log') is null then
    raise notice 'audit-log-school.sql: platform_audit_log is missing, run supabase-schema-additions.sql first';
    return;
  end if;
  if not v_new then return; end if;

  alter table public.platform_audit_log add column school_id uuid;

  -- 1. The school the row names. Switching school is about the account, not a school's business.
  update public.platform_audit_log l
     set school_id = s.id
    from public.schools s, public.profiles p
   where l.school_id is null
     and l.performed_by = p.id
     and coalesce(p.role, '') not in ('super_admin', 'platform_supervisor')
     and l.action <> 'user.school_switched'
     and s.id::text = coalesce(
           nullif(l.metadata->>'schoolId', ''),
           nullif(l.metadata->>'school_id', ''),
           case when l.target_type = 'school' then l.target_id end);

  -- 2. The performer's only school.
  if to_regclass('public.school_memberships') is not null then
    update public.platform_audit_log l
       set school_id = m.school_id
      from (select user_id, (min(school_id::text))::uuid as school_id
              from public.school_memberships group by user_id having count(*) = 1) m,
           public.profiles p
     where l.school_id is null
       and l.performed_by = m.user_id
       and p.id = m.user_id
       and coalesce(p.role, '') not in ('super_admin', 'platform_supervisor')
       and l.action <> 'user.school_switched';
  end if;
end $$;

create index if not exists platform_audit_log_school_idx
  on public.platform_audit_log (school_id, created_at desc);
