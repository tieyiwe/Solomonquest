-- Run in the Supabase SQL editor.
--
-- Lets a student attach an actual file to an assignment submission
-- (previously the only option was pasting a link into the text box).
-- The file is uploaded through the API (POST
-- /assignments/:assignmentId/submissions/upload, virus-scanned like chat
-- attachments) into the "submission-files" storage bucket, which the API
-- creates on first use; the file's storage path lands in file_url (older
-- rows hold a public URL; see private-files.sql, which makes the bucket
-- private). The API returns a short-lived signed URL as submission.fileUrl.
-- Idempotent.

alter table public.submissions
  add column if not exists file_url text;

alter table public.submissions
  add column if not exists file_name text;
