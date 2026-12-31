import { supabaseAdmin } from "./supabase";
import { memberIdsWithRole } from "./memberships";
import { logger } from "./logger";
import { notifyUsers } from "./notifications";
import { teacherOfRecordLink } from "./staffLinks";
import { msg } from "../i18n";

/**
 * Delivers scheduled reminders. POST /reminders only ever stored a row with
 * a send_at time and `sent = false` — nothing read those rows again, so a
 * reminder an admin or teacher scheduled never reached anyone. This polls
 * for due reminders, claims each one atomically (sent false -> true, so two
 * server instances can't both deliver it), resolves the recipients and
 * sends an in-app notification (plus email, per the user's preferences).
 */
const BATCH = 100;
const RETRY_FOR_MS = 24 * 60 * 60 * 1000;

async function recipientsFor(r: Record<string, unknown>): Promise<string[]> {
  if (r.type === "teacher_to_student" && r.course_id) {
    // Written by the course's teacher, about their course: not once somebody else teaches it.
    const { data: course, error: courseError } = await supabaseAdmin.from("courses").select("teacher_id").eq("id", r.course_id as string).maybeSingle();
    if (courseError) throw new Error(courseError.message);
    if (!course || course.teacher_id !== r.created_by) return [];
    // To the class as it is now; one planned for a single student too (they may have dropped the course since).
    let roster = supabaseAdmin
      .from("course_enrollments")
      .select("student_id")
      .eq("course_id", r.course_id as string)
      .eq("status", "active");
    if (r.target_user_id) roster = roster.eq("student_id", r.target_user_id as string);
    const { data, error } = await roster;
    // A roster that couldn't be read is not an empty class.
    if (error) throw new Error(error.message);
    return (data ?? []).map((e) => e.student_id as string);
  }

  if (r.target_user_id) return [r.target_user_id as string];

  if (r.target_role === "teacher" && r.school_id) {
    // A course-scoped admin reminder goes to that course's teacher only.
    if (r.course_id) {
      const { data: course, error } = await supabaseAdmin
        .from("courses")
        .select("teacher_id")
        .eq("id", r.course_id as string)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return course?.teacher_id ? [course.teacher_id as string] : [];
    }
    // Every teacher of the school, including those working in another of
    // their schools right now.
    return memberIdsWithRole(r.school_id as string, "teacher");
  }

  return [];
}

export async function dispatchDueReminders(): Promise<number> {
  const { data: due, error } = await supabaseAdmin
    .from("reminders")
    .select("*")
    .eq("sent", false)
    .lte("send_at", new Date().toISOString())
    .order("send_at", { ascending: true })
    .limit(BATCH);

  if (error) {
    logger.error({ err: error }, "[reminders] failed to load due reminders");
    return 0;
  }

  let delivered = 0;
  for (const r of due ?? []) {
    const { data: claimed } = await supabaseAdmin
      .from("reminders")
      .update({ sent: true })
      .eq("id", r.id)
      .eq("sent", false)
      .select("id")
      .maybeSingle();
    if (!claimed) continue; // another instance took it

    try {
      const userIds = await recipientsFor(r);
      if (userIds.length === 0) continue;
      await notifyUsers({
        userIds,
        type: "reminder",
        category: r.type === "teacher_to_student" ? "assignments" : "platform",
        title: msg("notifications.reminder.title"),
        body: r.message as string,
        link:
          r.type === "teacher_to_student" && r.course_id
            ? `/dashboard/student/courses/${r.course_id}`
            : r.course_id
            ? // About one course: its teacher alone, who can be one of the school's admins.
              await teacherOfRecordLink(userIds[0], r.school_id as string | null, {
                teacher: `/dashboard/teacher/courses/${r.course_id}`,
                admin: `/dashboard/admin/courses/${r.course_id}/modules`,
              })
            : undefined,
        // Only people who are still, in the reminder's school, what it was for: a pupil, or someone who works there.
        schoolId: (r.school_id as string | null) ?? null,
        courseId: (r.course_id as string | null) ?? null,
        membersOnly: r.type === "teacher_to_student" ? ["student", "staff"] : ["teacher", "admin", "staff"],
        metadata: { reminderId: r.id },
        orThrow: true,
      });
      delivered++;
    } catch (err) {
      logger.error({ err: (err as Error)?.message ?? String(err), reminderId: r.id }, "[reminders] delivery failed");
      // It was claimed before it was sent (so two servers never send it
      // twice), and a failed send was then lost for good without a word.
      // Give it back for the next run, for a day at most: after that it is
      // old news, and a reminder that can never be sent must not loop.
      if (Date.now() - Date.parse(String(r.send_at)) < RETRY_FOR_MS) {
        await supabaseAdmin.from("reminders").update({ sent: false }).eq("id", r.id).eq("sent", true);
      }
    }
  }
  return delivered;
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startReminderDispatcher(intervalMs = 60_000): void {
  if (timer) return;
  const tick = () => {
    dispatchDueReminders().catch((err) => logger.error({ err }, "[reminders] dispatch tick failed"));
  };
  timer = setInterval(tick, intervalMs);
  // Don't keep the process alive just for this timer.
  timer.unref?.();
  tick();
}
