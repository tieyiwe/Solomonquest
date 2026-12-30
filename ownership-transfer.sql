-- ownership-transfer.sql
-- Handing a school to a new owner safely (routes/ownership-transfer.ts).
--
-- Before: POST /schools/:id/transfer-ownership moved the school at once, on
-- the owner's session and the school's name typed again (no password, no
-- consent from the new owner, nothing the new owner had to know). Anyone
-- holding the owner's open session (a shared computer, a stolen token) could
-- hand the school, its payout details and every family's data to anyone.
--
-- Now:
--   * school_transfer_codes: one secret transfer code per school (XXXX-XXXX-XX),
--     stored ENCRYPTED by the API (AES-256-GCM, key in the TRANSFER_CODE_KEY
--     environment variable, bound to the school's id). The database never sees
--     the code itself. `version` goes up on every new code: an accept checks
--     the version it verified, so a code replaced a moment ago never counts.
--   * school_ownership_transfers: the owner starts a transfer to a current
--     admin or teacher of the school (password, confirmed email); it waits 72
--     hours for that person to accept with their own password and the code.
--     One pending transfer per school (partial unique index). Five wrong
--     codes cancel it.
--   * complete_ownership_transfer(): the accept, in one transaction with the
--     transfer, the school and the code row locked, so twenty accepts at
--     once, or an accept racing a cancel, a new code or another transfer,
--     complete exactly once. The code is marked spent (and its version moves
--     on): the API makes a new code straight after.
--   * transfer_wrong_code(): counts a wrong code under the row lock and
--     cancels the transfer at the limit.
--   * override_ownership_transfer(): a platform super admin's audited support
--     transfer (the owner can't be reached): the same move, any pending
--     transfer cancelled, the code spent.
--
-- RLS on, no policies, no grants for anon/authenticated: only the API's
-- service role reads or writes these (rls-lockdown.sql convention).
-- Safe to run twice. Run BEFORE member-numbers.sql (tests/realstack/order.txt).

-- ─── 1. Tables ──────────────────────────────────────────────────────────────
create table if not exists public.school_transfer_codes (
  school_id     uuid primary key references public.schools(id) on delete cascade,
  code_cipher   text not null check (length(code_cipher) between 20 and 400),
  version       integer not null default 1 check (version > 0),
  created_at    timestamptz not null default now(),
  created_by    uuid references public.profiles(id) on delete set null,
  revealed_at   timestamptz,
  -- Set when the code was used up by a completed transfer: it no longer
  -- works, and the API makes the next one (version + 1).
  spent_at      timestamptz
);
alter table public.school_transfer_codes add column if not exists spent_at timestamptz;

create table if not exists public.school_ownership_transfers (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.schools(id) on delete cascade,
  from_user_id    uuid references public.profiles(id) on delete set null,
  to_user_id      uuid not null references public.profiles(id) on delete cascade,
  started_by      uuid references public.profiles(id) on delete set null,
  status          text not null default 'pending'
                  check (status in ('pending', 'accepted', 'cancelled', 'expired')),
  cancel_reason   text check (cancel_reason is null or cancel_reason in
                  ('owner_cancelled', 'support_cancelled', 'too_many_wrong_codes', 'owner_changed', 'recipient_ineligible', 'replaced_by_support')),
  wrong_attempts  integer not null default 0 check (wrong_attempts between 0 and 100),
  expires_at      timestamptz not null,
  created_at      timestamptz not null default now(),
  decided_at      timestamptz,
  decided_by      uuid references public.profiles(id) on delete set null
);

-- One pending transfer per school.
create unique index if not exists school_ownership_transfers_one_pending
  on public.school_ownership_transfers (school_id) where status = 'pending';
create index if not exists school_ownership_transfers_to_user_idx
  on public.school_ownership_transfers (to_user_id, status);

alter table public.school_transfer_codes enable row level security;
alter table public.school_ownership_transfers enable row level security;
revoke all on public.school_transfer_codes from public, anon, authenticated;
revoke all on public.school_ownership_transfers from public, anon, authenticated;
grant select, insert, update, delete on public.school_transfer_codes to service_role;
grant select, insert, update, delete on public.school_ownership_transfers to service_role;

-- ─── 2. The move itself (shared by accept and the support override) ────────
-- The new owner holds admin rights in the school (promoted from teacher if
-- needed, in the membership and, when it is the school they're working in,
-- their active role); the previous owner keeps their own role (admin).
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

-- The person's role in this school: the highest of those they hold there
-- (several-roles.sql), else their active school's.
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

-- ─── 3. Accept ──────────────────────────────────────────────────────────────
-- p_code_version: the code version the API decrypted and compared. Answers
-- { ok, result, school_id, from_user_id, to_user_id }: result 'accepted', or
-- why not: not_found, not_recipient, not_pending (+ status), expired,
-- owner_changed, code_changed, recipient_ineligible.
create or replace function public.complete_ownership_transfer(p_transfer uuid, p_user uuid, p_code_version integer)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  t public.school_ownership_transfers%rowtype;
  v_owner uuid;
  v_version integer;
  v_role text;
begin
  select * into t from public.school_ownership_transfers where id = p_transfer for update;
  if not found then return jsonb_build_object('ok', false, 'result', 'not_found'); end if;
  if t.to_user_id <> p_user then return jsonb_build_object('ok', false, 'result', 'not_recipient'); end if;
  if t.status <> 'pending' then
    return jsonb_build_object('ok', false, 'result', 'not_pending', 'status', t.status, 'cancel_reason', t.cancel_reason);
  end if;
  if t.expires_at <= now() then
    update public.school_ownership_transfers set status = 'expired', decided_at = now() where id = t.id;
    return jsonb_build_object('ok', false, 'result', 'expired');
  end if;
  select owner_id into v_owner from public.schools where id = t.school_id and deleted_at is null for no key update;
  if not found or v_owner is distinct from t.from_user_id then
    update public.school_ownership_transfers
       set status = 'cancelled', cancel_reason = 'owner_changed', decided_at = now()
     where id = t.id;
    return jsonb_build_object('ok', false, 'result', 'owner_changed');
  end if;
  select version into v_version from public.school_transfer_codes
   where school_id = t.school_id and spent_at is null for update;
  if not found or v_version <> p_code_version then
    return jsonb_build_object('ok', false, 'result', 'code_changed');
  end if;
  -- The person's profile first, like membership-lifecycle.sql: a removal, a
  -- role change or a switch at the same moment queues (no deadlock), and the
  -- role read below can't change before the school is theirs.
  perform 1 from public.profiles where id = p_user for update;
  v_role := public.sq_role_in_school(p_user, t.school_id);
  if v_role is null or v_role not in ('admin', 'teacher') then
    update public.school_ownership_transfers
       set status = 'cancelled', cancel_reason = 'recipient_ineligible', decided_at = now()
     where id = t.id;
    return jsonb_build_object('ok', false, 'result', 'recipient_ineligible');
  end if;
  perform public.sq_move_school_owner(t.school_id, p_user);
  update public.school_ownership_transfers
     set status = 'accepted', decided_at = now(), decided_by = p_user
   where id = t.id;
  return jsonb_build_object('ok', true, 'result', 'accepted', 'school_id', t.school_id,
                            'from_user_id', t.from_user_id, 'to_user_id', t.to_user_id, 'previous_role', v_role);
end;
$$;

-- ─── 4. A wrong code ────────────────────────────────────────────────────────
-- Counted under the row lock: parallel guesses can't share one count. At
-- p_max the transfer is cancelled. Answers { counted, attempts, cancelled }.
create or replace function public.transfer_wrong_code(p_transfer uuid, p_user uuid, p_max integer)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  t public.school_ownership_transfers%rowtype;
  v_attempts integer;
begin
  select * into t from public.school_ownership_transfers where id = p_transfer for update;
  if not found or t.to_user_id <> p_user or t.status <> 'pending' then
    return jsonb_build_object('counted', false, 'attempts', coalesce(t.wrong_attempts, 0), 'cancelled', coalesce(t.status = 'cancelled', false));
  end if;
  v_attempts := t.wrong_attempts + 1;
  if v_attempts >= p_max then
    update public.school_ownership_transfers
       set wrong_attempts = v_attempts, status = 'cancelled', cancel_reason = 'too_many_wrong_codes', decided_at = now()
     where id = t.id;
    return jsonb_build_object('counted', true, 'attempts', v_attempts, 'cancelled', true);
  end if;
  update public.school_ownership_transfers set wrong_attempts = v_attempts where id = t.id;
  return jsonb_build_object('counted', true, 'attempts', v_attempts, 'cancelled', false);
end;
$$;

-- ─── 5. A super admin's support transfer ───────────────────────────────────
-- Answers { ok, result, from_user_id }: result 'transferred', or not_found,
-- already_owner, recipient_ineligible.
create or replace function public.override_ownership_transfer(p_school uuid, p_new_owner uuid, p_actor uuid)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_owner uuid;
  v_role text;
begin
  -- "no key": the recipient switching into this school at this moment holds their
  -- profile and needs the school's key; "for update" kept it from them (a deadlock).
  select owner_id into v_owner from public.schools where id = p_school and deleted_at is null for no key update;
  if not found then return jsonb_build_object('ok', false, 'result', 'not_found'); end if;
  if v_owner = p_new_owner then return jsonb_build_object('ok', false, 'result', 'already_owner'); end if;
  -- The person's profile first, like membership-lifecycle.sql: a removal, a
  -- role change or a switch at the same moment queues (no deadlock), and the
  -- role read below can't change before the school is theirs.
  perform 1 from public.profiles where id = p_new_owner for update;
  v_role := public.sq_role_in_school(p_new_owner, p_school);
  if v_role is null or v_role not in ('admin', 'teacher') then
    return jsonb_build_object('ok', false, 'result', 'recipient_ineligible');
  end if;
  -- Lock the code row too, so an accept in flight waits and then sees it gone.
  perform 1 from public.school_transfer_codes where school_id = p_school for update;
  update public.school_ownership_transfers
     set status = 'cancelled', cancel_reason = 'replaced_by_support', decided_at = now(), decided_by = p_actor
   where school_id = p_school and status = 'pending';
  perform public.sq_move_school_owner(p_school, p_new_owner);
  insert into public.school_ownership_transfers
    (school_id, from_user_id, to_user_id, started_by, status, expires_at, decided_at, decided_by)
  values (p_school, v_owner, p_new_owner, p_actor, 'accepted', now(), now(), p_actor);
  return jsonb_build_object('ok', true, 'result', 'transferred', 'from_user_id', v_owner, 'previous_role', v_role);
end;
$$;

-- ─── 6. Only the API calls these ────────────────────────────────────────────
do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.sq_move_school_owner(uuid, uuid)',
    'public.sq_role_in_school(uuid, uuid)',
    'public.complete_ownership_transfer(uuid, uuid, integer)',
    'public.transfer_wrong_code(uuid, uuid, integer)',
    'public.override_ownership_transfer(uuid, uuid, uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end $$;
