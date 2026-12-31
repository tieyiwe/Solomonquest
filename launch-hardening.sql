-- Run in the Supabase SQL editor, AFTER rls-lockdown.sql and chat-typing.sql.
-- It replaces two helper functions those files create, so re-run this file
-- whenever you re-run either of them.
--
-- LAUNCH HARDENING
-- ================
-- 1. Chat realtime follows the same rule as the API: a channel that belongs
--    to a school is only readable by people currently in that school, whose
--    account and school are not suspended. Channel memberships are kept when
--    someone moves to another school (accepting another school's invitation,
--    an approved application), and the browser's realtime subscription and
--    direct REST reads only checked membership, so a transferred student or
--    teacher (or a suspended account) kept receiving their old school's chat
--    messages, read receipts, reactions, call notices and typing broadcasts.
--    The policies created by rls-lockdown.sql and chat-typing.sql call these
--    functions, so replacing the functions is enough.
--
-- 2. Tables created by newer migrations (admissions pricing, certificates,
--    course modules, late work, question banks) have RLS on and no policies,
--    so the browser roles already read nothing. Their table privileges are
--    revoked from anon/authenticated as well, like every other app table
--    (defense in depth if a policy is ever added by mistake).
--
-- Idempotent: safe to re-run. Skips anything that doesn't exist yet.

-- ─── 1. Chat membership helpers ────────────────────────────────────────────
create or replace function public.is_channel_member(p_channel_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_found boolean := false;
  v_channel_school uuid;
  v_channel jsonb;
  v_program uuid;
  v_role text;
begin
  if auth.uid() is null or p_channel_id is null then return false; end if;

  select true, c.school_id, to_jsonb(c)
    into v_found, v_channel_school, v_channel
    from public.chat_channel_members m
    join public.chat_channels c on c.id = m.channel_id
   where m.channel_id = p_channel_id and m.user_id = auth.uid()
   limit 1;
  if v_found is not true then return false; end if;

  -- null for a suspended account or a missing profile (rls-lockdown.sql)
  v_role := public.current_user_role();
  if v_role is null then return false; end if;

  -- sq-student-isolation: a program's channel is closed while the program is
  -- in Deleted programs, and to a student or parent who no longer takes one
  -- of its courses. Read via jsonb so this works before program-soft-delete.sql.
  v_program := nullif(v_channel->>'program_id', '')::uuid;
  if v_program is not null and v_channel->>'type' = 'program' then
    if exists (select 1 from public.programs p
                where p.id = v_program and nullif(to_jsonb(p)->>'deleted_at', '') is not null) then
      return false;
    end if;
    -- sq-several-roles: someone who is a student here too is in it as one;
    -- while they use another role it is closed, unless they teach in the
    -- program (the API's programChannelOpenTo). several-roles.sql has the same.
    if v_role <> 'student' and to_regclass('public.school_member_roles') is not null then
      if exists (select 1 from public.school_member_roles r
                  where r.user_id = auth.uid() and r.school_id = v_channel_school and r.role = 'student')
         and not (v_role = 'teacher' and exists (
           select 1 from public.courses co
            where co.program_id = v_program and co.teacher_id = auth.uid() and co.school_id is not distinct from v_channel_school)) then
        return false;
      end if;
    end if;
    if v_role in ('student', 'parent') and not exists (
      select 1 from public.course_enrollments e
        join public.courses co on co.id = e.course_id
       where e.student_id = auth.uid() and e.status = 'active'
         and co.program_id = v_program and co.school_id is not distinct from v_channel_school
    ) then
      return false;
    end if;
  end if;

  if v_channel_school is null or v_role = 'super_admin' then return true; end if;

  return v_channel_school = public.current_user_school_id()
     and exists (
       select 1 from public.schools s
        where s.id = v_channel_school and coalesce(s.is_active, true)
     );
end;
$$;

-- Only when chat-delete-for-me.sql hasn't replaced it: run again, this file must not
-- show people the messages they deleted for themselves.
do $keep$
begin
  if to_regclass('public.chat_direct_hides') is null then
    execute $fn$
create or replace function public.can_view_chat_message(p_message_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_channel uuid;
begin
  if auth.uid() is null or p_message_id is null then return false; end if;
  select msg.channel_id into v_channel from public.chat_messages msg where msg.id = p_message_id;
  return v_channel is not null and public.is_channel_member(v_channel);
end;
$$;
$fn$;
  end if;
end $keep$;

revoke execute on function public.is_channel_member(uuid) from public, anon;
revoke execute on function public.can_view_chat_message(uuid) from public, anon;
grant execute on function public.is_channel_member(uuid) to authenticated, service_role;
grant execute on function public.can_view_chat_message(uuid) to authenticated, service_role;

-- ─── 2. Newer tables: RLS on, no browser privileges ────────────────────────
do $$
declare
  v_t text;
begin
  foreach v_t in array array[
    'school_admission_settings', 'program_admission_settings',
    'certificate_settings', 'certificates',
    'course_modules', 'course_lessons', 'course_module_items', 'lesson_completions',
    'assignment_extensions', 'school_risk_settings',
    'question_banks', 'question_bank_questions', 'quiz_bank_draws',
    'transcript_shares', 'chat_message_translations',
    'school_digest_settings', 'digest_runs',
    'tuition_ledger_entries', 'tuition_reminders', 'scheduled_job_runs'
  ] loop
    if to_regclass(format('public.%I', v_t)) is null then
      raise notice 'launch-hardening: table public.% does not exist, skipping', v_t;
      continue;
    end if;
    execute format('alter table public.%I enable row level security', v_t);
    execute format('revoke all on table public.%I from anon, authenticated', v_t);
  end loop;
end $$;
