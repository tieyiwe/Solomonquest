-- Run in the Supabase SQL editor.
--
-- Replaces the previous "sign up, then instantly create a school" flow with
-- a request/approval step: a prospective school owner submits their contact
-- info + suggested school name + reason, a super admin reviews it, and
-- approving is what actually creates the school (see POST
-- /school-requests/:id/approve in artifacts/api-server). This is also the
-- future hook point for payment-plan selection at approval time.

create table if not exists public.school_creation_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles(id) on delete cascade,
  requester_name text not null,
  requester_email text not null,
  requester_phone text,
  suggested_school_name text not null,
  reason text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  review_notes text,
  school_id uuid references public.schools(id),
  created_at timestamptz not null default now()
);

alter table public.school_creation_requests enable row level security;
drop policy if exists "school_creation_requests_all" on public.school_creation_requests;
create policy "school_creation_requests_all" on public.school_creation_requests for all using (true) with check (true);

create index if not exists school_creation_requests_requester_idx on public.school_creation_requests (requester_id);
create index if not exists school_creation_requests_status_idx on public.school_creation_requests (status, created_at desc);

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
