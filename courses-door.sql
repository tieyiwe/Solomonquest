-- =============================================================
-- SolomonQuest: a school that is switched off shows its courses to nobody
-- (deepsweep, 2026-12-29)
--
-- A school's admins and teachers may read their school's courses straight
-- from the database (rls-lockdown.sql). That rule asked who they are and
-- which school they work in, not whether the school is still open: after a
-- school was suspended or deleted the API refused them, and this door went on
-- handing out every course it has. The other tables a browser can read
-- (chat, forum, messages) have asked since live-door-switches.sql; this one
-- now asks the same (role_feature_on: an account or school that is suspended
-- or deleted reads nothing). Nothing in the app reads courses this way.
--
-- Run in the Supabase SQL editor after live-door-switches.sql. Safe to run
-- more than once.
-- =============================================================

drop policy if exists "lockdown_courses_select_staff" on public.courses;
create policy "lockdown_courses_select_staff" on public.courses
  for select to authenticated
  using (
    public.current_user_role() = 'super_admin'
    or (public.current_user_role() in ('admin', 'teacher')
        and school_id = public.current_user_school_id()
        and public.role_feature_on('courses'))
  );
