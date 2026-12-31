import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { again, must } from "./must";
import { rolesHeldInBy } from "./tenant";
import { suspendedInSchool } from "./memberSuspensions";
import { notifyUsers } from "./notifications";
import { has, t, type Locale } from "../i18n";

/**
 * OPEN INVITATIONS OF SOMEONE WHO IS NO LONGER AN ADMIN (owner's decision, 2026-12-31)
 * =====================================================================================
 * An invitation goes on working when the admin who sent it was removed, lost
 * the admin role or was suspended. It isn't closed: the teacher they invited
 * in good faith would find a dead link. The school's owner is told once, and
 * finds them on Users > Invitations, to keep or cancel.
 *
 * Always worked out from what is true now, so nothing has to be written when
 * an admin goes, and one who is made an admin again leaves nothing behind.
 * Keeping one makes the owner its sender (invitations.invited_by): they answer
 * for it from then on. The log keeps who sent it.
 */
export type SenderGone = "deleted" | "removed" | "not_admin" | "suspended";
export interface InviteToReview { id: string; email: string; role: string; created_at: string; expires_at: string; held: boolean; senderId: string | null; sender: string | null; why: SenderGone }

interface OpenInvite { id: string; email: string; role: string; school_id: string; invited_by: string | null; created_at: string; expires_at: string; email_status?: string | null }

/** Invitations somebody can still accept (also those not e-mailed yet, and archived ones: archiving only hides them). */
async function openInvites(by: { schoolId: string } | { senderId: string }): Promise<OpenInvite[]> {
  const out: OpenInvite[] = [];
  const now = new Date().toISOString();
  for (let from = 0; ; from += 1000) {
    const q = supabaseAdmin.from("invitations").select("*").eq("status", "pending").gt("expires_at", now);
    const page = (must(await ("schoolId" in by ? q.eq("school_id", by.schoolId) : q.eq("invited_by", by.senderId)).order("id").range(from, from + 999)) ?? []) as unknown as OpenInvite[];
    out.push(...page);
    if (page.length < 1000) return out;
  }
}

/** Those of `senders` who can't invite anyone in this school today, and why. The platform's team invites for the school and stays out of it. */
async function sendersGone(schoolId: string, senders: string[]): Promise<Map<string, { why: SenderGone; name: string | null }>> {
  const out = new Map<string, { why: SenderGone; name: string | null }>();
  if (!senders.length) return out;
  const people = new Map<string, { first_name?: string | null; last_name?: string | null; email?: string | null; role?: string | null; is_suspended?: boolean | null }>();
  for (let i = 0; i < senders.length; i += 150) {
    for (const p of must(await supabaseAdmin.from("profiles").select("*").in("id", senders.slice(i, i + 150))) ?? []) people.set(p.id as string, p);
  }
  const [held, closedOut] = await Promise.all([rolesHeldInBy(senders, schoolId), suspendedInSchool(schoolId)]);
  for (const id of senders) {
    const p = people.get(id);
    const roles = held.get(id) ?? [];
    const platform = p?.role === "super_admin" || p?.role === "platform_supervisor";
    const why: SenderGone | null = !p ? "deleted" : p.is_suspended === true || closedOut.has(id) ? "suspended" : platform || roles.includes("admin") ? null : roles.length ? "not_admin" : "removed";
    if (why) out.set(id, { why, name: [p?.first_name, p?.last_name].filter(Boolean).join(" ") || p?.email || null });
  }
  return out;
}

/** The school's open invitations whose sender can't invite anyone any more; the admin role first, then the newest. Throws when it can't be told. */
export async function invitesToReview(schoolId: string): Promise<InviteToReview[]> {
  const open = await openInvites({ schoolId });
  const gone = await sendersGone(schoolId, [...new Set(open.flatMap((i) => (i.invited_by ? [i.invited_by] : [])))]);
  const rows = open.flatMap((i): InviteToReview[] => {
    const g = i.invited_by ? gone.get(i.invited_by) : { why: "deleted" as const, name: null };
    return g ? [{ id: i.id, email: i.email, role: i.role, created_at: i.created_at, expires_at: i.expires_at, held: i.email_status === "held", senderId: i.invited_by, sender: g.name, why: g.why }] : [];
  });
  return rows.sort((a, b) => Number(b.role === "admin") - Number(a.role === "admin") || b.created_at.localeCompare(a.created_at));
}

