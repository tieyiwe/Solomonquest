-- Starting a quiz attempt, one at a time per student and quiz.
--
-- The API used to read the student's attempts, compare them with the quiz's
-- attempt limit and then insert a new one. Two starts at the same moment (two
-- tabs, a double tap on a slow phone) both passed the check: a quiz that
-- allows one attempt got several, each with its own draw of bank questions.
--
-- sq_start_quiz_attempt does the check and the insert under a lock for that
-- student and quiz. It answers:
--   { "created": true,  "attempt": {...} }   a new attempt
--   { "created": false, "attempt": {...} }   the attempt already open (resume it)
--   { "created": false, "limit_reached": true }
--
-- It changes no existing row: attempts that are already doubled stay as they
-- are (the newest open one is the one resumed).
--
-- Run in the Supabase SQL editor after question-banks.sql. Safe to run more
-- than once. Until it is run the API starts attempts the old way.

create or replace function public.sq_start_quiz_attempt(
  p_quiz uuid,
  p_student uuid,
  p_limit integer,
  p_drawn jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_open public.quiz_attempts;
  v_new public.quiz_attempts;
  v_count integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('sq_quiz_attempt:' || p_quiz::text || ':' || p_student::text, 0));

  select * into v_open from public.quiz_attempts
   where quiz_id = p_quiz and student_id = p_student and status = 'in_progress'
   order by started_at desc nulls last, id desc
   limit 1;
  if found then
    return jsonb_build_object('created', false, 'attempt', to_jsonb(v_open));
  end if;

  select count(*) into v_count from public.quiz_attempts where quiz_id = p_quiz and student_id = p_student;
  if p_limit is not null and v_count >= p_limit then
    return jsonb_build_object('created', false, 'limit_reached', true);
  end if;

  insert into public.quiz_attempts (quiz_id, student_id, started_at, status, attempt_number, answers, drawn_question_ids)
  values (p_quiz, p_student, now(), 'in_progress', v_count + 1, '{}'::jsonb,
          case when p_drawn is null or jsonb_typeof(p_drawn) <> 'array' or jsonb_array_length(p_drawn) = 0 then null else p_drawn end)
  returning * into v_new;
  return jsonb_build_object('created', true, 'attempt', to_jsonb(v_new));
end;
$$;

revoke all on function public.sq_start_quiz_attempt(uuid, uuid, integer, jsonb) from public, anon, authenticated;
grant execute on function public.sq_start_quiz_attempt(uuid, uuid, integer, jsonb) to service_role;
