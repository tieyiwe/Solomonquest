-- Run in the Supabase SQL editor (any time after schema-drift-fixes.sql).
--
-- Same class of bug as schema-drift-fixes.sql, found by running the API
-- server against a database built only from this repo's *.sql files:
-- supabase-schema.sql and supabase-schema-extended.sql both define these
-- tables with `create table if not exists`, so whichever ran first won and
-- the other file's columns never landed. The API reads and writes the
-- extended file's columns, so on a database built from supabase-schema.sql:
--
--   * forum: creating a topic or a reply, reacting and deleting all failed
--     ("column forum_topics.posted_by does not exist");
--   * course resources: adding a link or a file failed (file_url,
--     external_url, section), and listing by section failed;
--   * school resources: uploading failed (file_url, external_url, category,
--     visible_to), and the 'image' / 'other' types broke the type check;
--   * live class: starting a video session failed (started_by).
--
-- Everything here is additive and idempotent — safe to re-run, and a no-op
-- on a database that already has the columns.

-- ─── Forum: the author column the API uses ───────────────────────────────────
alter table public.forum_topics add column if not exists posted_by uuid references public.profiles(id) on delete set null;
alter table public.forum_comments add column if not exists posted_by uuid references public.profiles(id) on delete set null;
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='forum_topics' and column_name='author_id') then
    execute 'update public.forum_topics set posted_by = author_id where posted_by is null and author_id is not null';
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='forum_comments' and column_name='author_id') then
    execute 'update public.forum_comments set posted_by = author_id where posted_by is null and author_id is not null';
  end if;
end $$;
create index if not exists forum_topics_posted_by_idx on public.forum_topics (posted_by);
create index if not exists forum_comments_posted_by_idx on public.forum_comments (posted_by);

-- ─── Course resources ────────────────────────────────────────────────────────
alter table public.course_resources add column if not exists file_url text;
alter table public.course_resources add column if not exists external_url text;
alter table public.course_resources add column if not exists section text;
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='course_resources' and column_name='url') then
    execute 'update public.course_resources set file_url = url where file_url is null and url is not null and resource_type <> ''link''';
    execute 'update public.course_resources set external_url = url where external_url is null and url is not null and resource_type = ''link''';
  end if;
end $$;
alter table public.course_resources drop constraint if exists course_resources_resource_type_check;
alter table public.course_resources add constraint course_resources_resource_type_check
  check (resource_type in ('file', 'document', 'image', 'video', 'link', 'other'));

-- ─── School resources ────────────────────────────────────────────────────────
alter table public.school_resources add column if not exists file_url text;
alter table public.school_resources add column if not exists external_url text;
alter table public.school_resources add column if not exists category text;
alter table public.school_resources add column if not exists visible_to jsonb not null default '["admin","teacher","student","staff"]';
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='school_resources' and column_name='url') then
    execute 'update public.school_resources set file_url = url where file_url is null and url is not null and resource_type <> ''link''';
    execute 'update public.school_resources set external_url = url where external_url is null and url is not null and resource_type = ''link''';
  end if;
end $$;
alter table public.school_resources drop constraint if exists school_resources_resource_type_check;
alter table public.school_resources add constraint school_resources_resource_type_check
  check (resource_type in ('file', 'document', 'image', 'video', 'link', 'other'));

-- ─── Live class sessions ─────────────────────────────────────────────────────
alter table public.video_sessions add column if not exists started_by uuid references public.profiles(id) on delete set null;
alter table public.video_sessions add column if not exists room_name text;
alter table public.video_sessions add column if not exists created_by uuid references public.profiles(id) on delete set null;
alter table public.video_sessions add column if not exists started_at timestamptz;
do $$
begin
  -- The extended file's room_id is never written by the API.
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='video_sessions'
               and column_name='room_id' and is_nullable='NO') then
    execute 'alter table public.video_sessions alter column room_id drop not null';
  end if;
end $$;
