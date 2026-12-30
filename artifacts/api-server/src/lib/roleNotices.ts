import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { rolesHeldIn } from "./tenant";
import { notifyUsers } from "./notifications";
import { has, msg, t, type Locale } from "../i18n";

function roleLabel(l: Locale, role: string): string {
  const key = `common.role.${role}`;
  return has(l, key) ? t(l, key) : role;
}

/**
 * Security notice to the person themselves, in-app and by e-mail whatever
 * their notification choices: what they are in a school changed. Before,
 * nothing said so: they just found their pages gone.
 */
export function notifyRoleChanged(userId: string, schoolId: string, roles: readonly string[], added: readonly string[] = []): void {
  void (async () => {
    // Given one more, nothing taken: that, and how to change between them.
    const extra = added.length > 0 && roles.length > added.length;
    const { data: school } = await supabaseAdmin.from("schools").select("name").eq("id", schoolId).maybeSingle();
    const schoolName = (school?.name as string | null) ?? "";
    await notifyUsers({
      userIds: [userId],
      type: "role_changed",
      category: "platform",
      transactional: true,
      title: extra ? msg("notifications.role_added.title", { school: schoolName }) : msg("notifications.role_changed.title", { school: schoolName }),
      body: (l) => {
        const names = (list: readonly string[]) => list.map((r) => roleLabel(l, r)).join(", ");
        return extra
          ? t(l, "notifications.role_added.body", { school: schoolName, roles: names(roles), added: names(added) })
          : t(l, "notifications.role_changed.body", { school: schoolName, role: names(roles) });
      },
      link: "/notifications",
      schoolId,
      metadata: { role: roles[0], roles: [...roles] },
    });
  })().catch((err) => logger.error({ err }, "role change notice failed"));
}

/** After addMemberRole answered "added": someone who had another role here already is told they now have one more. */
export async function noticeExtraRole(outcome: "added" | "held" | null, userId: string, schoolId: string, role: string): Promise<void> {
  if (outcome !== "added") return;
  try {
    const held = await rolesHeldIn(userId, schoolId);
    if (held.length > 1) notifyRoleChanged(userId, schoolId, held, [role]);
  } catch (err) {
    logger.error({ err: (err as Error).message }, "extra role notice failed");
  }
}
