import { TEACHES_COURSE } from "./ownRecords";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { must } from "./must";
import { ensureEnrollmentCharges } from "./enrollmentCharges";

/**
 * The student's enrolments before this one: `inScope` = already in this
 * program (any of its courses) or this stand-alone course; `inSchool` =
 * already in any course of the school. Throws when it can't be read: taken
 * for "not known", the student was enrolled and never billed.
 */
async function priorEnrollment(
  studentId: string,
  courseId: string,
  schoolId: string,
  programId: string | null
): Promise<{ inScope: boolean; inSchool: boolean }> {
  const rows = must(await supabaseAdmin.from("course_enrollments").select("course_id").eq("student_id", studentId));
  const ids = Array.from(new Set((rows ?? []).map((r) => r.course_id as string)));
  if (ids.includes(courseId)) return { inScope: true, inSchool: true };
  if (ids.length === 0) return { inScope: false, inSchool: false };
  const courses = must(await supabaseAdmin
    .from("courses")
    .select("id, program_id")
    .eq("school_id", schoolId)
    .in("id", ids));
  const inSchool = (courses ?? []).length > 0;
  const inScope = !!programId && (courses ?? []).some((c) => c.program_id === programId);
  return { inScope, inSchool };
}

/**
 * Enrolls a student in a course and, if that course belongs to a program,
 * cascades the enrollment to every other course in the same program and
 * ensures the student is a member of that program's shared chat channel.
 * Not a course they teach themselves (someone can be both in a school).
 * Safe to call for a course that isn't in a program (cascade is a no-op).
 *
 * THROWS when they could not be enrolled or billed, and is safe to call
 * again: the bill comes first (each charge exists once), then every
 * enrolment in one write. The other way round, a bill that failed was lost
 * for good: at the next try the student was "already enrolled", and only a
 * first enrolment is billed.
 */
export async function enrollStudentInCourse(courseId: string, studentId: string): Promise<void> {
  const course = must(await supabaseAdmin.from("courses").select("program_id, school_id, teacher_id").eq("id", courseId).maybeSingle());
  if (!course) throw new Error("The course no longer exists");
  if (course.teacher_id === studentId) throw new Error(TEACHES_COURSE.error);
  const schoolId = course.school_id as string | null;
  let programId = (course.program_id as string | null) ?? null;

  // Only cascade within the course's own school: a course linked to another
  // school's program (possible before course create/update validated
  // programId) must not pull the student into that school's courses or
  // program chat.
  const foreignProgram = !!programId && must(await supabaseAdmin.from("programs").select("school_id").eq("id", programId).maybeSingle())?.school_id !== schoolId;

  // Was the student already in this program / stand-alone course (or at this
  // school at all)? Only a first enrolment creates charges, so students who
  // were enrolled before a price was set are never billed retroactively.
  if (schoolId && !foreignProgram) {
    const prior = await priorEnrollment(studentId, courseId, schoolId, programId);
    // Program tuition (never the course's own price) + registration fee.
    if (!prior.inScope) await ensureEnrollmentCharges({ schoolId, studentId, ...(programId ? { programId } : { courseId }), registration: !prior.inSchool });
  }

  if (foreignProgram) programId = null;
  const siblings = programId
    ? must(await supabaseAdmin.from("courses").select("id, teacher_id").eq("program_id", programId).eq("school_id", schoolId as string))
    : [];
  // Always in the same order: two enrolments of one student through different
  // courses of a program locked the same rows crosswise, and the database
  // refused one of them ("deadlock detected").
  const ids = Array.from(new Set([courseId, ...(siblings ?? []).filter((c) => c.teacher_id !== studentId).map((c) => c.id as string)])).sort();
  must(await supabaseAdmin
    .from("course_enrollments")
    // Not ignoreDuplicates: a dropped enrollment (removed from the school,
    // then added back) becomes active again instead of staying dropped.
    .upsert(ids.map((id) => ({ course_id: id, student_id: studentId, status: "active" })), { onConflict: "course_id,student_id" }));

  if (!programId) return;
  const channelId = await ensureProgramChannel(programId, schoolId);
  if (channelId) {
    const { error: memberError } = await supabaseAdmin
      .from("chat_channel_members")
      .upsert(
        { channel_id: channelId, user_id: studentId },
        { onConflict: "channel_id,user_id", ignoreDuplicates: true }
      );
    if (memberError) {
      logger.error({ err: memberError }, "Failed to add student to program chat channel");
    }
  }
}

/** Finds or creates the single shared chat channel for a program. */
export async function ensureProgramChannel(programId: string, schoolId?: string | null): Promise<string | null> {
  const { data: existing } = await supabaseAdmin
    .from("chat_channels")
    .select("id")
    .eq("program_id", programId)
    .eq("type", "program")
    .maybeSingle();

  if (existing?.id) return existing.id as string;

  const { data: program } = await supabaseAdmin
    .from("programs")
    .select("name, school_id")
    .eq("id", programId)
    .single();

  const { data: created, error } = await supabaseAdmin
    .from("chat_channels")
    .insert({
      name: program?.name ? `${program.name}` : "Program Chat",
      type: "program",
      program_id: programId,
      school_id: schoolId ?? program?.school_id ?? null,
    })
    .select("id")
    .single();

  if (error) {
    // Another concurrent enrollment may have just created it — re-fetch instead of failing.
    const { data: raceWinner } = await supabaseAdmin
      .from("chat_channels")
      .select("id")
      .eq("program_id", programId)
      .eq("type", "program")
      .maybeSingle();
    if (raceWinner?.id) return raceWinner.id as string;
    logger.error({ err: error }, "Failed to create program chat channel");
    return null;
  }

  return created.id as string;
}
