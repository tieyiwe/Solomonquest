-- =============================================================
-- SolomonQuest: the time a live class starts.
-- The course form asked for "class date & time", but the course only had a
-- day (courses.class_date) and an end time, so the start time was dropped.
-- Run in the Supabase SQL editor. Safe to run more than once.
-- =============================================================
alter table public.courses add column if not exists class_start_time text;
notify pgrst, 'reload schema';
