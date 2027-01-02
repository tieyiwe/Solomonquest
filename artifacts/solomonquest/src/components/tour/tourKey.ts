// Kept apart from tourData (≈30 KB of step copy) so layouts can decide
// whether to show the tour without downloading the tour itself.
export type UserRole = "admin" | "super_admin" | "teacher" | "student" | "staff" | "parent";

export function getTourKey(role?: UserRole | null): string {
  if (role === "admin" || role === "super_admin") return "tour_done_admin";
  if (role === "teacher") return "tour_done_teacher";
  if (role === "staff") return "tour_done_staff";
  if (role === "parent") return "tour_done_parent";
  return "tour_done_student";
}
