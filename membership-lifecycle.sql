-- membership-lifecycle.sql
-- Run in the Supabase SQL editor after school-memberships.sql (any time after
-- it; member-numbers.sql does not need to be run again). Safe to run more
-- than once.
--
-- ONE PERSON, SEVERAL SCHOOLS: SWITCHING AND ROLE CHANGES THAT CAN'T CROSS
-- =========================================================================
-- school_memberships holds the role a person has in each school.
-- profiles.school_id / profiles.role are the school they are working in right
-- now, and a trigger (sq_membership_from_profile) copies whatever is written
-- to the profile into that school's membership.
--
-- Two things were done in two steps by the API, so they could cross:
--
--   * Switching school read the membership's role, then wrote it to the
--     profile. A role change by the school's admin landing in between was
--     written back by the switch (the trigger copied the old role into the
--     membership): an admin demoted to teacher stayed an admin.
--   * Changing someone's role wrote profiles.role for "the school they are
--     working in". A switch landing in between made that the OTHER school:
--     Alpha's admin changed the person's role in Beta.
--
-- Now each is one statement in the database, with the person's profile row
-- locked first (so the two can never interleave for the same person):
--
--   sq_set_active_school(user, school)        the membership's role, read and
--                                             written to the profile together
--   sq_set_member_role(user, school, role)    the role in THAT school only:
--                                             its membership, and the profile
--                                             only while they work there
--   sq_remove_membership(user, school)        removal, in the same lock order
--   sq_purge_member(user, school)             a school deletes the account of
--                                             someone who is ONLY theirs: the
--                                             check and the purge in one step
--
-- Also here (the same function is in school-memberships.sql, so re-running
-- that file keeps it):
--
--   sq_membership_removed()   when someone loses the school they are working
--     in, they are moved to an OPEN school of theirs first (before, simply the
--     first by name, which could be a suspended one: locked out although they
--     belong to a school that is open). And Test Mode is taken off: it sits on
--     the account but is granted by one school, so a membership that goes
--     away with a deleted school must not leave it switched on for the school
--     they still belong to (the API already did this when an admin removed
--     them; a school purge did not).
--
--   chat_channels.school_default   one "General" chat channel per school
--     (section 4): people joining at the same moment each made one.
--
--   school_deletion_requests       one open request per school (section 5).

