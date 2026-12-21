-- application-form-types.sql
-- The application form's field types: the Settings page saves text,
-- paragraph, dropdown, checkbox, date, file and number, and the apply page
-- draws those. A database built from supabase-schema.sql kept that file's
-- older list (text, textarea, select, radio, checkbox, file, date), so saving
-- a "paragraph", "dropdown" or "number" question (the starter "Why do you
-- want to join?" is a paragraph) failed with a check-constraint error.
--
-- This allows both lists (older rows keep working). Safe to run twice.

alter table public.application_form_fields
  drop constraint if exists application_form_fields_field_type_check;

alter table public.application_form_fields
  add constraint application_form_fields_field_type_check
  check (field_type in ('text', 'paragraph', 'textarea', 'dropdown', 'select', 'radio', 'checkbox', 'date', 'file', 'number'));
