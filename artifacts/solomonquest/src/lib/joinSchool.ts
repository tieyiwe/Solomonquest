import { supabase } from "@/lib/supabase";
import { t } from "@/i18n";

/** user_metadata key the old "Join a school" sign-up stored the chosen school
 *  under. Joining that way is retired (schools admit students by
 *  application now); /onboarding/setup points such accounts to applying. */
export const PENDING_SCHOOL_KEY = "pending_school_id";

/** Sign-up for someone starting a new school: the only open sign-up left
 *  (students apply to a school or accept an invitation instead). */
export const START_SCHOOL_PATH = "/auth/register?intent=school";

/** user_metadata key for an invitation accepted at sign-up time when email
 *  confirmation meant there was no session yet to accept it with. */
export const PENDING_INVITE_KEY = "pending_invite_token";

/** POST /invitations/accept/:token as the signed-in user. Resolves to
 *  { role } on success or { error }. */
export async function acceptInvite(
  token: string,
  accessToken?: string
): Promise<{ role: string } | { error: string }> {
  const bearer = accessToken ?? (await supabase.auth.getSession()).data.session?.access_token;
  const res = await fetch(`/api/invitations/accept/${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string; role?: string };
  if (body.code === "program_closed") return { error: t("auth.invite.programClosed") };
  if (!res.ok) return { error: body.error ?? t("ui.lib.acceptInviteFailed", { status: res.status }) };
  await supabase.auth.updateUser({ data: { [PENDING_INVITE_KEY]: null } }).catch(() => {});
  return { role: body.role ?? "student" };
}
