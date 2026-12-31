import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { must } from "./must";
import { claimNotificationEvent, releaseEvents } from "./notifications";

/**
 * TEN MINUTES BETWEEN TWO SENDINGS OF ONE INVITATION (owner's decision, 2026-12-31)
 * ==================================================================================
 * The same invitation is the same person, role and school, whichever button it
 * leaves by: invited again after it was deleted, sent again, in a list, in an
 * import. (A parent's is for one child: a brother's or sister's is another one.)
 * Another address is another invitation, so a typing mistake is put right at once.
 *
 * Taken in the database in one step (claim_notification_event), before the
 * e-mail leaves: two servers, or two presses, can't both have it. One that
 * didn't leave after all gives it back. When the database can't say, the
 * invitation goes, as before.
 */
export const INVITE_APART_MINUTES = 10;
const APART_MS = INVITE_APART_MINUTES * 60_000;

export interface SentInvitation { school_id?: unknown; email?: unknown; role?: unknown; student_id?: unknown }
export interface TooSoon { code: "invitation_too_soon"; error: string; retryAt: string }

const keyOf = (i: SentInvitation): string =>
  `invitation_sent:${String(i.school_id)}:${String(i.role)}:${i.role === "parent" && i.student_id ? String(i.student_id) : "-"}:${String(i.email).trim().toLowerCase()}`;

/** The right to e-mail this invitation now; `giveBack` when it didn't leave. */
export async function takeInviteTurn(invitation: SentInvitation): Promise<{ refused: TooSoon } | { refused: null; giveBack: () => Promise<void> }> {
  const key = keyOf(invitation);
  if (await claimNotificationEvent(key, APART_MS / 1000)) {
    return {
      refused: null,
      giveBack: async () => {
        await releaseEvents([key]).catch((err) => logger.warn({ err: (err as Error).message }, "[invitations] the wait of one that wasn't sent stays"));
      },
    };
  }
  const { data } = await supabaseAdmin.from("notification_events").select("created_at").eq("key", key).maybeSingle();
  const sent = data ? Date.parse(data.created_at as string) : Date.now();
  const at = Math.max(sent + APART_MS, Date.now() + 1000);
  const minutes = Math.min(INVITE_APART_MINUTES, Math.max(1, Math.ceil((at - Date.now()) / 60_000)));
  return { refused: { code: "invitation_too_soon", retryAt: new Date(at).toISOString(), error: `This invitation was sent to this person less than 10 minutes ago. It can be sent again in ${minutes} min.` } };
}

/** It was accepted: whatever is sent to them from now on is another invitation. Best effort (the wait runs out by itself). */
export function inviteTaken(invitation: SentInvitation): void {
  void releaseEvents([keyOf(invitation)]).catch(() => {});
}

/** For a list: when each may be sent again, for those that still have to wait. Best effort: sending decides. */
export async function invitesWaiting(schoolId: string, invitations: SentInvitation[]): Promise<(i: SentInvitation) => string | null> {
  try {
    const since = new Date(Date.now() - APART_MS).toISOString();
    const rows = must(await supabaseAdmin.from("notification_events").select("key, created_at").gte("created_at", since).like("key", `invitation\\_sent:${schoolId}:%`).order("key").limit(1000)) ?? [];
    const until = new Map(rows.map((r) => [r.key as string, new Date(Date.parse(r.created_at as string) + APART_MS).toISOString()]));
    return invitations.length && until.size ? (i) => until.get(keyOf({ ...i, school_id: schoolId })) ?? null : () => null;
  } catch {
    return () => null; // notifications-delivery.sql not run, or no answer
  }
}
