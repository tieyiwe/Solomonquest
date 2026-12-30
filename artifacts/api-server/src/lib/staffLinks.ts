import { schoolRoleOf } from "./tenant";

/**
 * The page a notice opens for the person in charge of a course.
 *
 * Teachers have their own pages (/dashboard/teacher/...). The teacher of
 * record can also be one of the school's admins (owners of small schools
 * teach): the app sends an admin away from the teacher pages to the admin
 * home, so a notice with the teacher's link opened nothing useful. They get
 * the admin's page for the same thing instead. Decided by their role in the
 * course's school (the membership), not by where they are working right now.
 * Someone who is both hears about it as the teacher they are there.
 */
export async function teacherOfRecordLink(
  teacherId: string,
  schoolId: string | null | undefined,
  links: { teacher: string; admin: string },
): Promise<string> {
  const role = await schoolRoleOf(teacherId, schoolId, ["teacher"]).catch(() => null);
  return role === "admin" ? links.admin : links.teacher;
}
