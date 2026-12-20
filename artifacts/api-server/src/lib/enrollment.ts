import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { ensureEnrollmentCharges } from "./enrollmentCharges";

/**
 * The student's enrolments before this one: `inScope` = already in this
 * program (any of its courses) or this stand-alone course; `inSchool` =
 * already in any course of the school.
 */
async function priorEnrollment(
  studentId: string,
  courseId: string,
  schoolId: string,
  programId: string | null
): Promise<{ inScope: boolean; inSchool: boolean } | null> {
  const { data: rows, error } = await supabaseAdmin.from("course_enrollments").select("course_id").eq("student_id", studentId);
  if (error) return null;
  const ids = Array.from(new Set((rows ?? []).map((r) => r.course_id as string)));
  if (ids.includes(courseId)) return { inScope: true, inSchool: true };
  if (ids.length === 0) return { inScope: false, inSchool: false };
  const { data: courses, error: cErr } = await supabaseAdmin
    .from("courses")
    .select("id, program_id")
    .eq("school_id", schoolId)
    .in("id", ids.slice(0, 500));
  if (cErr) return null;
  const inSchool = (courses ?? []).length > 0;
  const inScope = !!programId && (courses ?? []).some((c) => c.program_id === programId);
  return { inScope, inSchool };
}

/**
 * Enrolls a student in a course and, if that course belongs to a program,
 * cascades the enrollment to every other course in the same program and
 * ensures the student is a member of that program's shared chat channel.
 * Safe to call for a course that isn't in a program (cascade is a no-op).
 */
export async function enrollStudentInCourse(courseId: string, studentId: string): Promise<void> {
  const { data: course } = await supabaseAdmin
    .from("courses")
    .select("program_id, school_id")
    .eq("id", courseId)
    .maybeSingle();

  // Was the student already in this program / stand-alone course (or at this
  // school at all)? Only a first enrolment creates charges, so students who
  // were enrolled before a price was set are never billed retroactively.
  const prior = course?.school_id
    ? await priorEnrollment(studentId, courseId, course.school_id as string, (course.program_id as string | null) ?? null)
    : null;

  await supabaseAdmin
    .from("course_enrollments")
    .upsert(
      { course_id: courseId, student_id: studentId, status: "active" },
      // Not ignoreDuplicates: a dropped enrollment (removed from the school,
      // then added back) becomes active again instead of staying dropped.
      { onConflict: "course_id,student_id" }
    );

  const programId = course?.program_id as string | null | undefined;
  if (!programId) {
    if (course?.school_id && prior && !prior.inScope) {
      await ensureEnrollmentCharges({ schoolId: course.school_id as string, studentId, courseId, registration: !prior.inSchool });
    }
    return;
  }

  // Only cascade within the course's own school: a course linked to another
  // school's program (possible before course create/update validated
  // programId) must not pull the student into that school's courses or
  // program chat.
  const { data: program } = await supabaseAdmin.from("programs").select("school_id").eq("id", programId).maybeSingle();
  if (!program || program.school_id !== course?.school_id) return;

  // Program tuition (never the course's own price) + registration fee.
  if (prior && !prior.inScope) {
    await ensureEnrollmentCharges({ schoolId: course!.school_id as string, studentId, programId, registration: !prior.inSchool });
  }

  const { data: siblingCourses, error: siblingsError } = await supabaseAdmin
    .from("courses")
    .select("id")
    .eq("program_id", programId)
    .eq("school_id", course?.school_id as string);

  if (siblingsError) {
    logger.error({ err: siblingsError }, "Failed to look up sibling courses for program cascade enrollment");
  } else {
    const siblingIds = (siblingCourses ?? []).map((c) => c.id as string).filter((id) => id !== courseId);
    if (siblingIds.length > 0) {
      const rows = siblingIds.map((id) => ({ course_id: id, student_id: studentId, status: "active" }));
      const { error } = await supabaseAdmin
        .from("course_enrollments")
        // Re-activates dropped sibling enrollments too (re-added to the program).
        .upsert(rows, { onConflict: "course_id,student_id" });
      if (error) {
        logger.error({ err: error }, "Failed to cascade-enroll student into sibling program courses");
      }
    }
  }

  const channelId = await ensureProgramChannel(programId, course?.school_id as string | null);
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