-- ─── 1. Switch the active school ────────────────────────────────────────────
-- Returns the role the person has there, or null when they are not a member
-- (or are platform staff, who belong to no school): nothing is changed then.
create or replace function public.sq_set_active_school(p_user uuid, p_school uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current record;
  v_role text;
begin
  if p_user is null or p_school is null then
    return null;
  end if;
  -- The profile row first, always: every writer of a person's active school
  -- and role queues here, in the same order as the profile trigger.
  select role, school_id into v_current from public.profiles where id = p_user for update;
  if not found or coalesce(v_current.role, '') in ('super_admin', 'platform_supervisor') then
    return null;
  end if;
  select role into v_role from public.school_memberships
   where user_id = p_user and school_id = p_school
     for update;
  if not found then
    return null;
  end if;
  update public.profiles
     set school_id = p_school, role = v_role
   where id = p_user
     and (school_id is distinct from p_school or role is distinct from v_role);
  return v_role;
end;
$$;

-- ─── 2. Change a role in one school ─────────────────────────────────────────
-- Returns the role they had there before ('' when they had none recorded), or
-- null when they are not a member of that school (or are platform staff):
-- nothing is changed then. Their role in any other school is never touched.
-- p_allow_owner: only the platform console's super admin may take a live
-- school's owner off admin. For everyone else the API checks ownership first,
-- and it is checked again here, under the lock: someone who became the owner
-- in between (a transfer accepted at that moment) is not demoted.
drop function if exists public.sq_set_member_role(uuid, uuid, text);
create or replace function public.sq_set_member_role(p_user uuid, p_school uuid, p_role text, p_allow_owner boolean default false)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current record;
  v_old text;
  v_member boolean;
begin
  if p_user is null or p_school is null then
    return null;
  end if;
  if p_role is null or p_role not in ('admin', 'teacher', 'staff', 'student', 'parent') then
    raise exception 'sq_set_member_role: "%" is not a school role', p_role;
  end if;
  select role, school_id into v_current from public.profiles where id = p_user for update;
  if not found or coalesce(v_current.role, '') in ('super_admin', 'platform_supervisor') then
    return null;
  end if;
  if p_role <> 'admin' and not coalesce(p_allow_owner, false)
     and exists (select 1 from public.schools where id = p_school and owner_id = p_user and deleted_at is null) then
    raise exception 'owns_school';
  end if;
  select role into v_old from public.school_memberships
   where user_id = p_user and school_id = p_school
     for update;
  v_member := found;
  -- Only for someone with one role: a second one given a moment ago would be
  -- taken away with nobody having seen it (sq_set_member_roles sets them all).
  if (select count(*) from public.school_member_roles where user_id = p_user and school_id = p_school) > 1 then
    raise exception 'several_roles';
  end if;
  if not v_member then
    -- Working here without a membership row (older data): the profile counts.
    if v_current.school_id is distinct from p_school then
      return null;
    end if;
    v_old := v_current.role;
    insert into public.school_memberships (user_id, school_id, role)
    values (p_user, p_school, p_role)
    on conflict (user_id, school_id) do update set role = excluded.role;
  elsif v_old is distinct from p_role then
    update public.school_memberships set role = p_role
     where user_id = p_user and school_id = p_school;
  end if;
  -- Their active role too, only while this is the school they are working in.
  update public.profiles set role = p_role
   where id = p_user and school_id = p_school and role is distinct from p_role;
  -- Neither a student nor staff any more: their classes end, as in
  -- sq_set_member_roles (their grades and work stay).
  if p_role not in ('student', 'staff') and v_old is distinct from p_role then
    update public.course_enrollments e set status = 'dropped'
      from public.courses c
     where c.id = e.course_id and c.school_id = p_school and e.student_id = p_user and e.status = 'active';
    delete from public.chat_channel_members m using public.chat_channels c
     where c.id = m.channel_id and c.school_id = p_school and c.type = 'program' and m.user_id = p_user;
  end if;
  -- "Their role is now X" means X and nothing else (several-roles.sql).
  delete from public.school_member_roles where user_id = p_user and school_id = p_school and role <> p_role;
  return coalesce(v_old, '');
end;
$$;

-- ─── 2b. Remove someone from one school ─────────────────────────────────────
-- The person's profile row is locked first, like the two functions above, so
-- a removal and the person's own switch into that school at the same moment
-- queue instead of blocking each other (a plain delete locks the membership,
-- then its trigger wants the profile: the opposite order, a deadlock).
-- Returns true when a membership was removed.
create or replace function public.sq_remove_membership(p_user uuid, p_school uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_user is null or p_school is null then
    return false;
  end if;
  perform 1 from public.profiles where id = p_user for update;
  -- Again under the lock: the owner of a live school is never removed from it.
  if exists (select 1 from public.schools where id = p_school and owner_id = p_user and deleted_at is null) then
    raise exception 'owns_school';
  end if;
  delete from public.school_memberships where user_id = p_user and school_id = p_school;
  return found;
end;
$$;

-- ─── 2c. A school deletes one of its people for good ────────────────────────
-- A school's admin may delete the ACCOUNT of someone who belongs to that
-- school only. The API checked "belongs to no other school" and then purged,
-- two steps: someone taken in by a second school between them (an invitation
-- accepted, an application approved) was deleted for good, with what the
-- second school had just given them. Here the check and the purge are one
-- step: the profile row is locked first (a membership being added waits on
-- it), and the purge only runs for someone who belongs to p_school alone.
-- Returns {"elsewhere": true} when they belong to another school (nothing is
-- deleted; the API then removes them from this school only), {"gone": true}
-- when the account no longer exists, else what purge_user returns.
-- Which school a row of p_table belongs to, as SQL over the alias "t": its own
-- school_id, or its course's, assignment's, quiz's, lesson's, topic's,
-- channel's or application's (up to three steps). Null when it has none.
create or replace function public.sq_row_school_sql(p_table regclass, p_alias text default 't', p_depth integer default 0)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  fk record;
  v_inner text;
begin
  if exists (select 1 from pg_attribute where attrelid = p_table and attname = 'school_id' and attnum > 0 and not attisdropped) then
    return format('%I.school_id', p_alias);
  end if;
  if p_depth >= 3 then
    return null;
  end if;
  for fk in
    select c.confrelid::regclass as parent, a.attname as col, pa.attname as parent_col
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    join pg_attribute pa on pa.attrelid = c.confrelid and pa.attnum = c.confkey[1]
    join pg_namespace n on n.oid = (select relnamespace from pg_class where oid = c.confrelid)
    where c.contype = 'f' and c.conrelid = p_table and array_length(c.conkey, 1) = 1
      and n.nspname = 'public'
      and c.confrelid not in ('public.profiles'::regclass, p_table)
    -- The nearest owner first: the course, then what hangs from a course.
    order by case c.confrelid::regclass::text
               when 'courses' then 1 when 'assignments' then 2 when 'quizzes' then 3 when 'course_lessons' then 4
               when 'forum_topics' then 5 when 'chat_channels' then 6 when 'student_applications' then 7 else 9 end,
             a.attname
  loop
    v_inner := public.sq_row_school_sql(fk.parent, 'p' || p_depth, p_depth + 1);
    if v_inner is not null then
      return format('(select %s from %s %I where %I.%I = %I.%I)', v_inner, fk.parent, 'p' || p_depth, 'p' || p_depth, fk.parent_col, p_alias, fk.col);
    end if;
  end loop;
  return null;
end;
$$;

-- Every link from a table to a person, and what it means when a school
-- deletes that person for good (sq_purge_member_catalog):
--   holds    a row another school may hold (their enrolment, work, grades,
--            money, messages, a course they teach): checked, by the row's school
--   family   parent_student_links: a child who belongs to another school
--   cleared  the row stays and only "done by" is emptied (purge-tools.sql)
--   ignored  the person's own or the platform's (memberships, notifications,
--            presence, activity, preferences, notes, reactions)
--   UNKNOWN  a new table nobody classified: tests and verify-migrations fail
create or replace function public.sq_person_links()
returns table (tbl text, col text, kind text, school_sql text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select x.tbl, x.col,
         case
           when x.tbl = any (array[
             'profiles', 'school_memberships', 'school_member_numbers', 'school_owner_power_grants',
             'notifications', 'school_presence', 'user_activity_days', 'usage_events',
             'agent_conversations', 'application_email_codes', 'notes', 'note_shares',
             'platform_supervisor_permissions', 'platform_view_sessions', 'platform_audit_log', 'platform_settings',
             'school_creation_requests', 'chat_message_reactions', 'chat_message_edits', 'chat_channel_members',
             'forum_reactions', 'forum_mentions', 'school_change_log', 'course_audit_log', 'school_archive',
             'school_deletion_requests', 'school_ownership_transfers', 'question_bank_questions', 'help_sessions']) then 'ignored'
           when x.tbl = 'parent_student_links' then 'family'
           when not x.not_null and x.col <> 'teacher_id'
                and (x.col ~ '_by$' or x.col in ('owner_id', 'actor_id', 'admin_id', 'reviewer_id', 'approver_id')) then 'cleared'
           when x.school_sql is not null then 'holds'
           else 'UNKNOWN'
         end,
         x.school_sql
  from (
    select c.conrelid::regclass::text as tbl, a.attname::text as col, a.attnotnull as not_null,
           public.sq_row_school_sql(c.conrelid, 't', 0) as school_sql
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    join pg_class r on r.oid = c.conrelid
    join pg_namespace n on n.oid = r.relnamespace
    where c.contype = 'f' and c.confrelid = 'public.profiles'::regclass
      and array_length(c.conkey, 1) = 1 and n.nspname = 'public'
  ) x;
$$;

-- The first thing ANOTHER school holds of this person, or null.
create or replace function public.sq_held_by_other_school(p_user uuid, p_school uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  l record;
  v_found boolean;
begin
  for l in select * from public.sq_person_links() where kind = 'holds' order by tbl, col loop
    execute format('select exists (select 1 from public.%I t where t.%I = $1 and %s is distinct from $2 and %s is not null)',
                   l.tbl, l.col, l.school_sql, l.school_sql)
      into v_found using p_user, p_school;
    if v_found then
      return l.tbl;
    end if;
  end loop;
  -- A parent whose child belongs to another school is that family's contact there.
  if exists (
    select 1 from public.parent_student_links k
    join public.school_memberships m on m.user_id = k.student_id
    where k.parent_id = p_user and m.school_id <> p_school
  ) then
    return 'parent_student_links';
  end if;
  return null;
end;
$$;

create or replace function public.sq_purge_member(p_user uuid, p_school uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_school uuid;
  v_held text;
begin
  if p_user is null or p_school is null then
    raise exception 'sq_purge_member: a user and a school are required';
  end if;
  select school_id into v_school from public.profiles where id = p_user for update;
  if not found then
    return jsonb_build_object('gone', true);
  end if;
  if v_school is distinct from p_school
     or exists (select 1 from public.school_memberships where user_id = p_user and school_id <> p_school) then
    return jsonb_build_object('elsewhere', true);
  end if;
  -- Not a member anywhere else, but ANOTHER school still holds records of
  -- theirs (sq_purge_member_other_schools): an application or a request
  -- waiting there, a sponsorship, the books, grades, work, attendance and
  -- certificates of a former student, a course they teach, a child. The list
  -- comes from the database's own foreign keys (sq_person_links), so a new
  -- table is covered the day it is created. purge_user would take those out
  -- of that school too, so this school only lets them go (as for a member of
  -- two schools).
  v_held := public.sq_held_by_other_school(p_user, p_school);
  if v_held is not null then
    return jsonb_build_object('elsewhere', true, 'records', v_held);
  end if;
  if exists (select 1 from public.schools where id = p_school and owner_id = p_user and deleted_at is null) then
    raise exception 'owns_school';
  end if;
  return public.purge_user(p_user);
end;
$$;

-- ─── 3. Losing a membership ─────────────────────────────────────────────────
-- (also in school-memberships.sql: keep the two the same)
create or replace function public.sq_membership_removed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_next record;
begin
  select m.school_id, m.role into v_next
  from public.school_memberships m
  join public.schools s on s.id = m.school_id
  where m.user_id = old.user_id
  -- An open school first, then a suspended one, then a deleted (archived) one.
  order by (s.deleted_at is null) desc, (coalesce(s.is_active, true)) desc, s.name, s.id
  limit 1;
  if found then
    update public.profiles
      set school_id = v_next.school_id, role = v_next.role
      where id = old.user_id
        and (school_id is null or school_id = old.school_id)
        and coalesce(role, '') not in ('super_admin', 'platform_supervisor');
  end if;
  -- Test Mode is granted by one school: it never outlives a membership.
  begin
    update public.profiles
       set test_mode_enabled = false, test_mode_admin_access = false
     where id = old.user_id
       and (test_mode_enabled or test_mode_admin_access);
  exception when undefined_column then
    null; -- test-mode-admin-access.sql not run: nothing to take off
  end;
  return null;
end;
$$;

drop trigger if exists sq_membership_removed on public.school_memberships;
create trigger sq_membership_removed
  after delete on public.school_memberships
  for each row execute function public.sq_membership_removed();

-- ─── 4. One "General" chat channel per school ───────────────────────────────
-- Everyone who joins a school is put in its General channel, made the first
-- time it is needed. It was "look for a public channel named General, else
-- insert one": people joining at the same moment each made one, and once a
-- school had two, every later join made another. The school's General is now
-- marked, and only one channel per school may carry the mark, so a second
-- insert collides and uses the first.
alter table public.chat_channels add column if not exists school_default boolean not null default false;

-- Existing schools: the oldest public "General" is the school's.
update public.chat_channels c
   set school_default = true
  from (
    select distinct on (school_id) id
      from public.chat_channels
     where type = 'public' and name = 'General' and school_id is not null
     order by school_id, created_at nulls first, id
  ) f
 where c.id = f.id
   and not exists (select 1 from public.chat_channels x where x.school_id = c.school_id and x.school_default);

-- Later duplicates the race left behind, when nothing was ever written or
-- called in them: removed. Ones with messages stay as ordinary channels.
do $$
begin
  delete from public.chat_channels d
   where d.type = 'public' and d.name = 'General' and not d.school_default and d.school_id is not null
     and exists (select 1 from public.chat_channels k where k.school_id = d.school_id and k.school_default)
     and not exists (select 1 from public.chat_messages m where m.channel_id = d.id)
     and (to_regclass('public.chat_calls') is null
          or not exists (select 1 from public.chat_calls cc where cc.channel_id = d.id));
exception when undefined_table then
  null;
end $$;

create unique index if not exists chat_channels_school_default_idx
  on public.chat_channels (school_id) where school_default;

-- ─── 5. One open deletion request per school ────────────────────────────────
-- A double click, two admins or a retry each filed another request (and
-- another notice to the platform team). Only one may wait at a time; earlier
-- duplicates are closed, keeping the oldest.
do $$
begin
  if to_regclass('public.school_deletion_requests') is null then
    return;
  end if;
  update public.school_deletion_requests d
     set status = 'rejected',
         review_notes = coalesce(d.review_notes, 'Duplicate of an earlier request (closed automatically)')
   where d.status = 'pending'
     and exists (
       select 1 from public.school_deletion_requests o
        where o.school_id = d.school_id and o.status = 'pending'
          and (o.created_at, o.id) < (d.created_at, d.id));
  create unique index if not exists school_deletion_requests_one_pending
    on public.school_deletion_requests (school_id) where status = 'pending';
end $$;

-- ─── 6. Grants ──────────────────────────────────────────────────────────────
revoke execute on function public.sq_set_active_school(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.sq_set_member_role(uuid, uuid, text, boolean) from public, anon, authenticated;
revoke execute on function public.sq_membership_removed() from public, anon, authenticated;
revoke execute on function public.sq_remove_membership(uuid, uuid) from public, anon, authenticated;
grant execute on function public.sq_remove_membership(uuid, uuid) to service_role;
revoke execute on function public.sq_purge_member(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.sq_row_school_sql(regclass, text, integer) from public, anon, authenticated;
revoke execute on function public.sq_person_links() from public, anon, authenticated;
revoke execute on function public.sq_held_by_other_school(uuid, uuid) from public, anon, authenticated;
grant execute on function public.sq_held_by_other_school(uuid, uuid) to service_role;
grant execute on function public.sq_purge_member(uuid, uuid) to service_role;
-- member-numbers.sql left its prefix helper open to the browser roles (a
-- harmless text function, but nothing here is for the browser to call).
do $$
begin
  if to_regprocedure('public.sq_member_prefix(text)') is not null then
    revoke execute on function public.sq_member_prefix(text) from public, anon, authenticated;
  end if;
end $$;
grant execute on function public.sq_set_active_school(uuid, uuid) to service_role;
grant execute on function public.sq_set_member_role(uuid, uuid, text, boolean) to service_role;
