-- Run in the Supabase SQL editor. Idempotent: safe to run more than once.
--
-- Run order: AFTER supabase-schema.sql, schema-drift-fixes.sql (attendance
-- check-in columns, courses.is_live/class_date), late-work-and-alerts.sql
-- (school_risk_settings) and rls-lockdown.sql. Nothing else depends on it.
--
-- Session-day attendance: roll call, automatic capture from calls, audit
-- trail and at-risk alerts.
--
--   attendance                 + 'excused' status; how the student arrived
--                              (checkin_method: self / call / video / teacher /
--                              auto) with first + last join time and join
--                              count; who marked it and when (marked_by,
--                              marked_at: a teacher's mark always wins over an
--                              automatic one); a note; created_at/updated_at.
--                              One row per (course, student, session date) is
--                              guaranteed by a unique constraint, so every
--                              save is an idempotent upsert.
--   attendance_sessions        one row per course per meeting day: when the
--                              session started (for "late" after the grace
--                              window) and how it was opened (schedule, ad hoc
--                              "Start today's session", a live video session,
--                              a course chat call, a self check-in).
--   attendance_audit           every change to a mark: old/new status + note,
--                              who changed it and when.
--   attendance_alerts          open "attendance below target" / "N absences in
--                              a row" alerts per (course, student, condition):
--                              one notification when a condition starts, none
--                              again until it has recovered (resolved_at).
--   courses.meeting_days / meeting_time / meeting_timezone
--                              a lightweight weekly schedule (0 = Sunday ...
--                              6 = Saturday, "HH:MM" local to the timezone).
--   school_risk_settings.max_consecutive_absences / late_grace_minutes
--                              school settings next to the other at-risk
--                              thresholds (defaults 3 and 10).
--
-- Attendance definition (lib/attendance.ts, used by the at-risk list,
-- progress reports, analytics, grades and the parent digest alike):
-- present + late count as attended; excused is left out of the denominator;
-- a session with no mark for a student is not counted at all.
--
-- New tables use a surrogate `id` primary key plus unique constraints (never a
-- composite primary key of two foreign keys), so PostgREST does not treat them
-- as many-to-many junctions between profiles / schools / courses.
-- attendance now has two foreign keys to profiles (student_id, marked_by):
-- an embed from attendance to profiles must name the column
-- (e.g. `profiles!attendance_student_id_fkey(...)`). The API embeds neither.
--
-- RLS is enabled with NO policies on the new tables and anon/authenticated
-- have no grants: only the API (service role) reads or writes them, like
-- every other table after rls-lockdown.sql.

-- ─── 1. Course weekly schedule ──────────────────────────────────────────────
alter table public.courses add column if not exists meeting_days smallint[] not null default '{}';
alter table public.courses add column if not exists meeting_time text;
alter table public.courses add column if not exists meeting_timezone text;

alter table public.courses drop constraint if exists courses_meeting_days_check;
alter table public.courses add constraint courses_meeting_days_check
  check (meeting_days <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]);
