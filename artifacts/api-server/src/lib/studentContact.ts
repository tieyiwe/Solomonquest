import { supabaseAdmin } from "./supabase";
import type { AuthenticatedRequest } from "../middlewares/auth";

/**
 * Settings → Role Permissions → "Student contact info" (teachers only): may
 * this caller see students' e-mail addresses and phone numbers? Off until the
 * school turns it on, as Settings shows it.
 *
 * It used to be asked by the student card alone, while the course roster, the
 * progress table, the at-risk list, the progress report and the user routes
 * (and the CSV files made from them) gave a teacher the same addresses. Every
 * route that answers a teacher with a student's e-mail or phone asks here;
 * tests/realstack/suites/student-isolation walks every GET route for it.
 * Everyone who isn't a teacher follows the route's own rules. A failed lookup
 * hides them.
 */
export async function seesStudentContact(req: AuthenticatedRequest): Promise<boolean> {
  if (req.userRole !== "teacher") return true;
  if (!req.schoolId) return false;
  const { data, error } = await supabaseAdmin
    .from("role_permissions")
    .select("is_enabled")
    .eq("school_id", req.schoolId)
    .eq("role", "teacher")
    .eq("feature", "student_contact_info")
    .maybeSingle();
  return !error && data?.is_enabled === true;
}
