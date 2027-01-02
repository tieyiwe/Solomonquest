-- student-isolation.sql
-- Run in the Supabase SQL editor after every other file (it is last in
-- tests/realstack/order.txt). Safe to run more than once. rls-lockdown.sql
-- and launch-hardening.sql carry the same definitions, so re-running either
-- of them later does not undo this.
--
-- PROGRAM CHAT AND FORUM FOLLOW WHAT A STUDENT ACTUALLY TAKES
-- ===========================================================
-- The browser reads chat messages, read receipts, reactions, calls and
-- typing through realtime and direct REST, which ask is_channel_member();
-- forum comments ask can_view_forum_topic(). The API (routes/chat.ts,
-- lib/courseAccess.ts, lib/deletedPrograms.ts) follows the same rules.
--
-- 1. A program's chat is the room of the people taking the program. Members
--    are added when they enrol and never removed, so a student dropped from
--    every course of the program, or whose course was moved out of it (a
--    course switched to standalone), kept receiving and reading the program
--    chat. A student or parent is now in it only while they have an active
--    enrolment in one of the program's courses. Staff keep the plain
--    membership rule.
-- 2. A program in Deleted programs vanishes from the API for everyone, but
--    its chat and its forum topics (the program's own and its courses') were
--    still readable directly. They are closed here too until it is restored.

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

-- Mirrors canAccessForumScope + the school check in routes/forum.ts:
-- super_admin: any topic; otherwise same school, then admin: any; unscoped
-- topic: anyone in the school; course topic: that course's teacher or an
-- actively-enrolled student/staff; program topic: same across the program's
-- courses. A topic of a program in Deleted programs (or of one of its
-- courses) is closed to everyone. program_id / deleted_at are read via jsonb
-- so this works before forum-scoping-mentions.sql / program-soft-delete.sql.
create or replace function public.can_view_forum_topic(p_topic_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := public.current_user_role();
  v_school uuid := public.current_user_school_id();
  v_topic jsonb;
  v_course uuid;
  v_program uuid;
begin
  if v_uid is null or v_role is null or p_topic_id is null then return false; end if;

  select to_jsonb(t) into v_topic from public.forum_topics t where t.id = p_topic_id;
  if v_topic is null then return false; end if;

  v_course := nullif(v_topic->>'course_id', '')::uuid;
  v_program := nullif(v_topic->>'program_id', '')::uuid;

  -- sq-student-isolation: closed while its program is in Deleted programs.
  if exists (select 1 from public.programs p
              where nullif(to_jsonb(p)->>'deleted_at', '') is not null
                and (p.id = v_program or p.id = (select c.program_id from public.courses c where c.id = v_course))) then
    return false;
  end if;

  if v_role = 'super_admin' then return true; end if;
  if v_school is null or nullif(v_topic->>'school_id', '')::uuid is distinct from v_school then
    return false;
  end if;
  if v_role = 'admin' then return true; end if;

  if v_course is null and v_program is null then return true; end if;

  -- sq-several-roles: someone who is a student here too takes their courses as
  -- one; while they use another role (staff, parent) they are not in the course
  -- (the API's learnerIdOf). several-roles.sql has the same function.
  if v_role not in ('student', 'teacher') and to_regclass('public.school_member_roles') is not null then
    if exists (select 1 from public.school_member_roles r where r.user_id = v_uid and r.school_id = v_school and r.role = 'student') then
      return false;
    end if;
  end if;

  if v_course is not null then
    if v_role = 'teacher' then
      return exists (select 1 from public.courses c where c.id = v_course and c.teacher_id = v_uid);
    end if;
    return exists (
      select 1 from public.course_enrollments e
      where e.course_id = v_course and e.student_id = v_uid and e.status = 'active'
    );
  end if;

  if v_role = 'teacher' then
    return exists (select 1 from public.courses c where c.program_id = v_program and c.teacher_id = v_uid);
  end if;
  return exists (
    select 1 from public.course_enrollments e
    join public.courses c on c.id = e.course_id
    where c.program_id = v_program and e.student_id = v_uid and e.status = 'active'
  );
end;
$$;

-- RLS policies call these as the signed-in user; nobody else needs them.
revoke execute on function public.is_channel_member(uuid) from public, anon;
revoke execute on function public.can_view_forum_topic(uuid) from public, anon;
grant execute on function public.is_channel_member(uuid) to authenticated, service_role;
grant execute on function public.can_view_forum_topic(uuid) to authenticated, service_role;
