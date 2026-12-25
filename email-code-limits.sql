-- email-code-limits.sql: nobody can lock someone else's address out of the
-- 6-digit email codes (applying and enrolling without an account).
--
-- Safe to run more than once. Run after apply-first-join.sql.
--
-- Before: the limits were per address only. A stranger could ask for 5 codes
-- for someone else's address (blocking them for an hour), or make 5 wrong
-- guesses at the code that person was about to type (burning it).
--
-- Now each code remembers who asked for it (requester_hash: an HMAC of the
-- network address made by the API, never the address itself):
--   * asking for codes is limited per address AND requester together, with
--     a higher cap per address alone, so floods still stop;
--   * someone checking a code is matched to the newest code THEY asked for;
--     guesses from anyone else count in foreign_attempts, a separate budget,
--     so a stranger can't use up the tries of the person who asked.

alter table public.application_email_codes add column if not exists requester_hash text;
alter table public.application_email_codes add column if not exists foreign_attempts integer not null default 0;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'application_email_codes_foreign_attempts_check') then
    alter table public.application_email_codes
      add constraint application_email_codes_foreign_attempts_check check (foreign_attempts >= 0 and foreign_attempts <= 100);
  end if;
end $$;

create index if not exists application_email_codes_requester_idx
  on public.application_email_codes (email, requester_hash, created_at desc);
