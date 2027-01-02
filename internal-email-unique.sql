-- internal-email-unique.sql
-- One internal address (profiles.internal_email) per account.
--
-- supabase-schema-additions.sql says `ADD COLUMN IF NOT EXISTS internal_email
-- text UNIQUE`, but supabase-schema.sql had already added the column without
-- it, so the UNIQUE never ran: on a database built in order the column is not
-- unique. generate_internal_email() picks "the first free address" with a
-- plain lookup, so two people with the same name signing up at the same
-- moment both saw the address free and both got it (the sign-up trigger's
-- "retry on unique violation" never fired: there was nothing to violate).
-- It also stripped upper-case letters BEFORE lower-casing the first name, so
-- "Ada Admin" became "daa@solomonquest.com".
--
-- This file:
--   1. gives every later duplicate a unique suffix (the earliest account, by
--      sign-up time, keeps its address);
--   2. adds a unique index on lower(internal_email);
--   3. replaces generate_internal_email(): same-name sign-ups wait for each
--      other (a transaction-level advisory lock on the address's base), so the
--      next one sees the address the previous one took; letters are
--      lower-cased before anything is dropped;
--   4. replaces the sign-up trigger (handle_new_user) with the one in
--      member-numbers.sql (no ID; numbers come with memberships), which picks
--      again on a unique violation and never fails a sign-up over the
--      internal address. member-numbers.sql (run after this file) defines
--      the same function, word for word; supabase-schema-additions.sql too.
--
-- Safe to run twice: the second run finds no duplicates, the index exists,
-- and the functions are replaced by the same text.
-- Run BEFORE member-numbers.sql (tests/realstack/order.txt).

-- ─── 1 + 2. Duplicates, then the unique index (one transaction) ────────────
do $$
declare
  r record;
  v_local text;
  v_domain text;
  v_new text;
  v_try int;
begin
  -- No sign-up may add a duplicate between the clean-up and the index.
  lock table public.profiles in share row exclusive mode;
  for r in
    select p.id, p.internal_email,
           row_number() over (partition by lower(p.internal_email)
                              order by coalesce(u.created_at, p.created_at), p.id) as rn
      from public.profiles p
      left join auth.users u on u.id = p.id
     where p.internal_email is not null
  loop
    continue when r.rn = 1;
    v_local := split_part(lower(r.internal_email), '@', 1);
    v_domain := coalesce(nullif(split_part(lower(r.internal_email), '@', 2), ''), 'solomonquest.com');
    v_try := 0;
    loop
      v_try := v_try + 1;
      v_new := v_local || '-' || substr(md5(r.id::text || ':' || v_try::text), 1, 6) || '@' || v_domain;
      exit when not exists (select 1 from public.profiles where lower(internal_email) = v_new);
    end loop;
    update public.profiles set internal_email = v_new where id = r.id;
    raise notice 'internal-email-unique: % was shared; account % now has %', r.internal_email, r.id, v_new;
  end loop;
  execute 'create unique index if not exists profiles_internal_email_lower_key on public.profiles (lower(internal_email))';
end $$;

-- ─── 3. The address generator ───────────────────────────────────────────────
create or replace function public.generate_internal_email(
  p_first_name text,
  p_last_name text
) returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_base text;
  v_candidate text;
  v_counter int := 1;
begin
  v_base := regexp_replace(lower(coalesce(p_first_name, '')), '[^a-z]', '', 'g')
         || left(regexp_replace(lower(coalesce(p_last_name, '')), '[^a-z]', '', 'g'), 1);
  if v_base is null or v_base = '' then v_base := 'user'; end if;
  v_base := left(v_base, 40);
  -- Same-name sign-ups take turns (until the end of their transaction), so
  -- the lookup below sees the address the previous one just took.
  perform pg_advisory_xact_lock(hashtextextended('sq_internal_email:' || v_base, 0));
  v_candidate := v_base || '@solomonquest.com';
  while exists (select 1 from public.profiles where lower(internal_email) = v_candidate) loop
    v_counter := v_counter + 1;
    v_candidate := v_base || v_counter::text || '@solomonquest.com';
  end loop;
  return v_candidate;
end;
$$;

revoke all on function public.generate_internal_email(text, text) from public, anon, authenticated;
grant execute on function public.generate_internal_email(text, text) to service_role;

-- ─── 4. The sign-up trigger (same text as member-numbers.sql) ──────────────
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_first_name text;
  v_last_name text;
  v_internal text;
begin
  v_first_name := coalesce(new.raw_user_meta_data->>'first_name',
                           split_part(coalesce(new.raw_user_meta_data->>'full_name', ''), ' ', 1), '');
  v_last_name := coalesce(new.raw_user_meta_data->>'last_name',
                          split_part(coalesce(new.raw_user_meta_data->>'full_name', ''), ' ', 2), '');
  for attempt in 1..6 loop
    v_internal := public.generate_internal_email(v_first_name, v_last_name);
    if attempt = 6 then
      v_internal := split_part(v_internal, '@', 1) || substr(md5(new.id::text || clock_timestamp()::text), 1, 6) || '@solomonquest.com';
    end if;
    begin
      insert into public.profiles (id, first_name, last_name, internal_email)
      values (new.id, v_first_name, v_last_name, v_internal)
      on conflict (id) do nothing;
      return new;
    exception when unique_violation then
      null; -- someone took this internal address a moment ago: pick again
    end;
  end loop;
  -- Never fail a sign-up over the internal address: make the profile without it.
  insert into public.profiles (id, first_name, last_name)
  values (new.id, v_first_name, v_last_name)
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();
