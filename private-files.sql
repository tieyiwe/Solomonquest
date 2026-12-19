-- Run in the Supabase SQL editor.
--
-- PRIVATE SUBMISSION FILES AND CHAT ATTACHMENTS
-- =============================================
-- The "submission-files" and "chat-attachments" buckets were created
-- public, and their permanent public URLs were stored and handed out, so
-- anyone who ever got hold of a link could open a student's work or a
-- private chat file forever.
--
-- From this release the API stores the storage path and hands out signed
-- URLs that expire after an hour, only to people allowed to see the record
-- (GET /api/submissions/:id/file, GET /api/chat/messages/:id/attachment,
-- and the submission / chat message lists). Rows written earlier still hold
-- a public URL; the API reads the path out of it, so no data migration is
-- needed.
--
-- This file makes both buckets private, which switches off the old public
-- URLs. It also creates them (private) if the API hasn't yet. No storage
-- policies are added: only the API's service role reads or writes these
-- buckets.
--
-- "school-assets" and "course-resources" (logos, avatars, course
-- materials) stay public on purpose: see storage-buckets.sql.
--
-- Run it AFTER deploying the API version that serves signed URLs; before
-- that, the app still links to the public URLs and they would stop opening.
--
-- Idempotent: safe to re-run.

insert into storage.buckets (id, name, public, file_size_limit)
values
  ('submission-files', 'submission-files', false, 10485760),
  ('chat-attachments', 'chat-attachments', false, 10485760)
on conflict (id) do nothing;

update storage.buckets
   set public = false
 where id in ('submission-files', 'chat-attachments');