/** The owner keeps them. Only those that still need it: one accepted, cancelled or kept meanwhile is left alone. Returns the ids kept. */
export async function keepInvites(schoolId: string, ids: string[], keeper: string): Promise<InviteToReview[]> {
  const wanted = new Set(ids);
  const kept: InviteToReview[] = [];
  for (const i of (await invitesToReview(schoolId)).filter((x) => wanted.has(x.id))) {
    const q = supabaseAdmin.from("invitations").update({ invited_by: keeper }).eq("id", i.id).eq("school_id", schoolId).eq("status", "pending");
    if (must(await (i.senderId ? q.eq("invited_by", i.senderId) : q.is("invited_by", null)).select("id"))?.length) kept.push(i);
  }
  return kept;
}

/** What an account that is about to be deleted has open: read before, `tell` after (nothing says afterwards who sent them). */
export async function invitesLeftBy(senderId: string): Promise<{ tell: () => void }> {
  const open = await again(() => openInvites({ senderId })).catch((err) => {
    failed(err);
    return [];
  });
  return { tell: () => void tellOwners(senderId, open).catch(failed) };
}

const failed = (err: unknown) => logger.error({ err: (err as Error)?.message }, "[invitations] the owner was not told of open invitations");

/**
 * Called where an admin is removed, loses the admin role or is suspended,
 * after it is done: the owner of each school where invitations of theirs are
 * open is told, once for the same ones. Someone who is still an admin there: nothing.
 */
export function tellOwnersOfOpenInvites(senderId: string): void {
  void (async () => {
    const open = await again(() => openInvites({ senderId }));
    if (open.length) await tellOwners(senderId, open);
  })().catch(failed);
}

async function tellOwners(senderId: string, open: OpenInvite[]): Promise<void> {
  const bySchool = new Map<string, OpenInvite[]>();
  for (const i of open) bySchool.set(i.school_id, [...(bySchool.get(i.school_id) ?? []), i]);
  for (const [schoolId, list] of bySchool) {
    const gone = (await again(() => sendersGone(schoolId, [senderId]))).get(senderId);
    const school = await again(async () => must(await supabaseAdmin.from("schools").select("name, owner_id, deleted_at").eq("id", schoolId).maybeSingle()));
    const owner = school?.owner_id as string | null | undefined;
    if (!gone || !owner || owner === senderId || school?.deleted_at) continue;
    const first = [...list].sort((a, b) => Number(b.role === "admin") - Number(a.role === "admin") || b.created_at.localeCompare(a.created_at));
    const newest = [...list].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))[0];
    // An account that is gone isn't named any more (privacy-year.sql takes its name out of old notices too).
    const vars = (l: Locale) => ({ name: gone.name ?? t(l, "notifications.invitations_to_review.deleted_account"), school: (school?.name as string | null) ?? "", count: list.length });
    await notifyUsers({
      userIds: [owner],
      type: "invitations_to_review",
      category: "platform",
      transactional: true,
      title: (l) => t(l, "notifications.invitations_to_review.title", vars(l)),
      body: (l) => [
        t(l, "notifications.invitations_to_review.body", vars(l)),
        `${first.slice(0, 5).map((i) => `${i.email} (${has(l, `common.role.${i.role}`) ? t(l, `common.role.${i.role}`) : i.role})`).join(", ")}${list.length > 5 ? ", …" : ""}.`,
        ...(first[0].role === "admin" ? [t(l, "notifications.invitations_to_review.admin_role")] : []),
        t(l, "notifications.invitations_to_review.what_now"),
      ].join(" "),
      link: "/dashboard/admin/users?tab=invitations",
      schoolId,
      membersOnly: ["admin"],
      about: [senderId],
      metadata: { senderId, count: list.length },
      dedupeKey: `invitations_to_review:${schoolId}:${senderId}:${newest.id}`,
    });
  }
}
