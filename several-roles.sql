-- =============================================================
-- SolomonQuest: several roles in one school (owner's request, 2026-12-30)
--
-- One person can be a student AND help as staff, or teach AND study. Until now
-- a membership had one role, so a second one replaced the first.
--
--   school_member_roles        every role a person HOLDS in a school
--   school_memberships.role    the one they are USING there (their own choice,
--                              from the role switcher)
--   profiles.role              the same, for the school they are working in
--
-- Everything the app and the database allow someone still comes from the one
-- role they are using. So an admin who is using their student role has none of
-- an admin's powers, and the other way round: nothing carries over.
--
--   school_member_privileges   what was chosen for ONE person in ONE role, where
--                              it differs from the school's Role Permissions
--
-- Run in the Supabase SQL editor BEFORE deploying the new version. Safe to run
-- more than once. The version that is live now keeps working after it.
-- =============================================================

-- ─── 1. Roles held ──────────────────────────────────────────────────────────
create table if not exists public.school_member_roles (
  user_id    uuid not null,
  school_id  uuid not null,
  role       text not null check (role in ('admin', 'teacher', 'staff', 'student', 'parent')),
  created_at timestamptz not null default now(),
  primary key (user_id, school_id, role),
  -- To the membership only (no key to profiles or schools: PostgREST would see
  -- a second way between those tables and refuse the reads that join them).
  constraint school_member_roles_member_fkey
    foreign key (user_id, school_id) references public.school_memberships (user_id, school_id) on delete cascade
);
create index if not exists school_member_roles_school_role_idx on public.school_member_roles (school_id, role);
alter table public.school_member_roles enable row level security;
revoke all on table public.school_member_roles from anon, authenticated;
grant select, insert, update, delete on table public.school_member_roles to service_role;

-- A membership comes: its role is held. Its role changes: a role they hold
-- already is only a switch (nothing is lost, nothing is gained); any other is
-- the old one replaced, as it always was.
create or replace function public.sq_member_roles_follow()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' then
    if new.role is not distinct from old.role then
      return null;
    end if;
    if exists (select 1 from public.school_member_roles r where r.user_id = new.user_id and r.school_id = new.school_id and r.role = new.role) then
      return null;
    end if;
    delete from public.school_member_roles r where r.user_id = new.user_id and r.school_id = new.school_id and r.role = old.role;
  end if;
  insert into public.school_member_roles (user_id, school_id, role, created_at)
  values (new.user_id, new.school_id, new.role, case when tg_op = 'INSERT' then coalesce(new.created_at, now()) else now() end)
  on conflict do nothing;
  return null;
end;
$$;
drop trigger if exists sq_member_roles_follow on public.school_memberships;
create trigger sq_member_roles_follow
  after insert or update of role on public.school_memberships
  for each row execute function public.sq_member_roles_follow();
revoke execute on function public.sq_member_roles_follow() from public, anon, authenticated;

-- Everyone who has a role today holds it, since they joined: a school that
-- comes back without its owner is given to its longest-standing admin.
insert into public.school_member_roles (user_id, school_id, role, created_at)
select m.user_id, m.school_id, m.role, coalesce(m.created_at, now()) from public.school_memberships m
where m.role in ('admin', 'teacher', 'staff', 'student', 'parent')
on conflict do nothing;

-- ─── 2. Privileges chosen for one person, per role ──────────────────────────
-- They belong to the role: it ends, they end with it.
create table if not exists public.school_member_privileges (
  user_id    uuid not null,
  school_id  uuid not null,
  role       text not null check (role in ('teacher', 'staff', 'student', 'parent')),
  feature    text not null check (length(feature) between 1 and 60),
  is_enabled boolean not null,
  created_at timestamptz not null default now(),
  primary key (user_id, school_id, role, feature),
  constraint school_member_privileges_role_fkey
    foreign key (user_id, school_id, role) references public.school_member_roles (user_id, school_id, role) on delete cascade
);
create index if not exists school_member_privileges_school_idx on public.school_member_privileges (school_id);
alter table public.school_member_privileges enable row level security;
revoke all on table public.school_member_privileges from anon, authenticated;
grant select, insert, update, delete on table public.school_member_privileges to service_role;

-- ─── 3. A role is given or taken ────────────────────────────────────────────
-- Views of the person (and views they opened) end, like on any other change of
-- what the account can reach; the owner's powers end with the admin role; the
-- letter of the member number follows. Not when the whole membership goes: its
-- own triggers do that.
create or replace function public.sq_member_role_changed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := case when tg_op = 'DELETE' then old.user_id else new.user_id end;
  v_school uuid := case when tg_op = 'DELETE' then old.school_id else new.school_id end;
begin
  if not exists (select 1 from public.school_memberships m where m.user_id = v_user and m.school_id = v_school) then
    return null;
  end if;
  if tg_op = 'DELETE' and old.role = 'admin' and to_regclass('public.school_owner_power_grants') is not null then
    delete from public.school_owner_power_grants g where g.user_id = v_user and g.school_id = v_school;
  end if;
  if to_regprocedure('public.sq_end_views(uuid, uuid, boolean)') is not null then
    perform public.sq_end_views(p_by => v_user);
    perform public.sq_end_views(p_of => v_user);
  end if;
  if to_regprocedure('public.sq_assign_member_number(uuid, uuid, text)') is not null
     and exists (select 1 from public.school_member_roles r where r.user_id = v_user and r.school_id = v_school) then
    perform public.sq_assign_member_number(v_user, v_school, null);
  end if;
  return null;
end;
$$;
drop trigger if exists sq_member_role_changed on public.school_member_roles;
create trigger sq_member_role_changed
  after insert or delete on public.school_member_roles
  for each row execute function public.sq_member_role_changed();
revoke execute on function public.sq_member_role_changed() from public, anon, authenticated;

-- ─── 4. Use another role (the person themself) ──────────────────────────────
-- Only one they hold, only in the school they are working in. Answers the role,
-- or null (nothing changed).
create or replace function public.sq_switch_role(p_user uuid, p_school uuid, p_role text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current record;
begin
  select role, school_id into v_current from public.profiles where id = p_user for update;
  if not found or coalesce(v_current.role, '') in ('super_admin', 'platform_supervisor')
     or v_current.school_id is distinct from p_school then
    return null;
  end if;
  perform 1 from public.school_memberships where user_id = p_user and school_id = p_school for update;
  if not found or not exists (
       select 1 from public.school_member_roles where user_id = p_user and school_id = p_school and role = p_role) then
    return null;
  end if;
  update public.school_memberships set role = p_role where user_id = p_user and school_id = p_school and role is distinct from p_role;
  update public.profiles set role = p_role where id = p_user and role is distinct from p_role;
  return p_role;
end;
$$;

-- ─── 5. Give a role without taking another ──────────────────────────────────
-- An invitation accepted, an application approved. p_use: they start using it
-- now (and work in this school). Answers 'added', 'held' (had it already), or
-- null (platform staff, or no such account).
create or replace function public.sq_add_member_role(p_user uuid, p_school uuid, p_role text, p_use boolean default false)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current record;
  v_held boolean;
begin
  if p_role is null or p_role not in ('admin', 'teacher', 'staff', 'student', 'parent') then
    raise exception 'sq_add_member_role: "%" is not a school role', p_role;
  end if;
  select role, school_id into v_current from public.profiles where id = p_user for update;
  if not found or coalesce(v_current.role, '') in ('super_admin', 'platform_supervisor') then
    return null;
  end if;
  -- Working here without a membership row (older data): what they are now is
  -- one of their roles too, or the new one took its place.
  if v_current.school_id = p_school and v_current.role in ('admin', 'teacher', 'staff', 'student', 'parent') then
    insert into public.school_memberships (user_id, school_id, role) values (p_user, p_school, v_current.role)
    on conflict (user_id, school_id) do nothing;
  end if;
  v_held := exists (select 1 from public.school_member_roles where user_id = p_user and school_id = p_school and role = p_role);
  insert into public.school_memberships (user_id, school_id, role) values (p_user, p_school, p_role)
  on conflict (user_id, school_id) do nothing;
  insert into public.school_member_roles (user_id, school_id, role) values (p_user, p_school, p_role)
  on conflict do nothing;
  if not v_held then
    -- Test Mode was given to an account with one role: it does not follow them into another.
    begin
      update public.profiles set test_mode_enabled = false, test_mode_admin_access = false
       where id = p_user and (test_mode_enabled or test_mode_admin_access)
         and (select count(*) from public.school_member_roles where user_id = p_user and school_id = p_school) > 1;
    exception when undefined_column then null;
    end;
  end if;
  if coalesce(p_use, false) then
    update public.school_memberships set role = p_role where user_id = p_user and school_id = p_school and role is distinct from p_role;
    update public.profiles set school_id = p_school, role = p_role
     where id = p_user and (school_id is distinct from p_school or role is distinct from p_role);
  end if;
  return case when v_held then 'held' else 'added' end;
end;
$$;

-- ─── 6. Everything someone is in a school, in one step ──────────────────────
-- The roles, what was chosen for each (p_privileges: {"teacher": {"chat": false}},
-- a role not named keeps its own) and, for an admin, the owner's powers
-- (p_powers, null = as they are). All of it or nothing.
-- p_expected: the roles the person choosing was shown (null: not checked); when
-- they are no longer that, nothing changes and the answer says 'changed'.
-- What a role gave ends with it: a teacher's courses, a student's enrolments
-- (their grades and work stay), a parent's children, Test Mode, and open
-- invitations to someone who lost a role.
create or replace function public.sq_set_member_roles(
  p_user uuid, p_school uuid, p_roles text[], p_expected text[] default null,
  p_privileges jsonb default null, p_powers text[] default null, p_by uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current record;
  v_using text;
  v_before text[];
  v_roles text[];
  v_removed text[];
  v_added text[];
  v_role text;
begin
  select array_agg(distinct x order by x) into v_roles from unnest(p_roles) as x;
  if v_roles is null or not v_roles <@ array['admin', 'teacher', 'staff', 'student', 'parent'] then
    raise exception 'sq_set_member_roles: at least one school role is required';
  end if;
  select role, school_id into v_current from public.profiles where id = p_user for update;
  if not found or coalesce(v_current.role, '') in ('super_admin', 'platform_supervisor') then
    return jsonb_build_object('result', 'not_member');
  end if;
  select role into v_using from public.school_memberships where user_id = p_user and school_id = p_school for update;
  if not found then
    return jsonb_build_object('result', 'not_member');
  end if;
  select coalesce(array_agg(role order by role), '{}') into v_before from public.school_member_roles where user_id = p_user and school_id = p_school;
  if p_expected is not null and (select coalesce(array_agg(distinct x order by x), '{}') from unnest(p_expected) as x) <> v_before then
    return jsonb_build_object('result', 'changed', 'roles', to_jsonb(v_before));
  end if;
  if not 'admin' = any (v_roles)
     and exists (select 1 from public.schools where id = p_school and owner_id = p_user and deleted_at is null) then
    raise exception 'owns_school';
  end if;
  v_removed := array(select unnest(v_before) except select unnest(v_roles));
  v_added := array(select unnest(v_roles) except select unnest(v_before));

  -- Staff can be given a course to teach too: it ends with that role as well.
  if v_removed && array['admin', 'teacher', 'staff'] and not v_roles && array['admin', 'teacher'] then
    update public.courses set teacher_id = null where school_id = p_school and teacher_id = p_user;
  end if;
  -- Staff may take courses too: their enrolments stay, until neither role is left.
  if v_removed && array['student', 'staff'] and not v_roles && array['student', 'staff'] then
    update public.course_enrollments e set status = 'dropped'
      from public.courses c
     where c.id = e.course_id and c.school_id = p_school and e.student_id = p_user and e.status = 'active';
    delete from public.chat_channel_members m using public.chat_channels c
     where c.id = m.channel_id and c.school_id = p_school and c.type = 'program' and m.user_id = p_user;
  end if;

  insert into public.school_member_roles (user_id, school_id, role)
  select p_user, p_school, x from unnest(v_added) as x
  on conflict do nothing;
  -- The one they are using is taken away: the first of the others.
  if not v_using = any (v_roles) then
    select x into v_using from unnest(v_roles) as x
     order by array_position(array['admin', 'teacher', 'staff', 'student', 'parent'], x) limit 1;
    update public.school_memberships set role = v_using where user_id = p_user and school_id = p_school;
  end if;
  update public.profiles set role = v_using where id = p_user and school_id = p_school and role is distinct from v_using;
  delete from public.school_member_roles where user_id = p_user and school_id = p_school and not role = any (v_roles);

  if cardinality(v_removed) > 0 or cardinality(v_added) > 0 then
    begin
      update public.profiles set test_mode_enabled = false, test_mode_admin_access = false
       where id = p_user and (test_mode_enabled or test_mode_admin_access);
    exception when undefined_column then null;
    end;
  end if;

  -- sq-ends-with-the-role: a parent's children (not one who also studies in
  -- another school the parent belongs to), and open invitations that would give
  -- a role just taken back. In here, so neither can be left behind half-way.
  if not 'parent' = any (v_roles) then
    delete from public.parent_student_links l
     where l.parent_id = p_user
       and (exists (select 1 from public.school_memberships m where m.user_id = l.student_id and m.school_id = p_school)
            or exists (select 1 from public.profiles p where p.id = l.student_id and p.school_id = p_school))
       and not exists (
         select 1 from public.school_memberships mine
          where mine.user_id = p_user and mine.school_id <> p_school
            and (exists (select 1 from public.school_memberships m where m.user_id = l.student_id and m.school_id = mine.school_id)
                 or exists (select 1 from public.profiles p where p.id = l.student_id and p.school_id = mine.school_id)));
  end if;
  if cardinality(v_removed) > 0 then
    update public.invitations i set expires_at = now()
      from public.profiles p
     where p.id = p_user and i.email = lower(trim(p.email)) and i.school_id = p_school and i.status = 'pending' and i.expires_at > now();
  end if;

  if p_privileges is not null then
    for v_role in select jsonb_object_keys(p_privileges) loop
      if not v_role = any (v_roles) then
        raise exception 'sq_set_member_roles: privileges for a role that is not given';
      end if;
      delete from public.school_member_privileges where user_id = p_user and school_id = p_school and role = v_role;
      insert into public.school_member_privileges (user_id, school_id, role, feature, is_enabled)
      select p_user, p_school, v_role, k.key, (k.value)::text::boolean from jsonb_each(p_privileges -> v_role) as k;
    end loop;
  end if;

  if p_powers is not null then
    if cardinality(p_powers) > 0 and not 'admin' = any (v_roles) then
      raise exception 'sq_set_member_roles: owner powers without the admin role';
    end if;
    delete from public.school_owner_power_grants where school_id = p_school and user_id = p_user and not power = any (p_powers);
    insert into public.school_owner_power_grants (school_id, user_id, power, granted_by)
    select p_school, p_user, x, p_by from unnest(p_powers) as x
    on conflict (school_id, user_id, power) do nothing;
  end if;

  return jsonb_build_object('result', 'ok', 'before', to_jsonb(v_before), 'roles', to_jsonb(v_roles),
                            'added', to_jsonb(v_added), 'removed', to_jsonb(v_removed), 'using', v_using, 'ended', true);
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.sq_switch_role(uuid, uuid, text)',
    'public.sq_add_member_role(uuid, uuid, text, boolean)',
    'public.sq_set_member_roles(uuid, uuid, text[], text[], jsonb, text[], uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end $$;

-- ─── 7. What asked for "the" role of a person ───────────────────────────────
-- The same text as in the files these functions come from (owner-powers.sql,
-- member-numbers.sql, ownership-transfer.sql, membership-lifecycle.sql,
-- live-door-switches.sql, school-memberships.sql, platform-analytics.sql).

create or replace function public.sq_owner_power_grant_check()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- The membership row is locked first: a role being taken away at the same
  -- moment waits, or is seen here. Admin among the roles they HOLD here
  -- (several-roles.sql), whichever one they are using.
  perform 1 from public.school_memberships m
   where m.user_id = new.user_id and m.school_id = new.school_id
     for update;
  if not exists (select 1 from public.school_member_roles r
                  where r.user_id = new.user_id and r.school_id = new.school_id and r.role = 'admin') then
    raise exception 'owner power grant: the person is not an admin of this school' using errcode = '23514';
  end if;
  if exists (select 1 from public.profiles p where p.id = new.user_id and coalesce(p.is_suspended, false)) then
    raise exception 'owner power grant: the account is suspended' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function public.sq_owner_power_grants_end_member()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- Using another of their roles is not a demotion (several-roles.sql).
  if tg_op = 'DELETE' or (new.role is distinct from 'admin' and not exists (
       select 1 from public.school_member_roles r
        where r.user_id = old.user_id and r.school_id = old.school_id and r.role = 'admin')) then
    delete from public.school_owner_power_grants g
    where g.user_id = old.user_id and g.school_id = old.school_id;
  end if;
  return null;
end;
$$;

create or replace function public.sq_assign_member_number(p_user_id uuid, p_school_id uuid, p_role text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current text;
  v_wanted text;
  v_code text;
  v_candidate text;
  v_role text;
  v_held text[];
begin
  if p_user_id is null or p_school_id is null then
    return null;
  end if;
  -- Someone with several roles here (several-roles.sql) keeps ONE number. A
  -- second role leaves it as it is (it is on their transcripts), and so does
  -- switching: its letter changes only once they no longer hold a role it
  -- stands for, to that of the first of these they do.
  -- (Asked only when the table is there: this file may run before that one.)
  if to_regclass('public.school_member_roles') is not null then
    select array_agg(r.role::text order by array_position(array['teacher', 'staff', 'admin', 'student', 'parent'], r.role::text)) into v_held
      from public.school_member_roles r
     where r.user_id = p_user_id and r.school_id = p_school_id;
  end if;
  v_role := coalesce(v_held[1], p_role);
  for attempt in 1..25 loop
    select member_number into v_current
      from public.school_member_numbers
     where school_id = p_school_id and user_id = p_user_id;
    if found then
      if exists (select 1 from unnest(v_held) as h(role)
                  where public.sq_member_prefix(h.role) = upper(coalesce(substring(v_current from '^[TtSs]-'), ''))) then
        return v_current;
      end if;
      v_wanted := public.sq_member_prefix(v_role) || regexp_replace(v_current, '^[TtSs]-', '');
      if v_wanted is distinct from v_current then
        update public.school_member_numbers
           set member_number = v_wanted
         where school_id = p_school_id and user_id = p_user_id;
      end if;
      return v_wanted;
    end if;
    v_code := coalesce(v_code, public.sq_school_code(p_school_id));
    v_candidate := public.sq_member_prefix(v_role) || v_code || '-'
      || lpad((floor(random() * 100000000))::bigint::text, 8, '0');
    begin
      insert into public.school_member_numbers (school_id, user_id, member_number)
      values (p_school_id, p_user_id, v_candidate);
      return v_candidate;
    exception when unique_violation then
      -- Either this person got their number a moment ago (the loop then
      -- returns it) or someone else has these digits (draw again).
      null;
    end;
  end loop;
  raise exception 'could not assign a member number in school %', p_school_id;
end;
$$;

create or replace function public.sq_move_school_owner(p_school uuid, p_new_owner uuid)
returns void
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- Someone with several roles here gains admin and keeps them all; someone
  -- with one role is promoted, as before (several-roles.sql).
  if (select count(*) from public.school_member_roles r where r.user_id = p_new_owner and r.school_id = p_school) > 1 then
    insert into public.school_member_roles (user_id, school_id, role) values (p_new_owner, p_school, 'admin')
    on conflict do nothing;
  end if;
  insert into public.school_memberships (user_id, school_id, role)
  values (p_new_owner, p_school, 'admin')
  on conflict (user_id, school_id) do update set role = 'admin';
  update public.profiles set role = 'admin' where id = p_new_owner and school_id = p_school and role is distinct from 'admin';
  update public.schools set owner_id = p_new_owner where id = p_school;
  -- The code was for the previous owner's hand-over: spent (it stops working
  -- now; the version moves on so nothing verified against it still counts).
  update public.school_transfer_codes
     set spent_at = now(), version = version + 1
   where school_id = p_school;
end;
$$;

create or replace function public.sq_role_in_school(p_user uuid, p_school uuid)
returns text
language sql
stable
set search_path = public, pg_temp
as $$
  select coalesce(
    (select r.role from public.school_member_roles r where r.user_id = p_user and r.school_id = p_school
      order by array_position(array['admin', 'teacher', 'staff', 'student', 'parent'], r.role) limit 1),
    (select m.role from public.school_memberships m where m.user_id = p_user and m.school_id = p_school),
    (select p.role from public.profiles p where p.id = p_user and p.school_id = p_school)
  );
$$;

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
  -- "Their role is now X" means X and nothing else (several-roles.sql).
  delete from public.school_member_roles where user_id = p_user and school_id = p_school and role <> p_role;
  -- No role left to study with: their classes and program chats end, as in
  -- sq_set_member_roles (their work and grades stay).
  if p_role not in ('student', 'staff') then
    update public.course_enrollments e set status = 'dropped'
      from public.courses c
     where c.id = e.course_id and c.school_id = p_school and e.student_id = p_user and e.status = 'active';
    delete from public.chat_channel_members m using public.chat_channels c
     where c.id = m.channel_id and c.school_id = p_school and c.type = 'program' and m.user_id = p_user;
  end if;
  return coalesce(v_old, '');
end;
$$;

create or replace function public.role_feature_on(p_feature text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := public.current_user_role();
  v_school uuid := public.current_user_school_id();
  v_own boolean;
  v_school_row jsonb;
begin
  if v_role is null then
    -- Suspended by the platform, or by the school they are working in: the
    -- API refuses every request, and this door is shut too. An account that
    -- has no role yet keeps reading what is its own.
    return not exists (
      select 1 from public.profiles p
       where p.id = auth.uid()
         and (p.role is not null or coalesce(nullif(to_jsonb(p)->>'is_suspended', '')::boolean, false))
    );
  end if;
  if v_role = 'super_admin' or v_school is null then return true; end if;
  -- The platform's own switch for the school (console, Features: read via
  -- jsonb so this works before feature-flags.sql), and a school that is
  -- suspended or deleted: off for everyone in it, as in the API.
  select to_jsonb(s) into v_school_row from public.schools s where s.id = v_school;
  if v_school_row is not null and (
       v_school_row->'enabled_features'->>p_feature = 'false'
       or v_school_row->>'is_active' = 'false'
       or nullif(v_school_row->>'deleted_at', '') is not null
     ) then
    return false;
  end if;
  if v_role not in ('teacher', 'student', 'staff', 'parent') then return true; end if;
  -- What was chosen for this person in this role comes first (several-roles.sql).
  if to_regclass('public.school_member_privileges') is not null then
    select mp.is_enabled into v_own from public.school_member_privileges mp
     where mp.user_id = auth.uid() and mp.school_id = v_school and mp.role = v_role and mp.feature = p_feature;
    if v_own is not null then return v_own; end if;
  end if;
  return not exists (
    select 1 from public.role_permissions rp
     where rp.school_id = v_school and rp.role = v_role
       and rp.feature = p_feature and rp.is_enabled = false
  );
end;
$$;

create or replace function public.school_overview_counts(
  p_school_ids uuid[],
  p_month_start date,
  p_today date,
  p_online_since timestamptz
) returns table(
  school_id uuid,
  students bigint,
  teachers bigint,
  active_courses bigint,
  pending_applications bigint,
  new_enrolments bigint,
  online_now bigint
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  with ids as (select unnest(p_school_ids) as id),
  members as (
    -- Everyone who holds the role, whichever one they are using (several-roles.sql).
    select m.school_id as sid,
           count(*) filter (where m.role = 'student') as students,
           count(*) filter (where m.role = 'teacher') as teachers
    from public.school_member_roles m
    where m.school_id = any (p_school_ids)
    group by m.school_id
  ),
  courses as (
    select c.school_id as sid, count(*) as n
    from public.courses c
    where c.school_id = any (p_school_ids) and c.is_published
    group by c.school_id
  ),
  apps as (
    select a.school_id as sid, count(*) as n
    from public.student_applications a
    where a.school_id = any (p_school_ids)
      and a.status in ('submitted', 'received', 'under_review', 'finalizing')
    group by a.school_id
  ),
  enrol as (
    select c.school_id as sid, count(*) as n
    from public.course_enrollments e
    join public.courses c on c.id = e.course_id
    where c.school_id = any (p_school_ids) and e.enrolled_at >= p_month_start
    group by c.school_id
  ),
  online as (
    select p.school_id as sid, count(*) as n
    from public.profiles p
    where p.school_id = any (p_school_ids) and p.online_at >= p_online_since
    group by p.school_id
  )
  select ids.id,
         coalesce(members.students, 0)::bigint,
         coalesce(members.teachers, 0)::bigint,
         coalesce(courses.n, 0)::bigint,
         coalesce(apps.n, 0)::bigint,
         coalesce(enrol.n, 0)::bigint,
         coalesce(online.n, 0)::bigint
  from ids
  left join members on members.sid = ids.id
  left join courses on courses.sid = ids.id
  left join apps on apps.sid = ids.id
  left join enrol on enrol.sid = ids.id
  left join online on online.sid = ids.id;
end;
$$;

create or replace function public.platform_school_figures(
  p_school_ids uuid[],
  p_from date,
  p_to date,
  p_today date
) returns table(
  school_id uuid,
  people bigint,
  admins bigint,
  teachers bigint,
  staff bigint,
  students bigint,
  parents bigint,
  new_members bigint,
  active_people bigint,
  active_7d bigint,
  courses bigint,
  published_courses bigint,
  active_enrollments bigint,
  new_enrollments bigint,
  apps_submitted bigint,
  apps_approved bigint,
  apps_rejected bigint,
  apps_pending bigint,
  att_present bigint,
  att_late bigint,
  att_absent bigint,
  att_excused bigint
)
language sql
stable
set search_path = public, pg_temp
as $$
  with ids as (
    select distinct x as id from unnest(p_school_ids) as x
  ),
  members as (
    select m.school_id as sid,
           count(distinct m.user_id) as people, -- a person once, whatever roles they hold (several-roles.sql)
           count(*) filter (where m.role = 'admin') as admins,
           count(*) filter (where m.role = 'teacher') as teachers,
           count(*) filter (where m.role = 'staff') as staff,
           count(*) filter (where m.role = 'student') as students,
           count(*) filter (where m.role = 'parent') as parents,
           count(*) filter (where m.first_role and m.member_since >= p_from and m.member_since < p_to + 1) as new_members
    from (
      select r.user_id, r.school_id, r.role, sm.created_at as member_since,
             row_number() over (partition by r.user_id, r.school_id order by r.role) = 1 as first_role
        from public.school_member_roles r
        join public.school_memberships sm on sm.user_id = r.user_id and sm.school_id = r.school_id
       where r.school_id = any (p_school_ids)
    ) m
    where m.school_id = any (p_school_ids)
    group by grouping sets ((m.school_id), ())
  ),
  activity as (
    select d.school_id as sid,
           count(distinct d.user_id) filter (where d.day between p_from and p_to) as active_people,
           count(distinct d.user_id) filter (where d.day between p_today - 6 and p_today) as active_7d
    from public.user_activity_days d
    where d.school_id = any (p_school_ids)
      and (d.day between p_from and p_to or d.day between p_today - 6 and p_today)
    group by grouping sets ((d.school_id), ())
  ),
  live_courses as (
    select c.id, c.school_id, c.is_published
    from public.courses c
    left join public.programs pr on pr.id = c.program_id
    where c.school_id = any (p_school_ids)
      and pr.deleted_at is null
  ),
  course_counts as (
    select lc.school_id as sid,
           count(*) as courses,
           count(*) filter (where lc.is_published) as published_courses
    from live_courses lc
    group by grouping sets ((lc.school_id), ())
  ),
  enrol as (
    select lc.school_id as sid,
           count(*) filter (where e.status = 'active') as active_enrollments,
           count(*) filter (where e.enrolled_at >= p_from and e.enrolled_at < p_to + 1) as new_enrollments
    from public.course_enrollments e
    join live_courses lc on lc.id = e.course_id
    group by grouping sets ((lc.school_id), ())
  ),
  apps as (
    select a.school_id as sid,
           count(*) as apps_submitted,
           count(*) filter (where a.status = 'approved') as apps_approved,
           count(*) filter (where a.status = 'rejected') as apps_rejected,
           count(*) filter (where a.status in ('submitted', 'received', 'under_review', 'finalizing')) as apps_pending
    from public.student_applications a
    where a.school_id = any (p_school_ids)
      and a.created_at >= p_from and a.created_at < p_to + 1
    group by grouping sets ((a.school_id), ())
  ),
  att as (
    select lc.school_id as sid,
           count(*) filter (where t.status = 'present') as att_present,
           count(*) filter (where t.status = 'late') as att_late,
           count(*) filter (where t.status = 'absent') as att_absent,
           count(*) filter (where t.status = 'excused') as att_excused
    from public.attendance t
    join live_courses lc on lc.id = t.course_id
    where t.session_date between p_from and p_to
    group by grouping sets ((lc.school_id), ())
  ),
  keys as (
    select id from ids
    union all
    select null::uuid
  )
  select k.id,
         coalesce(m.people, 0)::bigint,
         coalesce(m.admins, 0)::bigint,
         coalesce(m.teachers, 0)::bigint,
         coalesce(m.staff, 0)::bigint,
         coalesce(m.students, 0)::bigint,
         coalesce(m.parents, 0)::bigint,
         coalesce(m.new_members, 0)::bigint,
         coalesce(a.active_people, 0)::bigint,
         coalesce(a.active_7d, 0)::bigint,
         coalesce(cc.courses, 0)::bigint,
         coalesce(cc.published_courses, 0)::bigint,
         coalesce(e.active_enrollments, 0)::bigint,
         coalesce(e.new_enrollments, 0)::bigint,
         coalesce(ap.apps_submitted, 0)::bigint,
         coalesce(ap.apps_approved, 0)::bigint,
         coalesce(ap.apps_rejected, 0)::bigint,
         coalesce(ap.apps_pending, 0)::bigint,
         coalesce(t.att_present, 0)::bigint,
         coalesce(t.att_late, 0)::bigint,
         coalesce(t.att_absent, 0)::bigint,
         coalesce(t.att_excused, 0)::bigint
  from keys k
  left join members m on m.sid is not distinct from k.id
  left join activity a on a.sid is not distinct from k.id
  left join course_counts cc on cc.sid is not distinct from k.id
  left join enrol e on e.sid is not distinct from k.id
  left join apps ap on ap.sid is not distinct from k.id
  left join att t on t.sid is not distinct from k.id;
$$;

-- ─── 8. Who was here, in which role ─────────────────────────────────────────
-- One line per person, school, ROLE and day (user-activity.sql): someone who
-- teaches in the morning and studies in the afternoon counts in both. Before,
-- the last role of the day took the whole day.
drop index if exists public.user_activity_days_user_school_day_key;
create unique index if not exists user_activity_days_user_school_role_day_key
  on public.user_activity_days (user_id, (coalesce(school_id, '00000000-0000-0000-0000-000000000000'::uuid)), (coalesce(role, '')), day);

create or replace function public.touch_user_activity(
  p_user_id uuid,
  p_school_id uuid,
  p_role text
) returns void
language sql
set search_path = public, pg_temp
as $$
  insert into public.user_activity_days (user_id, school_id, role, day, first_seen, last_seen)
  values (p_user_id, p_school_id, p_role, (now() at time zone 'utc')::date, now(), now())
  on conflict (user_id, (coalesce(school_id, '00000000-0000-0000-0000-000000000000'::uuid)), (coalesce(role, '')), day) do update
    set last_seen = greatest(public.user_activity_days.last_seen, excluded.last_seen);
$$;

create or replace function public.activity_people(
  p_school_id uuid, p_from date, p_to date,
  p_role text default null, p_search text default null,
  p_limit int default 50, p_offset int default 0
)
returns table(user_id uuid, role text, first_name text, last_name text, avatar_url text,
              days_active bigint, last_seen timestamptz, total_count bigint)
language plpgsql stable
set search_path = public, pg_temp
as $$
begin
  if to_regclass('public.school_memberships') is null then
    -- Before school-memberships.sql: one school per account.
    return query
    with agg as (
      select d.user_id, max(d.last_seen) as last_seen, count(distinct d.day)::bigint as days_active
      from public.user_activity_days d
      where d.school_id = p_school_id and d.day between p_from and p_to
        and (p_role is null or d.role = p_role)
      group by d.user_id
    ), joined as (
      select a.user_id, p.role, p.first_name, p.last_name, p.avatar_url, a.days_active, a.last_seen
      from agg a
      join public.profiles p on p.id = a.user_id and p.school_id = p_school_id
      where p_search is null or p_search = ''
         or (coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '') || ' ' || coalesce(p.email, '')) ilike '%' || p_search || '%'
    )
    select j.user_id, j.role, j.first_name, j.last_name, j.avatar_url, j.days_active, j.last_seen,
           count(*) over ()::bigint
    from joined j
    order by j.last_seen desc
    limit greatest(1, least(p_limit, 200)) offset greatest(0, p_offset);
    return;
  end if;

  return query
  -- One line per person AND role they were here in (several-roles.sql).
  with agg as (
    select d.user_id, d.role, max(d.last_seen) as last_seen, count(distinct d.day)::bigint as days_active
    from public.user_activity_days d
    where d.school_id = p_school_id and d.day between p_from and p_to
      and (p_role is null or d.role = p_role)
    group by d.user_id, d.role
  ), joined as (
    select a.user_id,
           coalesce(a.role, m.role, case when p.school_id = p_school_id then p.role end) as role,
           p.first_name, p.last_name, p.avatar_url, a.days_active, a.last_seen
    from agg a
    join public.profiles p on p.id = a.user_id
    left join public.school_memberships m on m.user_id = a.user_id and m.school_id = p_school_id
    where (m.user_id is not null or p.school_id = p_school_id)
      and coalesce(p.role, '') not in ('super_admin', 'platform_supervisor')
      and (p_search is null or p_search = ''
         or (coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '') || ' ' || coalesce(p.email, '')) ilike '%' || p_search || '%')
  )
  select j.user_id, j.role, j.first_name, j.last_name, j.avatar_url, j.days_active, j.last_seen,
         count(*) over ()::bigint
  from joined j
  order by j.last_seen desc
  limit greatest(1, least(p_limit, 200)) offset greatest(0, p_offset);
end;
$$;

-- People, not roles: each one once, per day and (day null) in the whole period.
create or replace function public.activity_totals(p_school_id uuid, p_from date, p_to date)
returns table(day date, users bigint)
language sql stable
set search_path = public, pg_temp
as $$
  select d.day, count(distinct d.user_id)::bigint
  from public.user_activity_days d
  where d.school_id = p_school_id and d.day between p_from and p_to
  group by grouping sets ((d.day), ());
$$;

revoke execute on function public.activity_totals(uuid, date, date) from public, anon, authenticated;
grant execute on function public.activity_totals(uuid, date, date) to service_role;
revoke execute on function public.touch_user_activity(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.activity_people(uuid, date, date, text, text, int, int) from public, anon, authenticated;
grant execute on function public.touch_user_activity(uuid, uuid, text) to service_role;
grant execute on function public.activity_people(uuid, date, date, text, text, int, int) to service_role;

-- ─── The live door to forum comments, for someone with several roles ────────
-- The same function as in rls-lockdown.sql and student-isolation.sql.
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

revoke execute on function public.can_view_forum_topic(uuid) from public, anon;
grant execute on function public.can_view_forum_topic(uuid) to authenticated, service_role;

-- ─── The live door to a program's chat, for someone with several roles ──────
-- The same function as in rls-lockdown.sql, launch-hardening.sql and student-isolation.sql.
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

revoke execute on function public.is_channel_member(uuid) from public, anon;
grant execute on function public.is_channel_member(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
