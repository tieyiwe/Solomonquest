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
  v_role text;
begin
  if auth.uid() is null or p_channel_id is null then return false; end if;

  select true, c.school_id
    into v_found, v_channel_school
    from public.chat_channel_members m
    join public.chat_channels c on c.id = m.channel_id
   where m.channel_id = p_channel_id and m.user_id = auth.uid()
   limit 1;
  if v_found is not true then return false; end if;

  -- null for a suspended account or a missing profile (rls-lockdown.sql)
  v_role := public.current_user_role();
  if v_role is null then return false; end if;
  if v_channel_school is null or v_role = 'super_admin' then return true; end if;

  return v_channel_school = public.current_user_school_id()
     and exists (
       select 1 from public.schools s
        where s.id = v_channel_school and coalesce(s.is_active, true)
     );
end;
$$;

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