alter table public.courses drop constraint if exists courses_meeting_time_check;
alter table public.courses add constraint courses_meeting_time_check
  check (meeting_time is null or meeting_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

-- ─── 2. School settings next to the at-risk thresholds ──────────────────────
alter table public.school_risk_settings add column if not exists max_consecutive_absences integer not null default 3;
alter table public.school_risk_settings add column if not exists late_grace_minutes integer not null default 10;
alter table public.school_risk_settings drop constraint if exists school_risk_settings_max_consecutive_absences_check;
alter table public.school_risk_settings add constraint school_risk_settings_max_consecutive_absences_check
  check (max_consecutive_absences >= 1 and max_consecutive_absences <= 60);
alter table public.school_risk_settings drop constraint if exists school_risk_settings_late_grace_minutes_check;
alter table public.school_risk_settings add constraint school_risk_settings_late_grace_minutes_check
  check (late_grace_minutes >= 0 and late_grace_minutes <= 240);

-- ─── 3. Sessions ────────────────────────────────────────────────────────────
create table if not exists public.attendance_sessions (
  id            uuid primary key default gen_random_uuid(),
  school_id     uuid not null references public.schools(id) on delete cascade,
  course_id     uuid not null references public.courses(id) on delete cascade,
  session_date  date not null,
  starts_at     timestamptz,
  source        text not null default 'adhoc'
                  check (source in ('schedule', 'adhoc', 'video', 'call', 'checkin', 'roll')),
  started_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint attendance_sessions_course_date_key unique (course_id, session_date)
);

alter table public.attendance_sessions enable row level security;
revoke all on table public.attendance_sessions from anon, authenticated;

create index if not exists attendance_sessions_school_date_idx on public.attendance_sessions (school_id, session_date);
create index if not exists attendance_sessions_started_by_idx on public.attendance_sessions (started_by);

-- ─── 4. Attendance records ──────────────────────────────────────────────────
alter table public.attendance drop constraint if exists attendance_status_check;
alter table public.attendance add constraint attendance_status_check
  check (status in ('present', 'late', 'absent', 'excused'));

-- checked_in_at / checkin_method come from schema-drift-fixes.sql; repeated
-- here so this file also works on a database that missed that one.
alter table public.attendance add column if not exists checked_in_at timestamptz;
alter table public.attendance add column if not exists checkin_method text;
alter table public.attendance drop constraint if exists attendance_checkin_method_check;
alter table public.attendance add constraint attendance_checkin_method_check
  check (checkin_method in ('self', 'teacher', 'auto', 'call', 'video'));

alter table public.attendance add column if not exists last_joined_at timestamptz;
alter table public.attendance add column if not exists join_count integer not null default 0;
alter table public.attendance add column if not exists note text;
alter table public.attendance add column if not exists marked_by uuid references public.profiles(id) on delete set null;
alter table public.attendance add column if not exists marked_at timestamptz;
alter table public.attendance add column if not exists session_id uuid references public.attendance_sessions(id) on delete set null;
-- Added without a default first so existing rows get their real time where
-- one is known, instead of "the moment this migration ran".
alter table public.attendance add column if not exists created_at timestamptz;
alter table public.attendance add column if not exists updated_at timestamptz;
update public.attendance
   set created_at = coalesce(checked_in_at, session_date::timestamptz, now())
 where created_at is null;
update public.attendance
   set updated_at = coalesce(marked_at, checked_in_at, created_at)
 where updated_at is null;
alter table public.attendance alter column created_at set default now();
alter table public.attendance alter column updated_at set default now();
alter table public.attendance alter column created_at set not null;
alter table public.attendance alter column updated_at set not null;

alter table public.attendance drop constraint if exists attendance_note_length_check;
alter table public.attendance add constraint attendance_note_length_check
  check (note is null or char_length(note) <= 500);
alter table public.attendance drop constraint if exists attendance_join_count_check;
alter table public.attendance add constraint attendance_join_count_check check (join_count >= 0);

-- One record per student per course per day. supabase-schema.sql declares it
-- inline, but databases created before that line (or by hand) may lack it:
-- collapse any duplicates (keep the most recently changed row), then add it.
do $$
begin
  if not exists (
    select 1
      from pg_index i
      join pg_class t on t.oid = i.indrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public' and t.relname = 'attendance' and i.indisunique and i.indpred is null
       and (select array_agg(a.attname::text order by a.attname)
              from pg_attribute a
             where a.attrelid = t.oid and a.attnum = any (i.indkey)) = array['course_id', 'session_date', 'student_id']
       and i.indnatts = 3
  ) then
    delete from public.attendance a
     using public.attendance b
     where a.course_id = b.course_id and a.student_id = b.student_id and a.session_date = b.session_date
       and (a.updated_at, a.id) < (b.updated_at, b.id);
    alter table public.attendance
      add constraint attendance_course_id_student_id_session_date_key unique (course_id, student_id, session_date);
  end if;
end $$;

create index if not exists attendance_course_date_idx on public.attendance (course_id, session_date);
create index if not exists attendance_student_date_idx on public.attendance (student_id, session_date);
create index if not exists attendance_marked_by_idx on public.attendance (marked_by);
create index if not exists attendance_session_id_idx on public.attendance (session_id);

-- ─── 5. Audit trail ─────────────────────────────────────────────────────────
create table if not exists public.attendance_audit (
  id             uuid primary key default gen_random_uuid(),
  school_id      uuid not null references public.schools(id) on delete cascade,
  course_id      uuid not null references public.courses(id) on delete cascade,
  student_id     uuid not null references public.profiles(id) on delete cascade,
  session_date   date not null,
  -- The record may since have been cleared, so no foreign key.
  attendance_id  uuid,
  old_status     text,
  new_status     text,
  old_note       text,
  new_note       text,
  source         text not null default 'teacher'
                   check (source in ('teacher', 'self', 'call', 'video', 'auto')),
  changed_by     uuid references public.profiles(id) on delete set null,
  changed_at     timestamptz not null default now()
);

alter table public.attendance_audit enable row level security;
revoke all on table public.attendance_audit from anon, authenticated;

create index if not exists attendance_audit_course_date_idx on public.attendance_audit (course_id, session_date, changed_at desc);
create index if not exists attendance_audit_student_idx on public.attendance_audit (student_id);
create index if not exists attendance_audit_changed_by_idx on public.attendance_audit (changed_by);
create index if not exists attendance_audit_school_idx on public.attendance_audit (school_id);

-- ─── 6. Alerts (dedupe) ─────────────────────────────────────────────────────
create table if not exists public.attendance_alerts (
  id           uuid primary key default gen_random_uuid(),
  school_id    uuid not null references public.schools(id) on delete cascade,
  course_id    uuid not null references public.courses(id) on delete cascade,
  student_id   uuid not null references public.profiles(id) on delete cascade,
  condition    text not null check (condition in ('below_threshold', 'consecutive_absences')),
  value        numeric,
  threshold    numeric,
  opened_at    timestamptz not null default now(),
  resolved_at  timestamptz
);

alter table public.attendance_alerts enable row level security;
revoke all on table public.attendance_alerts from anon, authenticated;

-- At most one OPEN alert per student, course and condition: a second insert
-- while one is open fails, so concurrent saves can't notify twice.
create unique index if not exists attendance_alerts_open_key
  on public.attendance_alerts (course_id, student_id, condition) where resolved_at is null;
create index if not exists attendance_alerts_course_idx on public.attendance_alerts (course_id);
create index if not exists attendance_alerts_student_idx on public.attendance_alerts (student_id);
create index if not exists attendance_alerts_school_idx on public.attendance_alerts (school_id, resolved_at);
