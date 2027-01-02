-- Chat translation: each message is translated at most once per language and
-- the result is reused for everyone. Safe to run more than once.
-- Run before rls-lockdown.sql (or re-run rls-lockdown.sql afterwards).

-- Language a message was written in, learned the first time it's translated.
alter table public.chat_messages add column if not exists lang text;

-- Each person can turn automatic translation off (on by default).
alter table public.profiles add column if not exists chat_auto_translate boolean not null default true;

create table if not exists public.chat_message_translations (
  message_id   uuid not null references public.chat_messages(id) on delete cascade,
  lang         text not null check (lang in ('en', 'pt', 'fr', 'es', 'sw')),
  text         text,              -- null when the message is already in this language
  source_lang  text,
  content_hash text not null,     -- the message text this was made from; an edit invalidates it
  school_id    uuid,
  chars        integer not null default 0,
  created_at   timestamptz not null default now(),
  primary key (message_id, lang)
);

create index if not exists chat_message_translations_school_day_idx
  on public.chat_message_translations (school_id, created_at);

-- Only the API (service role) reads and writes this table.
alter table public.chat_message_translations enable row level security;
revoke all on public.chat_message_translations from anon, authenticated;
