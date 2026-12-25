-- Run in the Supabase SQL editor.
--
-- Creates the two storage buckets the browser uploads to directly, plus the
-- rules for who may upload where. (The "chat-attachments" and
-- "submission-files" buckets are created automatically by the API server on
-- first use, so they are not here.)
--
--   school-assets     public images
--     avatars/<user id>/...        a user's own profile photo
--     school-logos/<school id>/... logos, uploaded by that school's admins
--   course-resources  public course files
--     courses/<course id>/...      uploaded by teachers/admins of that course's school
--
-- Both buckets are public-read because the app stores and shows their public
-- URLs. Idempotent: safe to run more than once.
--
-- Who may upload is decided by two functions below (2026-12-22 sweep), not by
-- reading the profile row in each policy:
--   - a suspended account, and an admin or teacher of a suspended or deleted
--     school, can no longer replace the school's logo or Zelle QR code, or
--     delete course files (the API locked them out; storage did not);
--   - the same for someone only this school has suspended
--     (school_member_suspensions, payment-disputes.sql);
--   - a teacher uploads to and deletes from the courses they teach, not every
--     course of the school;
--   - the school is the one the person is working in (profiles.school_id),
--     like every API route.
-- Signed-in users can list only their own avatar folder and, as an admin,
-- their own school's folder (it used to be the whole bucket: every school's
-- and every account's id).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('school-assets', 'school-assets', true, 5242880,
    array['image/png','image/jpeg','image/webp','image/gif']),
  ('course-resources', 'course-resources', true, 52428800, null)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Who may manage a school's files / a course's files ---------------------------
-- SECURITY DEFINER: the policies run as the uploader, who cannot read
-- public.schools. Each answers only about the caller (auth.uid()).
create or replace function public.sq_storage_can_manage_school(p_school_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_prof jsonb;
  v_school jsonb;
begin
  if auth.uid() is null or p_school_id is null then return false; end if;
  select to_jsonb(p) into v_prof from public.profiles p where p.id = auth.uid();
  if v_prof is null or coalesce((v_prof->>'is_suspended')::boolean, false) then return false; end if;
  if v_prof->>'role' = 'super_admin' then return true; end if;
  if v_prof->>'role' is distinct from 'admin' or v_prof->>'school_id' is distinct from p_school_id then return false; end if;
  -- Suspended by this school (payment-disputes.sql; that table may not exist yet).
  if to_regclass('public.school_member_suspensions') is not null
     and exists (select 1 from public.school_member_suspensions x
                 where x.user_id = auth.uid() and x.school_id::text = p_school_id) then
    return false;
  end if;
  select to_jsonb(s) into v_school from public.schools s where s.id::text = p_school_id;
  return v_school is not null
     and coalesce((v_school->>'is_active')::boolean, true)
     and nullif(v_school->>'deleted_at', '') is null;
end;
$$;

create or replace function public.sq_storage_can_manage_course(p_course_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_prof jsonb;
  v_course jsonb;
  v_school jsonb;
begin
  if auth.uid() is null or p_course_id is null then return false; end if;
  select to_jsonb(p) into v_prof from public.profiles p where p.id = auth.uid();
  if v_prof is null or coalesce((v_prof->>'is_suspended')::boolean, false) then return false; end if;
  select to_jsonb(c) into v_course from public.courses c where c.id::text = p_course_id;
  if v_course is null then return false; end if;
  if v_prof->>'role' = 'super_admin' then return true; end if;
  if v_prof->>'school_id' is null or v_prof->>'school_id' is distinct from v_course->>'school_id' then return false; end if;
  -- Suspended by this school (payment-disputes.sql; that table may not exist yet).
  if to_regclass('public.school_member_suspensions') is not null
     and exists (select 1 from public.school_member_suspensions x
                 where x.user_id = auth.uid() and x.school_id::text = v_course->>'school_id') then
    return false;
  end if;
  if not (v_prof->>'role' = 'admin'
          or (v_prof->>'role' = 'teacher' and v_course->>'teacher_id' = auth.uid()::text)) then
    return false;
  end if;
  select to_jsonb(s) into v_school from public.schools s where s.id::text = v_course->>'school_id';
  return v_school is not null
     and coalesce((v_school->>'is_active')::boolean, true)
     and nullif(v_school->>'deleted_at', '') is null;
end;
$$;

revoke all on function public.sq_storage_can_manage_school(text) from public, anon;
revoke all on function public.sq_storage_can_manage_course(text) from public, anon;
grant execute on function public.sq_storage_can_manage_school(text) to authenticated;
grant execute on function public.sq_storage_can_manage_course(text) to authenticated;

-- school-assets: avatars -----------------------------------------------------
drop policy if exists "school-assets avatar insert" on storage.objects;
drop policy if exists "school-assets avatar update" on storage.objects;
drop policy if exists "school-assets avatar delete" on storage.objects;

create policy "school-assets avatar insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'school-assets'
    and (storage.foldername(name))[1] = 'avatars'
    and (storage.foldername(name))[2] = auth.uid()::text
  );

create policy "school-assets avatar update" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'school-assets'
    and (storage.foldername(name))[1] = 'avatars'
    and (storage.foldername(name))[2] = auth.uid()::text
  );

create policy "school-assets avatar delete" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'school-assets'
    and (storage.foldername(name))[1] = 'avatars'
    and (storage.foldername(name))[2] = auth.uid()::text
  );

-- school-assets: school logos ------------------------------------------------
drop policy if exists "school-assets logo insert" on storage.objects;
drop policy if exists "school-assets logo update" on storage.objects;
drop policy if exists "school-assets logo delete" on storage.objects;

create policy "school-assets logo insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'school-assets'
    and (storage.foldername(name))[1] = 'school-logos'
    and public.sq_storage_can_manage_school((storage.foldername(name))[2])
  );

create policy "school-assets logo update" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'school-assets'
    and (storage.foldername(name))[1] = 'school-logos'
    and public.sq_storage_can_manage_school((storage.foldername(name))[2])
  );

create policy "school-assets logo delete" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'school-assets'
    and (storage.foldername(name))[1] = 'school-logos'
    and public.sq_storage_can_manage_school((storage.foldername(name))[2])
  );

-- course-resources -----------------------------------------------------------
drop policy if exists "course-resources insert" on storage.objects;
drop policy if exists "course-resources delete" on storage.objects;

create policy "course-resources insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'course-resources'
    and (storage.foldername(name))[1] = 'courses'
    and public.sq_storage_can_manage_course((storage.foldername(name))[2])
  );

create policy "course-resources delete" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'course-resources'
    and (storage.foldername(name))[1] = 'courses'
    and public.sq_storage_can_manage_course((storage.foldername(name))[2])
  );

-- Upserts (avatar / logo replace) also need to read the existing object.
-- Public buckets serve files by URL without this; it only covers API reads.
drop policy if exists "school-assets read" on storage.objects;
create policy "school-assets read" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'school-assets'
    and (
      ((storage.foldername(name))[1] = 'avatars' and (storage.foldername(name))[2] = auth.uid()::text)
      or ((storage.foldername(name))[1] = 'school-logos' and public.sq_storage_can_manage_school((storage.foldername(name))[2]))
    )
  );
