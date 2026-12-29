-- =============================================================
-- SolomonQuest: the API's own access to every table and function,
-- written down instead of taken for granted (deepsweep, 2026-12-29)
--
-- Supabase used to give its three API roles access to every new table in
-- "public" by itself. Since 2026-10-30 (new projects: since May 2026) a new
-- table is closed until a GRANT says otherwise. Our SQL files counted on the
-- old habit: on a new project, or for a table created after the change
-- reached this one, the server itself was refused ("permission denied for
-- table", 42501), while every other row of verify-migrations.sql said true.
--
-- This gives the SERVER (service_role) its access to everything that is in
-- "public" today, and to what the SQL editor creates there later. It gives
-- nothing to browsers ("anon", "authenticated"): it takes from them the four
-- counters of closed logs that an older project had left open.
--
-- Run in the Supabase SQL editor. Safe to run more than once.
-- =============================================================
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

revoke all on all sequences in schema public from anon, authenticated;

alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
