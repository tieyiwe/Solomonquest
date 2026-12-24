-- Run in the Supabase SQL editor.
--
-- Adds a parent/guardian role and the table linking a parent account to
-- their student(s). A parent can be linked to more than one student (e.g.
-- siblings at the same school), and a student can have more than one linked
-- parent — hence a join table rather than a single column either way.

-- The role list only ever grows. This block used to drop the check and put
-- back the list of its day (no 'platform_supervisor'): run again after
-- platform-supervisor.sql it failed halfway on a database with a supervisor,
-- leaving no check at all, or silently took the role away on one without.
do $$
declare
  ck record;
  has_parent boolean := false;
begin
  for ck in
    select conname, pg_get_constraintdef(oid) as def
    from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%role%'
      and pg_get_constraintdef(oid) like '%super_admin%'
  loop
    if ck.def like '%parent%' then
      has_parent := true;
    else
      execute format('alter table public.profiles drop constraint %I', ck.conname);
    end if;
  end loop;
  if not has_parent then
    alter table public.profiles
      add constraint profiles_role_check
      check (role in ('super_admin', 'platform_supervisor', 'admin', 'teacher', 'staff', 'student', 'parent'));
  end if;
end $$;

create table if not exists public.parent_student_links (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid not null references public.profiles(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (parent_id, student_id)
);

alter table public.parent_student_links enable row level security;
drop policy if exists "parent_student_links_all" on public.parent_student_links;
create policy "parent_student_links_all" on public.parent_student_links for all using (true) with check (true);

create index if not exists parent_student_links_parent_idx on public.parent_student_links (parent_id);
create index if not exists parent_student_links_student_idx on public.parent_student_links (student_id);

-- Lets a parent invitation carry which student it should be linked to once
-- accepted (mirrors how a student invitation carries program_id).
alter table public.invitations
  add column if not exists student_id uuid references public.profiles(id) on delete set null;

do $$
declare
  ck_name text;
begin
  select conname into ck_name
  from pg_constraint
  where conrelid = 'public.invitations'::regclass
    and contype = 'c'
    and pg_get_constraintdef(oid) like '%role%in%';

  if ck_name is not null then
    execute format('alter table public.invitations drop constraint %I', ck_name);
  end if;
end $$;

alter table public.invitations
  add constraint invitations_role_check
  check (role in ('admin', 'teacher', 'staff', 'student', 'parent'));

-- Re-run guard. This file's policies date from before rls-lockdown.sql, which
-- replaces every one of them by narrow ones "to authenticated". Run again
-- afterwards, this file used to put the open ones back. Once the lockdown is
-- in place, whatever this file re-created is removed again here.
do $$
declare r record;
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'lockdown_profiles_select_own') then
    return;
  end if;
  for r in select tablename, policyname from pg_policies where schemaname = 'public' and roles = '{public}' loop
    execute format('drop policy if exists %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;
