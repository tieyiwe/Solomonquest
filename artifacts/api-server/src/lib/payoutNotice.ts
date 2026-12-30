import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { again, must } from "./must";
import { notifyUsers } from "./notifications";
import { msg } from "../i18n";

/**
 * WHERE THE SCHOOL'S MONEY GOES
 * =============================
 * Every admin of a school can set where families send Zelle payments and
 * connect the Stripe account card payments are paid out to. So a second
 * admin could point the school's income at themselves, and the owner would
 * only find out from the bank. Whenever someone other than the owner changes
 * either, the owner is told at once, in the app and by e-mail whatever their
 * notification choices (a security notice), naming who did it and what it is
 * now. Never throws: the change itself has already been saved.
 */
export function tellOwnerPayoutChanged(opts: {
  schoolId: string;
  actorId: string | null | undefined;
  kind: "zelle" | "zelle_details" | "stripe" | "instructions" | "donations";
  /** Zelle: the new recipient ("Name, handle"), or null when Zelle was switched off. */
  recipient?: string | null;
}): void {
  void (async () => {
    const school = await again(async () => must(await supabaseAdmin.from("schools").select("name, owner_id").eq("id", opts.schoolId).maybeSingle()));
    const ownerId = (school?.owner_id as string | null | undefined) ?? null;
    if (!ownerId || ownerId === opts.actorId) return;
    const { data: actor } = opts.actorId
      ? await supabaseAdmin.from("profiles").select("first_name, last_name, email").eq("id", opts.actorId).maybeSingle()
      : { data: null };
    const name = [actor?.first_name, actor?.last_name].filter(Boolean).join(" ") || (actor?.email as string | null | undefined) || "—";
    const schoolName = (school?.name as string | null | undefined) ?? "";
    await notifyUsers({
      userIds: [ownerId],
      type: "payout_details_changed",
      category: "platform",
      transactional: true,
      title: msg("notifications.payout_changed.title", { school: schoolName }),
      body:
        opts.kind === "stripe"
          ? msg("notifications.payout_changed.body_stripe", { name, school: schoolName })
          : opts.kind === "zelle_details"
            ? msg("notifications.payout_changed.body_zelle_details", { name, school: schoolName })
          : opts.kind === "instructions"
            ? msg("notifications.payout_changed.body_instructions", { name, school: schoolName })
            : opts.kind === "donations"
            ? msg("notifications.payout_changed.body_donations", { name, school: schoolName })
            : opts.recipient
              ? msg("notifications.payout_changed.body_zelle", { name, school: schoolName, recipient: opts.recipient })
              : msg("notifications.payout_changed.body_zelle_off", { name, school: schoolName }),
      link: opts.kind === "donations" ? "/dashboard/admin/giving?tab=settings" : "/dashboard/admin/accounting?tab=settings",
      schoolId: opts.schoolId,
      about: [opts.actorId],
      metadata: { kind: opts.kind, changedBy: opts.actorId ?? null },
    });
  })().catch((err) => logger.error({ err: (err as Error)?.message }, "[payout] owner notice failed"));
}
