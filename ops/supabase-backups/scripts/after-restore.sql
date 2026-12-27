-- after-restore.sql
-- Run in the SQL editor of the database a backup was restored into, right
-- after pg_restore and BEFORE the app is pointed at it. Safe to run twice.
--
-- A backup holds the tables, the data, the functions and the row rules, but
-- no permissions (pg_dump --no-privileges), and restoring it recreates the
-- "public" schema, which removes the permissions every Supabase project
-- starts with. Until this file and then every SQL file of the app have run:
--   * nothing can use the database (the app answers errors everywhere), and
--   * the functions that delete a school, an account or all test users are
--     open to anyone, signed in or not, from the moment the schema is opened.
--
-- This file puts back what a new Supabase project has. The app's own SQL
-- files, run again in order afterwards, close everything that must be closed.
-- Do not stop after this file: on its own it opens more than the app allows.

grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
grant all on all functions in schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;

notify pgrst, 'reload schema';
