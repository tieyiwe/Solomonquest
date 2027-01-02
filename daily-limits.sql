-- daily-limits.sql
-- Run in the Supabase SQL editor. Safe to run twice, before or after the
-- deploy: until it has run, invitations have no daily limit, a person has no
-- share of the translations of their own, and nobody is told when one account
-- opens unusually many people's data. Everything else works as before.
--
-- 1. daily_use: how much of a day's allowance is used (invitations e-mailed
--    per school, characters translated per person). Counted in the database,
--    so several servers share one count and two requests at the same moment
--    can't both take the last place.
-- 2. people_reads: how many different people's data one account opened today.
--    No names and no ids are kept, only a number made from each id
--    (lib/peopleWatch.ts), and the rows go after a few days.

create table if not exists public.daily_use (
  id uuid primary key default gen_random_uuid(),
  day date not null,
  kind text not null,
  school_id uuid not null references public.schools(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  used bigint not null default 0
);
create unique index if not exists daily_use_one_idx
  on public.daily_use (school_id, kind, day, coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index if not exists daily_use_user_idx on public.daily_use (user_id);
create index if not exists daily_use_day_idx on public.daily_use (day);

create table if not exists public.people_reads (
  id uuid primary key default gen_random_uuid(),
  day date not null,
  account_id uuid not null references public.profiles(id) on delete cascade,
  -- Null: the platform's console.
  school_id uuid references public.schools(id) on delete cascade,
  opened bigint[] not null default '{}',
  exported bigint[] not null default '{}'
);
create unique index if not exists people_reads_one_idx
  on public.people_reads (account_id, day, coalesce(school_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index if not exists people_reads_school_idx on public.people_reads (school_id);
create index if not exists people_reads_day_idx on public.people_reads (day);

alter table public.daily_use enable row level security;
alter table public.people_reads enable row level security;
revoke all on public.daily_use, public.people_reads from public, anon, authenticated;
grant all on public.daily_use, public.people_reads to service_role;

-- Takes up to p_want of what is left of today's p_limit and says how much was
-- given (0: nothing left). A negative p_want gives back what wasn't used.
create or replace function public.sq_take_daily(p_school uuid, p_user uuid, p_kind text, p_want bigint, p_limit bigint)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_id uuid;
  v_used bigint;
  v_given bigint;
begin
  insert into public.daily_use as d (day, kind, school_id, user_id)
  values (v_day, p_kind, p_school, p_user)
  on conflict (school_id, kind, day, coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid))
  do update set used = d.used
  returning d.id, d.used into v_id, v_used;
  v_given := case when p_want < 0 then greatest(p_want, -v_used) else least(p_want, greatest(p_limit - v_used, 0)) end;
  if v_given <> 0 then
    update public.daily_use set used = used + v_given where id = v_id;
  end if;
  return v_given;
end;
$$;
revoke execute on function public.sq_take_daily(uuid, uuid, text, bigint, bigint) from public, anon, authenticated;
grant execute on function public.sq_take_daily(uuid, uuid, text, bigint, bigint) to service_role;

-- Adds people to what an account opened (or exported) today and says how many
-- different ones there are now: {"opened": n, "all": n}. Past 20,000 the list
-- stops growing: that is an alert either way.
create or replace function public.sq_note_people(p_account uuid, p_school uuid, p_people bigint[], p_export boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.people_reads;
begin
  insert into public.people_reads as r (day, account_id, school_id)
  values ((now() at time zone 'utc')::date, p_account, p_school)
  on conflict (account_id, day, coalesce(school_id, '00000000-0000-0000-0000-000000000000'::uuid))
  do update set day = r.day
  returning * into v_row;
  if p_export then
    v_row.exported := array(select distinct x from unnest(v_row.exported || p_people) x limit 20000);
  else
    v_row.opened := array(select distinct x from unnest(v_row.opened || p_people) x limit 20000);
  end if;
  update public.people_reads set opened = v_row.opened, exported = v_row.exported where id = v_row.id;
  return jsonb_build_object(
    'opened', cardinality(v_row.opened),
    'all', (select count(distinct x) from unnest(v_row.opened || v_row.exported) x)
  );
end;
$$;
revoke execute on function public.sq_note_people(uuid, uuid, bigint[], boolean) from public, anon, authenticated;
grant execute on function public.sq_note_people(uuid, uuid, bigint[], boolean) to service_role;

notify pgrst, 'reload schema';
