-- Run in the Supabase SQL editor to verify every migration from this
-- session actually landed. Each row should show `ok = true`. Any row with
-- `ok = false` means that migration file still needs to be (re-)run.

select * from (values
  ('supabase-schema-additions.sql: tuition_installments.payment_id',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='tuition_installments' and column_name='payment_id')),

  ('tuition-ledger.sql: tuition_ledger_entries + tuition_reminders + schools.payment_instructions',
    exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='tuition_ledger_entries')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='tuition_ledger_entries' and column_name='void_reason')
    and exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='tuition_reminders')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='schools' and column_name='payment_instructions')
    and exists (select 1 from pg_constraint
      where conname='tuition_installments_status_check' and pg_get_constraintdef(oid) like '%partial%')),

  ('supabase-perf-denormalize-email.sql: profiles.email index + trigger fn',
    exists (select 1 from pg_indexes where schemaname='public' and indexname='profiles_email_idx')
    and exists (select 1 from pg_proc where proname='handle_new_user_email')),

  ('test-mode-admin-access.sql: profiles.test_mode_admin_access',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='profiles' and column_name='test_mode_admin_access')),

  ('rubric-grading.sql: assignments.rubric + submissions.rubric_scores',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='assignments' and column_name='rubric')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='submissions' and column_name='rubric_scores')),

  ('stripe-tuition.sql: tuition_installments.stripe_checkout_session_id',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='tuition_installments' and column_name='stripe_checkout_session_id')),

  ('parent-portal.sql: parent_student_links table',
    exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='parent_student_links')),

  ('course-audit-log.sql: course_audit_log table',
    exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='course_audit_log')),

  ('forum-scoping-mentions.sql: forum_mentions table',
    exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='forum_mentions')),

  ('foreign-key-indexes.sql: tuition_installments_payment_id_idx',
    exists (select 1 from pg_indexes where schemaname='public' and indexname='tuition_installments_payment_id_idx')),

  ('terms.sql: terms table + courses.term_id',
    exists (select 1 from information_schema.tables where table_schema='public' and table_name='terms')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='courses' and column_name='term_id')),

  ('forum-reaction-indexes.sql: partial unique indexes',
    exists (select 1 from pg_indexes where schemaname='public' and indexname='forum_reactions_topic_user_idx')
    and exists (select 1 from pg_indexes where schemaname='public' and indexname='forum_reactions_comment_user_idx')),

  ('grading-engine.sql: submissions.feedback/graded_at/graded_by',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='submissions' and column_name='feedback')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='submissions' and column_name='graded_at')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='submissions' and column_name='graded_by')),

  ('grading-engine.sql: courses.attendance_weight_percent',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='courses' and column_name='attendance_weight_percent')),

  ('grading-engine.sql / video-watch-verification.sql: video_watch_progress table',
    exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='video_watch_progress')),

  ('video-watch-progress-atomic-upsert.sql: upsert_video_watch_progress() function, for the server only (not callable by signed-in users)',
    exists (select 1 from pg_proc where proname='upsert_video_watch_progress')
    and not exists (select 1 from pg_proc p where p.proname='upsert_video_watch_progress' and p.pronamespace='public'::regnamespace
                    and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute')))),

  ('school-creation-requests.sql: school_creation_requests table',
    exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='school_creation_requests')),

  ('profile-suspension.sql: profiles.is_suspended',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='profiles' and column_name='is_suspended')),

  ('schema-drift-fixes.sql: assignments.assignment_type + require_full_watch',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='assignments' and column_name='assignment_type')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='assignments' and column_name='require_full_watch')),

  ('schema-drift-fixes.sql: attendance.checked_in_at',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='attendance' and column_name='checked_in_at')),

  ('schema-drift-fixes.sql: courses.is_live + class_date',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='courses' and column_name='is_live')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='courses' and column_name='class_date')),

  ('schema-drift-fixes.sql: courses.class_end_time',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='courses' and column_name='class_end_time')),
  ('course-class-time.sql: courses.class_start_time',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='courses' and column_name='class_start_time')),

  ('prerequisites.sql: programs, courses and applications',
    (select count(*) from information_schema.columns
      where table_schema='public' and ((table_name='programs' and column_name in ('prerequisite_program_id','prerequisite_approval'))
        or (table_name='courses' and column_name in ('prerequisite_course_id','prerequisite_approval'))
        or (table_name='student_applications' and column_name in ('prerequisite_state','prerequisite_approved_by','prerequisite_approved_at')))) = 7
    and exists (select 1 from pg_constraint where conname = 'student_applications_prerequisite_state_check')
    and to_regclass('public.programs_prerequisite_idx') is not null
    and to_regclass('public.courses_prerequisite_idx') is not null
    and to_regclass('public.student_applications_prerequisite_by_idx') is not null),

  ('schema-drift-fixes.sql: schools.applications_open + assignment_routing',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='schools' and column_name='applications_open')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='schools' and column_name='assignment_routing')),

  ('schema-drift-fixes.sql: role_permissions.feature + is_enabled',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='role_permissions' and column_name='feature')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='role_permissions' and column_name='is_enabled')),

  ('schema-drift-fixes.sql: video_sessions.is_active',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='video_sessions' and column_name='is_active')),

  ('schema-drift-fixes.sql: student_applications.updated_at',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='updated_at')),

  ('schema-drift-fixes.sql: quizzes.attempt_limit + release_scores_immediately',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='quizzes' and column_name='attempt_limit')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='quizzes' and column_name='release_scores_immediately')),

  ('schema-drift-fixes.sql: quiz_questions.order_index + question + type',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='quiz_questions' and column_name='order_index')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='quiz_questions' and column_name='question')),

  ('schema-drift-fixes.sql: quiz_attempts.status/earned_points/answers',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='quiz_attempts' and column_name='status')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='quiz_attempts' and column_name='earned_points')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='quiz_attempts' and column_name='answers')),

  ('schools-deleted-at.sql: schools.deleted_at',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='schools' and column_name='deleted_at')),

  ('usage-tracking.sql: usage_events table',
    exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='usage_events')),

  ('stripe-connect.sql: schools.stripe_connect_account_id',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='schools' and column_name='stripe_connect_account_id')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='schools' and column_name='stripe_connect_status')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='schools' and column_name='stripe_connect_charges_enabled')),

  ('accounting-suite.sql: expenses table',
    exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='expenses')),

  ('supabase-schema-additions.sql: invitations.archived',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='invitations' and column_name='archived')),

  ('resource-download-count.sql: school_resources.download_count + increment fn',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='school_resources' and column_name='download_count')
    and exists (select 1 from information_schema.routines
      where routine_schema='public' and routine_name='increment_school_resource_download')),

  ('submission-files.sql: submissions.file_url + file_name',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='submissions' and column_name='file_url')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='submissions' and column_name='file_name')),

  ('storage-buckets.sql: school-assets + course-resources buckets and upload policies',
    exists (select 1 from storage.buckets where id='school-assets')
    and exists (select 1 from storage.buckets where id='course-resources')
    and exists (select 1 from pg_policies where schemaname='storage' and tablename='objects'
      and policyname='course-resources insert')
    -- 2026-12-22: the policies ask sq_storage_can_manage_school / _course (suspended accounts and schools refused)
    and to_regprocedure('public.sq_storage_can_manage_school(text)') is not null
    and to_regprocedure('public.sq_storage_can_manage_course(text)') is not null
    and coalesce((select prosecdef and proconfig::text like '%search_path=public, pg_temp%' from pg_proc where oid = to_regprocedure('public.sq_storage_can_manage_school(text)')), false)
    and coalesce((select prosecdef and proconfig::text like '%search_path=public, pg_temp%' from pg_proc where oid = to_regprocedure('public.sq_storage_can_manage_course(text)')), false)
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.sq_storage_can_manage_school(text)'), 'execute'), false)
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.sq_storage_can_manage_course(text)'), 'execute'), false)
    and (select count(*) from pg_policies where schemaname='storage' and tablename='objects'
          and policyname in ('school-assets logo insert', 'school-assets logo update', 'school-assets logo delete', 'school-assets read')
          and coalesce(qual, '') || coalesce(with_check, '') like '%sq_storage_can_manage_school%') = 4
    and (select count(*) from pg_policies where schemaname='storage' and tablename='objects'
          and policyname in ('course-resources insert', 'course-resources delete')
          and coalesce(qual, '') || coalesce(with_check, '') like '%sq_storage_can_manage_course%') = 2),

  ('rls-lockdown.sql: permissive using(true) policies dropped + narrow ones added',
    not exists (select 1 from pg_policies where schemaname='public'
      and policyname in ('submissions_all', 'Allow all on quiz_questions', 'profiles_read', 'profiles_update'))
    and not exists (select 1 from pg_policies where schemaname='public'
      and (qual = 'true' or with_check = 'true'))
    and exists (select 1 from pg_policies where schemaname='public'
      and policyname='lockdown_notifications_select_own')),

  ('course-modules.sql: course_modules, course_lessons, course_module_items, lesson_completions',
    exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='course_modules')
    and exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='course_lessons')
    and exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='course_module_items')
    and exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='lesson_completions')),

  ('late-work-and-alerts.sql: late policy columns + assignment_extensions + school_risk_settings',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='assignments' and column_name='late_cutoff_at')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='submissions' and column_name='raw_grade')
    and exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='assignment_extensions')
    and exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='school_risk_settings')),

  ('certificates.sql: certificate_settings + certificates tables',
    exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='certificate_settings')
    and exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='certificates')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='certificates' and column_name='verification_code')),

  ('question-banks.sql: question_banks, question_bank_questions, quiz_bank_draws + quiz_attempts.drawn_question_ids',
    exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='question_banks')
    and exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='question_bank_questions')
    and exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='quiz_bank_draws')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='quiz_attempts' and column_name='drawn_question_ids')),

  ('bulk-import.sql: invitations.first_name + last_name + course_ids',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='invitations' and column_name='first_name')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='invitations' and column_name='last_name')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='invitations' and column_name='course_ids')),

  ('school-branding.sql: schools.branding + tagline + logo_url',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='schools' and column_name='branding')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='schools' and column_name='tagline')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='schools' and column_name='logo_url')),

  ('chat-message-delete.sql: chat_messages.deleted_at + deleted_by',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='chat_messages' and column_name='deleted_at')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='chat_messages' and column_name='deleted_by')),

  ('chat-typing.sql: realtime.messages typing policies',
    exists (select 1 from pg_policies
      where schemaname='realtime' and tablename='messages' and policyname='chat_typing_select_member')
    and exists (select 1 from pg_policies
      where schemaname='realtime' and tablename='messages' and policyname='chat_typing_insert_member')),

  ('parent-digest.sql: school_digest_settings + digest_runs',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='school_digest_settings' and column_name='next_run_at')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='school_digest_settings' and column_name='audience_course_ids')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='digest_runs' and column_name='emails_failed')),

  ('admissions-pricing.sql: school/program admission settings + application fee columns + pricing_note',
    exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='school_admission_settings')
    and exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='program_admission_settings')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='fee_status')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='congrats_email_status')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='tuition_plans' and column_name='pricing_note')),

  ('admissions-flow.sql: stored copy of the congratulations email (to, language, account step, html)',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='congrats_email_html')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='congrats_email_account_kind')),

  ('question-bank-order.sql: question_bank_questions.position',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='question_bank_questions' and column_name='position')),

  ('video-duration.sql: assignments.video_duration_seconds',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='assignments' and column_name='video_duration_seconds')),

  ('retention.sql: scheduled_job_runs (RLS on) + claim_scheduled_job + run_retention_cleanup',
    exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname='scheduled_job_runs' and c.relrowsecurity)
    and exists (select 1 from pg_proc where proname='claim_scheduled_job')
    and exists (select 1 from pg_proc where proname='run_retention_cleanup')
    and exists (select 1 from pg_indexes where schemaname='public' and indexname='notifications_read_created_idx')),

  ('i18n.sql: profiles.locale + schools.default_locale',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='profiles' and column_name='locale')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='schools' and column_name='default_locale')),

  ('chat-translations.sql: chat_message_translations (RLS on) + chat_messages.lang + profiles.chat_auto_translate',
    exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname='chat_message_translations' and c.relrowsecurity)
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='chat_messages' and column_name='lang')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='profiles' and column_name='chat_auto_translate')),

  ('transcript-shares.sql: transcript_shares (RLS on, code_hash unique)',
    exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname='transcript_shares' and c.relrowsecurity)
    and exists (select 1 from pg_indexes where schemaname='public' and indexname='transcript_shares_code_hash_key')),

  ('private-files.sql: submission-files + chat-attachments buckets private',
    (select count(*) from storage.buckets
      where id in ('submission-files', 'chat-attachments') and not public) = 2),

  ('purge-tools.sql: purge_school + purge_test_users + purge_user (delete a user) + sq_purge_rows(regclass, text, int, text)',
    exists (select 1 from pg_proc where proname='purge_school')
    and exists (select 1 from pg_proc where proname='purge_test_users')
    and to_regprocedure('public.purge_user(uuid)') is not null
    and to_regprocedure('public.sq_purge_rows(regclass, text, integer, text)') is not null),

  ('purge-tools.sql (run again after 2026-12-24): deleting a person or a course keeps deposits owed back, charges and their payments, the change log, sponsorships, requests to join and the help log (sq_purge_keeps_records)',
    exists (select 1 from pg_proc where proname='sq_purge_rows' and pronamespace='public'::regnamespace
            and prosrc like '%sq_purge_keeps_records%' and prosrc like '%admission_payments.application_id%' and prosrc like '%tuition_payments.part_of_program_id%' and prosrc like '%help_sessions.helper_id%')),

  ('user-activity.sql: user_activity_days (RLS on, one row per person, school, role and day) + touch_user_activity()/activity_*() (people by membership) + profiles online_at index',
    exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname='user_activity_days' and c.relrowsecurity)
    and exists (select 1 from pg_proc where proname='touch_user_activity')
    and exists (select 1 from pg_proc where proname='activity_people')
    and exists (select 1 from pg_indexes where schemaname='public' and indexname='profiles_school_online_at_idx')
    -- one activity row per person, SCHOOL, role and day (run several-roles.sql if this is false)
    and to_regclass('public.user_activity_days_user_school_role_day_key') is not null
    and not exists (select 1 from pg_constraint where conname='user_activity_days_pkey' and conrelid=to_regclass('public.user_activity_days'))
    and coalesce((select prosrc like '%school_memberships%' from pg_proc where oid = to_regprocedure('public.activity_people(uuid, date, date, text, text, integer, integer)')), false)),

  ('launch-hardening.sql: chat realtime follows the reader''s current school; newer tables revoked',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname='public' and p.proname='is_channel_member' and p.prosrc like '%current_user_school_id%')
    and not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace,
        aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
      where n.nspname='public'
        and c.relname in ('certificates', 'certificate_settings', 'school_admission_settings', 'program_admission_settings')
        and a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated')))),

  ('scheduled-work.sql: scheduled_work_due + run_db_maintenance (run again after 2026-12-24: it also counts due-tomorrow notices and program reminders)',
    exists (select 1 from pg_proc where proname='scheduled_work_due' and prosrc like '%starts_with(e.key%' and prosrc like '%program_%next_dates%')
    and exists (select 1 from pg_proc where proname='run_db_maintenance')),

  ('school-memberships.sql: school_memberships (RLS on) + sync triggers + school_overview_counts()/school_overview_activity() + request details',
    exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname='school_memberships' and c.relrowsecurity)
    and exists (select 1 from pg_trigger where tgname='sq_membership_from_profile')
    and exists (select 1 from pg_trigger where tgname='sq_membership_from_owner')
    and exists (select 1 from pg_trigger where tgname='sq_membership_removed')
    and exists (select 1 from pg_proc where proname='school_overview_counts')
    and exists (select 1 from pg_proc where proname='school_overview_activity')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='school_creation_requests' and column_name='requested_slug')),
  ('zelle-payments.sql: school_payment_methods + manual_payment_reports (RLS on, memo unique per school) + ledger method zelle',
    exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname='school_payment_methods' and c.relrowsecurity)
    and exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname='manual_payment_reports' and c.relrowsecurity)
    and exists (select 1 from pg_indexes where schemaname='public' and indexname='manual_payment_reports_school_memo_key')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='fee_payment_method')
    and exists (select 1 from pg_constraint where conname='tuition_ledger_entries_method_check'
      and pg_get_constraintdef(oid) like '%zelle%')),

  ('attendance-sessions.sql: attendance excused/marked_by/note + attendance_sessions/_audit/_alerts (RLS on) + course schedule + absence setting',
    exists (select 1 from pg_constraint where conname='attendance_status_check'
      and pg_get_constraintdef(oid) like '%excused%')
    and exists (select 1 from pg_constraint where conname='attendance_checkin_method_check'
      and pg_get_constraintdef(oid) like '%call%')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='attendance' and column_name='marked_by')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='attendance' and column_name='join_count')
    and (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relrowsecurity
        and c.relname in ('attendance_sessions', 'attendance_audit', 'attendance_alerts')) = 3
    and exists (select 1 from pg_indexes where schemaname='public' and indexname='attendance_alerts_open_key')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='courses' and column_name='meeting_days')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='school_risk_settings' and column_name='max_consecutive_absences')),
  ('fees-and-tuition.sql: registration_fees (RLS on) + tuition_payments.charge_kind + one registration per student + plan FK set null',
    exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='registration_fees')
    and exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname='registration_fees' and c.relrowsecurity)
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='tuition_payments' and column_name='charge_kind')
    and exists (select 1 from pg_indexes where schemaname='public' and indexname='tuition_payments_one_registration')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='tuition_payments' and column_name='tuition_plan_id' and is_nullable='YES')
    and exists (select 1 from pg_constraint where conname='tuition_payments_tuition_plan_id_fkey'
      and pg_get_constraintdef(oid) like '%ON DELETE SET NULL%')),
  ('assignment-start-dates.sql: assignments/quizzes.available_from + quizzes.due_date + start-before-due checks + scheduled_work_due counts openings',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='assignments' and column_name='available_from')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='assignments' and column_name='open_notified_at')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='quizzes' and column_name='available_from')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='quizzes' and column_name='due_date')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='quizzes' and column_name='open_notified_at')
    and exists (select 1 from pg_constraint where conname='assignments_available_before_due' and convalidated)
    and exists (select 1 from pg_constraint where conname='quizzes_available_before_due' and convalidated)
    and exists (select 1 from pg_proc where proname='scheduled_work_due' and prosrc like '%open_notified_at%')),

  ('program-soft-delete.sql: programs.deleted_at/deleted_by/purge_after + applications.program_name_snapshot + purge_deleted_programs() in run_db_maintenance',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='programs' and column_name='deleted_at')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='programs' and column_name='purge_after')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='programs' and column_name='deleted_by')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='program_name_snapshot')
    and exists (select 1 from pg_constraint where conname='tuition_plans_target_check')
    and not exists (select 1 from pg_constraint where conname='tuition_plans_check')
    and exists (select 1 from pg_proc where proname='purge_program')
    and exists (select 1 from pg_proc where proname='run_db_maintenance' and prosrc like '%purge_deleted_programs%')
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.purge_deleted_programs()'), 'execute'), true)),

  ('schema-drift-fixes-2.sql: forum posted_by + resource file_url/external_url/section/category/visible_to + video_sessions.started_by',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='forum_topics' and column_name='posted_by')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='forum_comments' and column_name='posted_by')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='course_resources' and column_name='section')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='school_resources' and column_name='visible_to')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='video_sessions' and column_name='started_by')
    and exists (select 1 from pg_constraint where conname='school_resources_resource_type_check'
      and pg_get_constraintdef(oid) like '%image%')),

  ('storage-cleanup.sql: find_orphan_storage (service role only) + run_retention_cleanup prunes expired invitations/shares/reminders/calls/digest runs',
    exists (select 1 from pg_proc where proname='find_orphan_storage' and prosecdef)
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.find_orphan_storage(boolean, integer, integer)'), 'execute'), true)
    and not coalesce(has_function_privilege('anon', to_regprocedure('public.find_orphan_storage(boolean, integer, integer)'), 'execute'), true)
    and exists (select 1 from pg_proc where proname='run_retention_cleanup' and prosrc like '%invitations_deleted%')),
  ('school-archive-expiry.sql: purge_expired_school_archives (service role only) called from run_db_maintenance',
    exists (select 1 from pg_proc where proname='purge_expired_school_archives' and prosecdef)
    and exists (select 1 from pg_proc where proname='run_db_maintenance' and prosrc like '%purge_expired_school_archives%')),

  ('final-fixes.sql: archived_course_grades (server only) + grades kept before any course delete + purge_program keeps them',
    exists (select 1 from information_schema.tables where table_schema='public' and table_name='archived_course_grades')
    and not has_table_privilege('authenticated', 'public.archived_course_grades', 'select')
    and not has_table_privilege('anon', 'public.archived_course_grades', 'select')
    and exists (select 1 from pg_trigger where tgname='courses_keep_grades' and tgrelid=to_regclass('public.courses'))
    and exists (select 1 from pg_proc where proname='purge_program' and prosrc like '%archive_course_grades%')),

  ('final-fixes.sql: one tuition charge per student and plan (if this is false, see the NOTICE the file printed)',
    exists (select 1 from pg_indexes where schemaname='public' and indexname='tuition_payments_one_per_plan')),
  ('platform-supervisor.sql: platform_supervisor role + platform_supervisor_permissions (server only) + purge/membership functions keep supervisors',
    exists (select 1 from pg_constraint where conname='profiles_role_check'
      and pg_get_constraintdef(oid) like '%platform_supervisor%')
    and exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname='platform_supervisor_permissions' and c.relrowsecurity)
    and not has_table_privilege('authenticated', 'public.platform_supervisor_permissions', 'select')
    and not has_table_privilege('anon', 'public.platform_supervisor_permissions', 'select')
    and exists (select 1 from pg_proc where proname='purge_test_users' and prosrc like '%platform_supervisor%')
    and exists (select 1 from pg_proc where proname='sq_membership_removed' and prosrc like '%platform_supervisor%')),

  ('prior-grades.sql: prior_course_grades (server only, one row per student+course+term) + invitations.email_status / parent_emails',
    exists (select 1 from information_schema.tables where table_schema='public' and table_name='prior_course_grades')
    and not has_table_privilege('authenticated', 'public.prior_course_grades', 'select')
    and not has_table_privilege('anon', 'public.prior_course_grades', 'select')
    and exists (select 1 from pg_constraint where conname='prior_course_grades_one_per_term')
    and exists (select 1 from pg_trigger where tgname='prior_course_grades_keys' and tgrelid=to_regclass('public.prior_course_grades'))
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='invitations' and column_name='email_status')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='invitations' and column_name='parent_emails')),

  ('rc-security-fixes.sql: expiry purge re-checks each school before purging + SECURITY DEFINER functions pin search_path (pg_temp last), sign-up triggers not callable by clients',
    exists (select 1 from pg_proc where proname='purge_expired_school_archives' and prosrc like '%for update%')
    and not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname='public' and p.prosecdef
        and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%pg_temp'))
    and not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname='public' and p.proname in ('handle_new_user', 'handle_new_user_email', 'handle_auth_user_email_update', 'handle_role_change_id', 'generate_internal_email')
        and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))),
  ('rc-functional-fixes.sql: applicant message kept + answers keep their question when it is removed from the form',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='applicant_message')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='application_form_responses' and column_name='field_label')
    and exists (select 1 from pg_constraint
      where conrelid=to_regclass('public.application_form_responses') and contype='f'
        and confrelid=to_regclass('public.application_form_fields') and confdeltype='n')),
  ('chat-typing.sql: chat_typing_channel_id()',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='chat_typing_channel_id')),
  ('final-fixes.sql: courses_keep_grades_before_delete() trigger function (grades kept when a course is deleted)',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='courses_keep_grades_before_delete')),
  ('launch-hardening.sql + rls-lockdown.sql: can_view_chat_message(), can_view_forum_topic(), current_user_role()',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='can_view_chat_message')
    and exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='can_view_forum_topic')
    and exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='current_user_role')),
  ('supabase-keepalive.sql: keepalive table + keepalive_ping()',
    to_regclass('public.keepalive') is not null
    and exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='keepalive_ping')),
  ('user-activity.sql: activity_daily_counts(), activity_unique_counts()',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='activity_daily_counts')
    and exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='activity_unique_counts')),

  ('apply-first-join.sql: guest applications (verified email, hashed status link) + application_email_codes (server only)',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='applicant_email')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='status_token_hash')
    and exists (select 1 from pg_constraint
      where conrelid=to_regclass('public.student_applications') and conname='student_applications_guest_verified_check')
    and to_regclass('public.student_applications_status_token_key') is not null
    and to_regclass('public.application_email_codes') is not null
    and exists (select 1 from pg_class where oid=to_regclass('public.application_email_codes') and relrowsecurity)
    and coalesce(not has_table_privilege('anon', to_regclass('public.application_email_codes'), 'select'), false)
    and coalesce(not has_table_privilege('authenticated', to_regclass('public.application_email_codes'), 'select'), false)),

  ('flexible-installments.sql: tuition_plans.installment_mode + balance_due_date, payment_method flexible, tuition_installments_due_date_guard()',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='tuition_plans' and column_name='installment_mode')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='tuition_plans' and column_name='balance_due_date')
    and exists (select 1 from pg_constraint
      where conrelid=to_regclass('public.tuition_plans') and conname='tuition_plans_flexible_shape_check')
    and exists (select 1 from pg_constraint
      where conrelid=to_regclass('public.tuition_plans') and conname='tuition_plans_balance_due_date_check')
    and exists (select 1 from pg_constraint
      where conrelid=to_regclass('public.tuition_payments') and conname='tuition_payments_payment_method_check'
        and pg_get_constraintdef(oid) like '%flexible%')
    and exists (select 1 from pg_constraint
      where conrelid=to_regclass('public.tuition_payments') and conname='tuition_payments_flexible_count_check')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='tuition_installments' and column_name='due_date' and is_nullable='YES')
    and to_regprocedure('public.tuition_installments_due_date_guard()') is not null
    and exists (select 1 from pg_trigger
      where tgrelid=to_regclass('public.tuition_installments') and tgname='tuition_installments_due_date_guard' and not tgisinternal)),
  ('student-isolation.sql: program chat follows the student''s active courses; Deleted programs close their chat and forum (is_channel_member, can_view_forum_topic)',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname='public' and p.proname='is_channel_member' and p.prosrc like '%sq-student-isolation%')
    and exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname='public' and p.proname='can_view_forum_topic' and p.prosrc like '%sq-student-isolation%')
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.is_channel_member(uuid)'), 'execute'), false)
    and coalesce(has_function_privilege('authenticated', to_regprocedure('public.can_view_forum_topic(uuid)'), 'execute'), false)),
  ('course-delete.sql: purge_course() (keeps grades for transcripts and payments) service role only; removed people no longer hold active enrollments',
    to_regprocedure('public.purge_course(uuid)') is not null
    and exists (select 1 from pg_proc where proname='purge_course' and prosrc like '%archive_course_grades%' and prosecdef)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.purge_course(uuid)'), 'execute'), false)
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.purge_course(uuid)'), 'execute'), false)),

  ('platform-view-sessions.sql: platform_view_sessions (View school read only; server only, short-lived)',
    to_regclass('public.platform_view_sessions') is not null
    and to_regclass('public.platform_view_sessions_token_hash_key') is not null
    and exists (select 1 from pg_class where oid=to_regclass('public.platform_view_sessions') and relrowsecurity)
    and exists (select 1 from pg_constraint
      where conrelid=to_regclass('public.platform_view_sessions') and conname='platform_view_sessions_expiry_check')
    and coalesce(not has_table_privilege('anon', to_regclass('public.platform_view_sessions'), 'select'), false)
    and coalesce(not has_table_privilege('authenticated', to_regclass('public.platform_view_sessions'), 'select'), false)),
  ('platform-analytics.sql: platform_school_figures(), platform_school_monthly() (server only)',
    to_regprocedure('public.platform_school_figures(uuid[], date, date, date)') is not null
    and to_regprocedure('public.platform_school_monthly(uuid[], date, date)') is not null
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.platform_school_figures(uuid[], date, date, date)'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.platform_school_monthly(uuid[], date, date)'), 'execute'), false)),
  ('notifications-delivery.sql: notifications.school_id (cascade with the school), notification_events, claim_notification_event, prune_notification_events',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='notifications' and column_name='school_id')
    and exists (select 1 from pg_constraint
      where conrelid=to_regclass('public.notifications') and conname='notifications_school_id_fkey' and confdeltype='c')
    and to_regclass('public.notifications_school_id_idx') is not null
    and to_regclass('public.notifications_user_unread_idx') is not null
    and to_regclass('public.notification_events') is not null
    and to_regclass('public.notification_events_created_idx') is not null
    and coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.notification_events')), false)
    and to_regprocedure('public.claim_notification_event(text, integer)') is not null
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.claim_notification_event(text, integer)'), 'execute'), false)
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.claim_notification_event(text, integer)'), 'execute'), false)
    and to_regprocedure('public.prune_notification_events(integer)') is not null
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.prune_notification_events(integer)'), 'execute'), false)),

  ('school-profile.sql: schools.description + website + country',
    exists (select 1 from information_schema.columns where table_schema='public' and table_name='schools' and column_name='description')
    and exists (select 1 from information_schema.columns where table_schema='public' and table_name='schools' and column_name='website')
    and exists (select 1 from information_schema.columns where table_schema='public' and table_name='schools' and column_name='country')),
  ('standalone-enrollment.sql: stand-alone course enrollments (student_applications.kind, enroll_course_id, one live enrollment per person and course)',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='kind')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='enroll_course_id')
    and exists (select 1 from pg_constraint
      where conrelid=to_regclass('public.student_applications') and conname='student_applications_kind_check')
    and exists (select 1 from pg_constraint
      where conrelid=to_regclass('public.student_applications') and conname='student_applications_enrollment_shape_check')
    and to_regclass('public.student_applications_enroll_course_idx') is not null
    and to_regclass('public.student_applications_one_enrollment_per_account') is not null
    and to_regclass('public.student_applications_one_enrollment_per_email') is not null),
  ('application-form-types.sql: application form fields accept paragraph, dropdown and number',
    coalesce((select pg_get_constraintdef(oid) like '%paragraph%' and pg_get_constraintdef(oid) like '%dropdown%' and pg_get_constraintdef(oid) like '%number%'
      from pg_constraint where conrelid = to_regclass('public.application_form_fields') and conname = 'application_form_fields_field_type_check'), false)),
  ('chat-direct-channels.sql: one direct conversation per pair of people per school (chat_channels.direct_key, unique)',
    exists (select 1 from information_schema.columns where table_schema='public' and table_name='chat_channels' and column_name='direct_key')
    and coalesce((select indisunique from pg_index where indexrelid = to_regclass('public.chat_channels_direct_key_idx')), false)),
  ('email-code-limits.sql: email codes remember who asked (requester_hash) and count strangers'' guesses apart (foreign_attempts)',
    exists (select 1 from information_schema.columns where table_schema='public' and table_name='application_email_codes' and column_name='requester_hash')
    and exists (select 1 from information_schema.columns where table_schema='public' and table_name='application_email_codes' and column_name='foreign_attempts')
    and exists (select 1 from pg_constraint where conrelid=to_regclass('public.application_email_codes') and conname='application_email_codes_foreign_attempts_check')
    and to_regclass('public.application_email_codes_requester_idx') is not null),
  ('school-request-email-codes.sql: requesters, owners and admins confirm the sign-in email with a code (purpose, account_id, email_verified_at, profiles.email_verified_*)',
    exists (select 1 from information_schema.columns where table_schema='public' and table_name='application_email_codes' and column_name='purpose')
    and exists (select 1 from information_schema.columns where table_schema='public' and table_name='application_email_codes' and column_name='account_id')
    and exists (select 1 from pg_constraint where conrelid=to_regclass('public.application_email_codes') and conname='application_email_codes_purpose_check')
    and to_regclass('public.application_email_codes_account_idx') is not null
    and exists (select 1 from information_schema.columns where table_schema='public' and table_name='school_creation_requests' and column_name='email_verified_at')
    and exists (select 1 from information_schema.columns where table_schema='public' and table_name='profiles' and column_name='email_verified_at')
    and exists (select 1 from information_schema.columns where table_schema='public' and table_name='profiles' and column_name='email_verified_address')),
  ('role-permission-rls.sql: role_feature_on(text), closed to visitors, asked by the six live-update policies (chat x4, internal messages, forum comments)',
    to_regprocedure('public.role_feature_on(text)') is not null
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.role_feature_on(text)'), 'execute'), false)
    and coalesce(has_function_privilege('authenticated', to_regprocedure('public.role_feature_on(text)'), 'execute'), false)
    and (select count(*) from pg_policies where schemaname = 'public' and qual like '%role_feature_on%'
          and policyname in ('lockdown_internal_messages_select_party', 'lockdown_chat_messages_select_member', 'lockdown_chat_channel_members_select_member',
                             'lockdown_chat_calls_select_member', 'lockdown_chat_message_reactions_select_member', 'lockdown_forum_comments_select_visible')) = 6),
  ('owner-powers.sql: school_owner_power_grants (RLS on, closed to the browser roles) and the four triggers that keep a grant to a current admin and end it on a demotion, a suspension or a new owner',
    to_regclass('public.school_owner_power_grants') is not null
    and coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.school_owner_power_grants')), false)
    and coalesce(not has_table_privilege('anon', to_regclass('public.school_owner_power_grants'), 'select'), false)
    and coalesce(not has_table_privilege('authenticated', to_regclass('public.school_owner_power_grants'), 'select, insert, update, delete'), false)
    and to_regprocedure('public.sq_owner_power_grant_check()') is not null
    and (select count(*) from pg_trigger where not tgisinternal and tgname in ('sq_owner_power_grant_check', 'sq_owner_power_grants_end_member', 'sq_owner_power_grants_end_account', 'sq_owner_power_grants_end_owner')) = 4),
  ('membership-lifecycle.sql (run again after 2026-12-24): a school can''t delete for good an account another school holds records of (sq_purge_member_other_schools)',
    exists (select 1 from pg_proc where proname='sq_purge_member' and pronamespace='public'::regnamespace and prosrc like '%sq_purge_member_other_schools%' and prosrc like '%sq_held_by_other_school%')),
  ('membership-lifecycle.sql: every table that points at a person is classified for a school''s delete (sq_person_links has no UNKNOWN; a new table must be added to its list or carry a school)',
    to_regprocedure('public.sq_person_links()') is not null
    and to_regprocedure('public.sq_row_school_sql(regclass,text,integer)') is not null
    and to_regprocedure('public.sq_held_by_other_school(uuid,uuid)') is not null
    -- Asked as text, so a database without the function answers false here instead of stopping the whole check.
    and case when to_regprocedure('public.sq_person_links()') is null then false
             else (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.sq_person_links() l where l.kind = ''UNKNOWN''', false, true, '')))[1]::text = '0' end),
  ('membership-lifecycle.sql: switching school and changing a role are one step each (sq_set_active_school, sq_set_member_role, closed to the browser); losing a membership moves to an open school and takes Test Mode off; one General chat channel per school (chat_channels.school_default, unique)',
    to_regprocedure('public.sq_set_active_school(uuid, uuid)') is not null
    and to_regprocedure('public.sq_set_member_role(uuid, uuid, text, boolean)') is not null
    and to_regprocedure('public.sq_remove_membership(uuid, uuid)') is not null
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.sq_remove_membership(uuid, uuid)'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.sq_purge_member(uuid, uuid)'), 'execute'), false)
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.sq_purge_member(uuid, uuid)'), 'execute'), false)
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.sq_remove_membership(uuid, uuid)'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.sq_set_active_school(uuid, uuid)'), 'execute'), false)
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.sq_set_active_school(uuid, uuid)'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.sq_set_member_role(uuid, uuid, text, boolean)'), 'execute'), false)
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.sq_set_member_role(uuid, uuid, text, boolean)'), 'execute'), false)
    and coalesce((select prosrc like '%for update%' from pg_proc where oid = to_regprocedure('public.sq_set_active_school(uuid, uuid)')), false)
    and coalesce((select prosrc like '%test_mode_enabled%' and prosrc like '%is_active%' from pg_proc where oid = to_regprocedure('public.sq_membership_removed()')), false)
    and exists (select 1 from pg_trigger where tgname = 'sq_membership_removed' and tgrelid = to_regclass('public.school_memberships'))
    and exists (select 1 from information_schema.columns where table_schema='public' and table_name='chat_channels' and column_name='school_default')
    and to_regclass('public.chat_channels_school_default_idx') is not null
    and (to_regclass('public.school_deletion_requests') is null or to_regclass('public.school_deletion_requests_one_pending') is not null)),
  ('audit-log-school.sql: each audit row carries the school it happened in (school_id, index); a school reads its own rows only',
    exists (select 1 from information_schema.columns where table_schema='public' and table_name='platform_audit_log' and column_name='school_id')
    and to_regclass('public.platform_audit_log_school_idx') is not null),
  ('internal-email-unique.sql: one internal address per account (duplicates suffixed, unique index on lower(internal_email)), same-name sign-ups take turns in generate_internal_email',
    to_regclass('public.profiles_internal_email_lower_key') is not null
    and coalesce((select indisunique from pg_index where indexrelid = to_regclass('public.profiles_internal_email_lower_key')), false)
    and not exists (select 1 from public.profiles where internal_email is not null group by lower(internal_email) having count(*) > 1)
    and to_regprocedure('public.generate_internal_email(text, text)') is not null
    and coalesce((select prosrc like '%pg_advisory_xact_lock%' and prosrc like '%lower(coalesce(p_first_name%' from pg_proc where oid = to_regprocedure('public.generate_internal_email(text, text)')), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.generate_internal_email(text, text)'), 'execute'), false)
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.generate_internal_email(text, text)'), 'execute'), false)
    and coalesce((select prosrc like '%unique_violation%' and prosrc like '%generate_internal_email%' from pg_proc where oid = to_regprocedure('public.handle_new_user()')), false)),
  ('ownership-transfer.sql: transfer codes (encrypted, versioned, spent_at) and pending transfers (one per school), atomic accept / wrong-code / support override, closed to the browser',
    to_regclass('public.school_transfer_codes') is not null
    and to_regclass('public.school_ownership_transfers') is not null
    and exists (select 1 from information_schema.columns where table_schema='public' and table_name='school_transfer_codes' and column_name='spent_at')
    and exists (select 1 from information_schema.columns where table_schema='public' and table_name='school_ownership_transfers' and column_name='wrong_attempts')
    and coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.school_transfer_codes')), false)
    and coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.school_ownership_transfers')), false)
    and coalesce(not has_table_privilege('authenticated', to_regclass('public.school_transfer_codes'), 'select'), false)
    and coalesce(not has_table_privilege('anon', to_regclass('public.school_transfer_codes'), 'select'), false)
    and coalesce(not has_table_privilege('authenticated', to_regclass('public.school_ownership_transfers'), 'select'), false)
    and coalesce(not has_table_privilege('anon', to_regclass('public.school_ownership_transfers'), 'select'), false)
    and to_regclass('public.school_ownership_transfers_one_pending') is not null
    and to_regclass('public.school_ownership_transfers_to_user_idx') is not null
    and to_regprocedure('public.sq_move_school_owner(uuid, uuid)') is not null
    and to_regprocedure('public.sq_role_in_school(uuid, uuid)') is not null
    and to_regprocedure('public.complete_ownership_transfer(uuid, uuid, integer)') is not null
    and to_regprocedure('public.transfer_wrong_code(uuid, uuid, integer)') is not null
    and to_regprocedure('public.override_ownership_transfer(uuid, uuid, uuid)') is not null
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.complete_ownership_transfer(uuid, uuid, integer)'), 'execute'), false)
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.complete_ownership_transfer(uuid, uuid, integer)'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.override_ownership_transfer(uuid, uuid, uuid)'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.transfer_wrong_code(uuid, uuid, integer)'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.sq_move_school_owner(uuid, uuid)'), 'execute'), false)),
  ('ownership-transfer.sql (updated 2026-12-30): a hand-over no longer gets stuck when the new owner opens the school at the same moment',
    (select count(*) = 2 from pg_proc where oid in (to_regprocedure('public.complete_ownership_transfer(uuid, uuid, integer)'), to_regprocedure('public.override_ownership_transfer(uuid, uuid, uuid)')) and prosrc like '%for no key update%')),
  ('member-numbers.sql: a member number per school (school_member_numbers, RLS on, unique ignoring T-/S-), assigned on membership, old role-change ID trigger gone, sign-up makes no ID',
    to_regclass('public.school_member_numbers') is not null
    and coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.school_member_numbers')), false)
    and to_regclass('public.school_member_numbers_number_key') is not null
    and to_regclass('public.school_member_numbers_user_idx') is not null
    and coalesce(not has_table_privilege('authenticated', to_regclass('public.school_member_numbers'), 'select'), false)
    and coalesce(not has_table_privilege('anon', to_regclass('public.school_member_numbers'), 'select'), false)
    and to_regprocedure('public.sq_member_prefix(text)') is not null
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.sq_member_prefix(text)'), 'execute'), false)
    and to_regprocedure('public.sq_school_code(uuid)') is not null
    and to_regprocedure('public.sq_assign_member_number(uuid, uuid, text)') is not null
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.sq_assign_member_number(uuid, uuid, text)'), 'execute'), false)
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.sq_assign_member_number(uuid, uuid, text)'), 'execute'), false)
    and to_regprocedure('public.sq_member_number_on_membership()') is not null
    and exists (select 1 from pg_trigger where tgname = 'sq_member_number_on_membership' and tgrelid = to_regclass('public.school_memberships'))
    and to_regprocedure('public.handle_role_change_id()') is null
    and not exists (select 1 from pg_trigger where tgname = 'on_role_change_update_id')
    and coalesce((select prosrc not like '%unique_student_id%' and prosrc like '%unique_violation%' from pg_proc where oid = to_regprocedure('public.handle_new_user()')), false)),
  ('program-dates.sql: programs.start_date + end_date (both or neither, the finish never before the start) + closed_at',
    (select count(*) = 2 from information_schema.columns
      where table_schema='public' and table_name='programs' and column_name in ('start_date', 'end_date') and data_type = 'date')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='programs' and column_name='closed_at')
    and exists (select 1 from pg_constraint where conname = 'programs_dates_check' and conrelid = to_regclass('public.programs'))),

  ('registration-in-tuition.sql: tuition_plans.registration_included + tuition_payments.part_of_program_id',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='tuition_plans' and column_name='registration_included')
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='tuition_payments' and column_name='part_of_program_id')),

  ('school-assist.sql: platform_view_sessions.mode (School assist), fixed once the session starts',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='platform_view_sessions' and column_name='mode')
    and exists (select 1 from pg_constraint
      where conrelid=to_regclass('public.platform_view_sessions') and conname='platform_view_sessions_mode_check')
    and exists (select 1 from pg_trigger
      where tgrelid=to_regclass('public.platform_view_sessions') and tgname='platform_view_sessions_mode_fixed')
    and to_regprocedure('public.sq_view_session_mode_fixed()') is not null),

  ('school-live-view.sql: school_presence and school_change_log (who is online and recent changes in School assist)',
    to_regclass('public.school_presence') is not null
    and to_regclass('public.school_change_log') is not null
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='school_change_log' and column_name='item_count')),

  ('sponsorship-donations.sql: school_giving_settings, program_sponsor_minimums, application_sponsors and donations',
    to_regclass('public.school_giving_settings') is not null
    and to_regclass('public.program_sponsor_minimums') is not null
    and to_regclass('public.application_sponsors') is not null
    and to_regclass('public.donations') is not null
    and to_regclass('public.donations_payment_intent_key') is not null
    and exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='sponsored')),

  ('admission-payments.sql: admission_payment_settings, admission_payments and the admission_payments owner power',
    to_regclass('public.admission_payment_settings') is not null
    and to_regclass('public.admission_payments') is not null
    and to_regclass('public.admission_payments_intent_key') is not null
    and exists (select 1 from pg_constraint
      where conrelid = to_regclass('public.school_owner_power_grants') and contype = 'c'
        and pg_get_constraintdef(oid) like '%admission_payments%')),

  ('application-fee-refunds.sql: student_applications.fee_refunded_cents (application fees refunded in Stripe)',
    exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='student_applications' and column_name='fee_refunded_cents')
    and exists (select 1 from pg_constraint
      where conrelid = to_regclass('public.student_applications') and conname = 'student_applications_fee_refunded_check')
    and to_regclass('public.student_applications_fee_intent_idx') is not null),

  ('payment-disputes.sql: payment_disputes and school_member_suspensions (RLS on, closed to the browser); a person their school suspended reads nothing directly either',
    (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname in ('payment_disputes', 'school_member_suspensions') and c.relrowsecurity) = 2
    and coalesce(not has_table_privilege('authenticated', to_regclass('public.payment_disputes'), 'select, insert, update, delete'), false)
    and coalesce(not has_table_privilege('authenticated', to_regclass('public.school_member_suspensions'), 'select, insert, update, delete'), false)
    and (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('current_user_role', 'current_user_school_id') and prosrc like '%school_member_suspensions%') = 2),

  ('quiz-attempt-start.sql: sq_start_quiz_attempt (one attempt per start, under a lock), not callable by browsers',
    to_regprocedure('public.sq_start_quiz_attempt(uuid, uuid, integer, jsonb)') is not null
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.sq_start_quiz_attempt(uuid, uuid, integer, jsonb)'), 'execute'), true)
    and not coalesce(has_function_privilege('anon', to_regprocedure('public.sq_start_quiz_attempt(uuid, uuid, integer, jsonb)'), 'execute'), true)),

  ('help-sessions.sql: help sessions between people of a school (six tables closed to the browser, the code check under a lock)',
    (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname in ('help_settings', 'help_sessions', 'help_grants', 'help_actions', 'help_shots', 'help_frames') and c.relrowsecurity
        and not has_table_privilege('authenticated', c.oid, 'select, insert, update, delete')
        and not has_table_privilege('anon', c.oid, 'select, insert, update, delete')) = 6
    and to_regclass('public.help_sessions_helped_open') is not null
    and to_regprocedure('public.sq_help_person_gone()') is not null
    and to_regprocedure('public.sq_help_use_grant(uuid, text)') is not null
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.sq_help_enter(uuid, uuid, text, text, integer)'), 'execute'), true)),

  ('help-sessions-safety.sql: a recent picture of the helper''s screen, the two roles, and View as sessions told apart',
    (select count(*) from information_schema.columns where table_schema='public' and table_name='help_sessions' and column_name in ('helper_screen_at', 'helped_role', 'helper_role')) = 3
    and exists (select 1 from information_schema.columns where table_schema='public' and table_name='school_change_log' and column_name='help_session')
    and coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.view_as_sessions')), false)
    and coalesce(not has_table_privilege('authenticated', to_regclass('public.view_as_sessions'), 'select, insert, update, delete'), false)
    and coalesce(not has_table_privilege('anon', to_regclass('public.view_as_sessions'), 'select, insert, update, delete'), false)),

  ('platform-feature-analytics.sql: platform_feature_figures() (server only)',
    to_regprocedure('public.platform_feature_figures(uuid[], date, date)') is not null
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.platform_feature_figures(uuid[], date, date)'), 'execute'), true)
    and not coalesce(has_function_privilege('anon', to_regprocedure('public.platform_feature_figures(uuid[], date, date)'), 'execute'), true)),

  ('platform-controls.sql: platform announcements and the Health page''s counts (three tables and three functions, server only)',
    (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname in ('platform_announcements', 'platform_announcement_people', 'platform_health_log') and c.relrowsecurity
        and not has_table_privilege('authenticated', c.oid, 'select, insert, update, delete')
        and not has_table_privilege('anon', c.oid, 'select, insert, update, delete')) = 3
    and (select count(*) from unnest(array[to_regprocedure('public.sq_note_health(jsonb)'), to_regprocedure('public.sq_health_summary(timestamptz)'), to_regprocedure('public.sq_announcement_counts(uuid[])')]) f(p)
      where p is not null and not has_function_privilege('authenticated', p, 'execute') and not has_function_privilege('anon', p, 'execute')) = 3),

  ('view-as-credentials.sql: no new password or e-mail while someone views the account; views end by themselves',
    exists (select 1 from pg_trigger where tgname='sq_no_new_credentials_in_view' and tgrelid=to_regclass('auth.users') and tgenabled <> 'D' and tgdeferrable and tginitdeferred)
    and exists (select 1 from pg_trigger where tgname='sq_view_sign_in_ended' and tgrelid=to_regclass('auth.sessions') and tgenabled <> 'D')
    and exists (select 1 from information_schema.columns where table_schema='public' and table_name='view_as_sessions' and column_name='ended_xact')
    and to_regprocedure('public.end_view_sign_ins(uuid, interval)') is not null
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.end_view_sign_ins(uuid, interval)'), 'execute'), true)
    and not coalesce(has_function_privilege('anon', to_regprocedure('public.end_view_sign_ins(uuid, interval)'), 'execute'), true)),

  ('view-as-standing.sql: a view ends when its viewer or the person viewed changes (role, school, suspension, Test Mode, owner)',
    to_regprocedure('public.sq_end_views(uuid, uuid, boolean)') is not null
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.sq_end_views(uuid, uuid, boolean)'), 'execute'), true)
    and not coalesce(has_function_privilege('anon', to_regprocedure('public.sq_end_views(uuid, uuid, boolean)'), 'execute'), true)
    and exists (select 1 from pg_trigger where tgname='sq_views_end_member' and tgrelid=to_regclass('public.school_memberships') and tgenabled <> 'D')
    and exists (select 1 from pg_trigger where tgname='sq_views_end_account' and tgrelid=to_regclass('public.profiles') and tgenabled <> 'D')
    and exists (select 1 from pg_trigger where tgname='sq_views_end_deleted' and tgrelid=to_regclass('public.profiles') and tgenabled <> 'D')
    and exists (select 1 from pg_trigger where tgname='sq_views_end_owner' and tgrelid=to_regclass('public.schools') and tgenabled <> 'D')
    and exists (select 1 from pg_trigger where tgname='sq_views_end_owner' and tgrelid=to_regclass('public.school_owner_power_grants') and tgenabled <> 'D')
    and exists (select 1 from pg_trigger where tgname='sq_views_end_closed_out' and tgrelid=to_regclass('public.school_member_suspensions') and tgenabled <> 'D')
    and to_regprocedure('public.sq_view_before(uuid)') is not null
    and to_regprocedure('public.sq_view_after(uuid, uuid, jsonb)') is not null
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.sq_view_before(uuid)'), 'execute'), true)
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.sq_view_after(uuid, uuid, jsonb)'), 'execute'), true)
    and exists (select 1 from information_schema.columns where table_schema='public' and table_name='school_change_log' and column_name='view_as')),

  ('view-as-standing.sql: an ended view reads nothing more from the database, live updates or files',
    to_regprocedure('public.sq_sign_in_open()') is not null
    and not exists (select 1 from unnest(array['public.chat_calls', 'public.chat_channel_members', 'public.chat_message_reactions', 'public.chat_messages', 'public.courses', 'public.forum_comments',
        'public.internal_messages', 'public.notifications', 'public.profiles', 'realtime.messages', 'storage.objects']) x(t)
      where to_regclass(x.t) is not null
        and not exists (select 1 from pg_policies p where p.policyname='sq_ended_views_out' and p.permissive='RESTRICTIVE' and p.cmd='ALL' and p.schemaname || '.' || p.tablename = x.t))),

  ('view-as-standing.sql: no code app or other new way to sign in added from a view (false: switch multi-factor sign-in off in Supabase, Authentication, Multi-Factor)',
    to_regprocedure('public.sq_no_new_way_in_from_view()') is not null
    and not exists (select 1 from unnest(array['auth.mfa_factors', 'auth.identities', 'auth.webauthn_credentials']) x(t)
      where to_regclass(x.t) is not null
        and exists (select 1 from pg_attribute a where a.attrelid = to_regclass(x.t) and a.attname = 'user_id' and not a.attisdropped)
        and not exists (select 1 from pg_trigger g where g.tgname='sq_no_new_way_in_from_view' and g.tgrelid = to_regclass(x.t) and g.tgenabled <> 'D'))),

  ('school-money-records.sql: the books of a deleted school kept for its owner; no deletion while money is owed or held',
    (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname in ('school_money_records', 'school_money_record_rows') and c.relrowsecurity
        and not has_table_privilege('authenticated', c.oid, 'select, insert, update, delete')
        and not has_table_privilege('anon', c.oid, 'select, insert, update, delete')) = 2
    and exists (select 1 from pg_proc where proname='purge_school' and pronamespace='public'::regnamespace and prosrc like '%keep_school_money_records%' and prosrc like '%money_owed%')
    and exists (select 1 from pg_proc where proname='purge_expired_school_archives' and pronamespace='public'::regnamespace and prosrc like '%raise warning%')
    and to_regprocedure('public.sq_money_owed(uuid, uuid)') is not null
    and to_regprocedure('public.sq_book_name(uuid)') is not null
    and to_regprocedure('public.sq_student_balances(uuid, uuid)') is not null
    and to_regprocedure('public.sq_books_totals(jsonb)') is not null
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.purge_account(uuid)'), 'execute'), true)
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.sq_money_owed(uuid, uuid)'), 'execute'), true)
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.sq_school_books(uuid, text)'), 'execute'), true)
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.keep_school_money_records(uuid)'), 'execute'), true)),

  ('deleted-graded-work.sql: students'' work on a deleted quiz, assignment, course or program kept for the school''s admins',
    (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname='public' and c.relname in ('deleted_graded_work', 'deleted_graded_work_students') and c.relrowsecurity
        and not has_table_privilege('authenticated', c.oid, 'select, insert, update, delete')
        and not has_table_privilege('anon', c.oid, 'select, insert, update, delete')) = 2
    and (select count(*) from pg_proc where proname in ('purge_course', 'purge_program', 'courses_keep_grades_before_delete') and pronamespace='public'::regnamespace and prosrc like '%keep_graded_work_of_courses%') = 3
    and to_regprocedure('public.delete_graded_work(text, uuid, uuid, boolean)') is not null
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.delete_graded_work(text, uuid, uuid, boolean)'), 'execute'), true)
    and not coalesce(has_function_privilege('anon', to_regprocedure('public.delete_graded_work(text, uuid, uuid, boolean)'), 'execute'), true)
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.keep_graded_work(text, uuid[], text, uuid)'), 'execute'), true)),

  ('unpublished-quizzes.sql: an unpublished quiz counts in no kept grade (archive_course_grades)',
    exists (select 1 from pg_proc where oid = to_regprocedure('public.archive_course_grades(uuid[],text)') and prosrc like '%q.is_published is true%')),

  ('chat-delete-for-me.sql: a direct conversation is deleted for oneself only (server-only table, read rule for realtime)',
    coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.chat_direct_hides')), false)
    and coalesce(not has_table_privilege('authenticated', to_regclass('public.chat_direct_hides'), 'select, insert, update, delete'), false)
    and coalesce(not has_table_privilege('anon', to_regclass('public.chat_direct_hides'), 'select, insert, update, delete'), false)
    and exists (select 1 from pg_policies where schemaname='public' and tablename='chat_messages' and policyname='lockdown_chat_messages_select_member' and qual like '%sq_chat_not_cleared%')),

  ('course-leavers.sql: the grades of a student who left a course, kept for a year (server only)',
    coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.course_leavers')), false)
    and coalesce(not has_table_privilege('authenticated', to_regclass('public.course_leavers'), 'select, insert, update, delete'), false)
    and coalesce(not has_table_privilege('anon', to_regclass('public.course_leavers'), 'select, insert, update, delete'), false)
    and exists (select 1 from pg_trigger where tgname = 'course_leaver_kept' and tgrelid = to_regclass('public.course_enrollments'))
    and to_regprocedure('public.sq_course_leaver_kept()') is not null
    and not coalesce(has_function_privilege('authenticated', to_regprocedure('public.sq_course_grades_now(uuid, uuid)'), 'execute'), true)),

  ('parent-memberships.sql: parents who accepted a school''s invitation belong to it',
    not exists (
      select 1 from public.parent_student_links l
        join public.profiles p on p.id = l.parent_id and coalesce(p.role, '') not in ('super_admin', 'platform_supervisor')
        join public.invitations i on lower(i.email) = lower(p.email) and i.role = 'parent' and i.status = 'accepted'
         and (i.student_id is null or i.student_id = l.student_id)
        join public.school_memberships c on c.user_id = l.student_id and c.school_id = i.school_id and c.role = 'student'
       where not exists (select 1 from public.school_memberships m where m.user_id = p.id and m.school_id = i.school_id)
         and not exists (select 1 from public.platform_audit_log a
              where a.action = 'user.removed_from_school' and a.target_id::text = p.id::text
                and a.metadata ->> 'schoolId' = i.school_id::text and a.created_at >= coalesce(i.accepted_at, i.created_at))))
  , ('foreign-key-indexes-2.sql: every foreign key column in public leads an index (deleting a row no longer reads whole tables; run it again after any later file that adds a foreign key)',
    not exists (
      select 1 from pg_constraint c
        join pg_class cl on cl.oid = c.conrelid and cl.relkind = 'r'
       where c.contype = 'f' and c.connamespace = 'public'::regnamespace and array_length(c.conkey, 1) = 1
         and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1])))
  , ('live-door-switches.sql: the live-update door follows the platform''s switch for the school, a school that is switched off and a suspended account',
    exists (select 1 from pg_proc where oid = to_regprocedure('public.role_feature_on(text)') and prosrc like '%enabled_features%' and prosrc like '%is_suspended%')
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.role_feature_on(text)'), 'execute'), false))
  , ('application-waitlist.sql: the "tell me when applications open" list (closed to the browser), opening on a date chosen ahead, and the school''s own words',
    to_regclass('public.application_waitlist') is not null and to_regclass('public.application_waitlist_waiting_key') is not null
    and coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.application_waitlist')), false)
    and not exists (select 1 from information_schema.role_table_grants where table_schema = 'public' and table_name = 'application_waitlist' and grantee in ('anon', 'authenticated'))
    and to_regprocedure('public.claim_application_waitlist(integer)') is not null
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.claim_application_waitlist(integer)'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.claim_application_waitlist(integer)'), 'execute'), false)
    and to_regprocedure('public.sq_forget_waitlist()') is not null
    and exists (select 1 from pg_trigger where tgname = 'profiles_forget_waitlist' and not tgisinternal)
    and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'schools' and column_name = 'applications_open_at')
    and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'programs' and column_name = 'opens_at')
    and (select count(*) = 4 from information_schema.columns where table_schema = 'public' and table_name = 'school_admission_settings' and column_name in ('waitlist_title', 'waitlist_message', 'waitlist_email_subject', 'waitlist_email_message')))
  , ('server-table-access.sql: the API itself may use every table and function (Supabase no longer opens new ones by itself)',
    not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v')
                 and not (has_table_privilege('service_role', c.oid, 'select') and has_table_privilege('service_role', c.oid, 'insert')
                      and has_table_privilege('service_role', c.oid, 'update') and has_table_privilege('service_role', c.oid, 'delete')))
    and not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and not has_function_privilege('service_role', p.oid, 'execute'))
    and not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
                     and (has_sequence_privilege('anon', c.oid, 'usage') or has_sequence_privilege('authenticated', c.oid, 'usage'))))
  , ('payment-qr-door.sql: only the owner, or an admin they allow, replaces the Zelle QR code in storage; a tester''s view deletes no file',
    exists (select 1 from pg_proc where oid = to_regprocedure('public.sq_storage_change_allowed(text, boolean)') and prosecdef and prosrc like '%payouts%' and prosrc like '%by_super_admin%')
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.sq_storage_change_allowed(text, boolean)'), 'execute'), false)
    and coalesce(has_function_privilege('authenticated', to_regprocedure('public.sq_storage_change_allowed(text, boolean)'), 'execute'), false)
    and (select count(*) = 3 from pg_policies where schemaname = 'storage' and tablename = 'objects' and permissive = 'RESTRICTIVE' and policyname like 'sq\_storage\_change\_allowed\_%'))
  , ('courses-door.sql: a suspended or deleted school''s courses can''t be read straight from the database',
    exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'courses' and policyname = 'lockdown_courses_select_staff' and qual like '%role_feature_on%')
    and (select count(*) = 1 from pg_policies where schemaname = 'public' and tablename = 'courses' and permissive = 'PERMISSIVE'))
  , ('privacy-year.sql: notices about a deleted account go with it; assistant messages and old e-mail addresses are kept for one year',
    to_regprocedure('public.sq_forget_notices(uuid[])') is not null
    and to_regprocedure('public.sq_forget_notices_trigger()') is not null
    and exists (select 1 from pg_trigger where tgname = 'profiles_forget_notices' and not tgisinternal)
    and to_regprocedure('public.sq_no_addresses(text)') is not null and to_regprocedure('public.sq_no_addresses(jsonb)') is not null
    and to_regprocedure('public.sq_address_print(uuid, text)') is not null
    and to_regprocedure('public.sq_privacy_year()') is not null
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.sq_forget_notices(uuid[])'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.sq_forget_notices(uuid[])'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.sq_privacy_year()'), 'execute'), false)
    and (select count(*) = 2 from pg_proc where pronamespace = 'public'::regnamespace and proname in ('purge_user', 'purge_test_users') and prosrc like '%sq_forget_notices%')
    and exists (select 1 from pg_proc where oid = to_regprocedure('public.run_retention_cleanup()') and prosrc like '%sq_privacy_year%')
    and to_regclass('public.agent_conversations_created_idx') is not null)
  , ('school-time-zone.sql: a time zone per school (and on a request for a new one); finished programs and the books follow the day at the school',
    exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'schools' and column_name = 'time_zone')
    and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'school_creation_requests' and column_name = 'time_zone')
    and coalesce((select prosecdef from pg_proc where oid = to_regprocedure('public.sq_school_zone(uuid)')), false)
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.sq_school_zone(uuid)'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.sq_school_zone(uuid)'), 'execute'), false)
    and coalesce((select prosrc like '%sq_school_zone%' from pg_proc where oid = to_regprocedure('public.scheduled_work_due()')), false)
    and coalesce((select prosrc like '%sq_school_zone%' from pg_proc where oid = to_regprocedure('public.sq_school_books(uuid, text)')), false))
  , ('waiting-quizzes-and-video-length.sql: a quiz waiting for a teacher''s mark counts in no kept grade (archive_course_grades, sq_course_grades_now)',
    exists (select 1 from pg_proc where oid = to_regprocedure('public.archive_course_grades(uuid[],text)') and prosrc like '%not waiting%')
    and exists (select 1 from pg_proc where oid = to_regprocedure('public.sq_course_grades_now(uuid, uuid)') and prosrc like '%not waiting%')
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.archive_course_grades(uuid[],text)'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.sq_course_grades_now(uuid, uuid)'), 'execute'), false))
  , ('waiting-quizzes-and-video-length.sql: course_lessons.video_duration_seconds',
    exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'course_lessons' and column_name = 'video_duration_seconds')
    and exists (select 1 from pg_constraint where conname = 'course_lessons_video_duration_ok'))
  , ('daily-limits.sql: the daily counts of invitations and translations, and of people whose data an account opened; only the API uses them',
    to_regclass('public.daily_use') is not null and to_regclass('public.people_reads') is not null
    and coalesce((select bool_and(relrowsecurity) from pg_class where oid in (to_regclass('public.daily_use'), to_regclass('public.people_reads'))), false)
    and to_regprocedure('public.sq_take_daily(uuid, uuid, text, bigint, bigint)') is not null
    and to_regprocedure('public.sq_note_people(uuid, uuid, bigint[], boolean)') is not null
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.sq_take_daily(uuid, uuid, text, bigint, bigint)'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.sq_take_daily(uuid, uuid, text, bigint, bigint)'), 'execute'), false)
    and coalesce(not has_function_privilege('anon', to_regprocedure('public.sq_note_people(uuid, uuid, bigint[], boolean)'), 'execute'), false)
    and coalesce(not has_function_privilege('authenticated', to_regprocedure('public.sq_note_people(uuid, uuid, bigint[], boolean)'), 'execute'), false)
    and (select count(*) = 2 from pg_indexes where schemaname = 'public' and indexname in ('daily_use_one_idx', 'people_reads_one_idx')))
  , ('receipt-emails.sql: which receipts and refund letters are still to be sent after a restart',
    (select count(*) = 3 from information_schema.columns where table_schema = 'public'
      and (table_name, column_name) in (('tuition_ledger_entries', 'receipt_mail'), ('admission_payments', 'received_mail'), ('admission_payments', 'returned_mail')))
    and to_regclass('public.tuition_ledger_entries_mail_due_idx') is not null and to_regclass('public.admission_payments_mail_due_idx') is not null)
  , ('several-roles.sql: every role a person holds in a school, what was chosen for them in each, switching, and activity per role (closed to the browser)',
    to_regclass('public.school_member_roles') is not null and to_regclass('public.school_member_privileges') is not null
    and coalesce((select bool_and(relrowsecurity) from pg_class where oid in (to_regclass('public.school_member_roles'), to_regclass('public.school_member_privileges'))), false)
    and not exists (select 1 from information_schema.role_table_grants where table_schema = 'public' and table_name in ('school_member_roles', 'school_member_privileges') and grantee in ('anon', 'authenticated'))
    and to_regclass('public.school_member_roles_school_role_idx') is not null and to_regclass('public.school_member_privileges_school_idx') is not null
    and to_regprocedure('public.sq_member_roles_follow()') is not null and to_regprocedure('public.sq_member_role_changed()') is not null
    and (select count(*) = 2 from pg_trigger where not tgisinternal and tgenabled <> 'D' and tgname in ('sq_member_roles_follow', 'sq_member_role_changed'))
    and (select count(*) = 3 from (values (to_regprocedure('public.sq_switch_role(uuid, uuid, text)')), (to_regprocedure('public.sq_add_member_role(uuid, uuid, text, boolean)')),
          (to_regprocedure('public.sq_set_member_roles(uuid, uuid, text[], text[], jsonb, text[], uuid)'))) f(fn)
         where fn is not null and not has_function_privilege('anon', fn, 'execute') and not has_function_privilege('authenticated', fn, 'execute'))
    and coalesce((select prosrc like '%sq-ends-with-the-role%' from pg_proc where oid = to_regprocedure('public.sq_set_member_roles(uuid, uuid, text[], text[], jsonb, text[], uuid)')), false)
    and coalesce((select prosrc like '%several_roles%' from pg_proc where oid = to_regprocedure('public.sq_set_member_role(uuid, uuid, text, boolean)')), false)
    and to_regprocedure('public.activity_totals(uuid, date, date)') is not null
    and to_regclass('public.user_activity_days_user_school_role_day_key') is not null and to_regclass('public.user_activity_days_user_school_day_key') is null)
  , ('several-roles.sql: the functions that asked for "the" role look at every role held, and the live door at what was chosen for the person (false: an older file was run again, run several-roles.sql once more)',
    (select count(*) = 9 from pg_proc where pronamespace = 'public'::regnamespace and prosrc like '%school_member_roles%'
      and proname in ('sq_owner_power_grant_check', 'sq_owner_power_grants_end_member', 'sq_assign_member_number', 'sq_move_school_owner', 'sq_role_in_school',
                      'sq_set_member_role', 'school_overview_counts', 'platform_school_figures', 'sq_member_roles_follow'))
    and coalesce((select prosrc like '%school_member_privileges%' from pg_proc where oid = to_regprocedure('public.role_feature_on(text)')), false)
    and coalesce((select prosrc like '%sq-several-roles%' from pg_proc where oid = to_regprocedure('public.can_view_forum_topic(uuid)')), false)
    and coalesce((select prosrc like '%sq-several-roles%' from pg_proc where oid = to_regprocedure('public.is_channel_member(uuid)')), false)
    and coalesce((select prosrc like '%coalesce(role, %' from pg_proc where oid = to_regprocedure('public.touch_user_activity(uuid, uuid, text)')), false)
    and coalesce((select prosrc like '%group by d.user_id, d.role%' from pg_proc where oid = to_regprocedure('public.activity_people(uuid, date, date, text, text, integer, integer)')), false))
  , ('roles-decisions.sql: someone suspended over a payment is closed out as a student or parent and keeps their work (live chat, files)',
    (select count(*) = 4 from pg_proc where pronamespace = 'public'::regnamespace and prosrc like '%sq-work-roles%' and prosecdef and proconfig::text like '%search_path=public, pg_temp%'
      and proname in ('current_user_role', 'current_user_school_id', 'sq_storage_can_manage_school', 'sq_storage_can_manage_course')))
  , ('roles-decisions.sql: a course code is used once in a school (courses that share one from before keep it)',
    to_regprocedure('public.sq_course_code_key(text)') is not null and to_regprocedure('public.sq_course_code_once()') is not null
    and exists (select 1 from pg_trigger where tgrelid = to_regclass('public.courses') and tgname = 'sq_course_code_once' and tgenabled <> 'D' and not tgisinternal)
    and to_regclass('public.courses_school_code_key_idx') is not null
    and not has_function_privilege('anon', to_regprocedure('public.sq_course_code_once()'), 'execute')
    and not has_function_privilege('authenticated', to_regprocedure('public.sq_course_code_key(text)'), 'execute'))
) as checks(migration, ok)
order by ok asc, migration;
