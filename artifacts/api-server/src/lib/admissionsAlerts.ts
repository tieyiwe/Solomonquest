import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { deliver, type NotificationCategory } from "./notifications";
import { memberIdsWithRole } from "./memberships";
import { t, type Locale } from "../i18n";

/**
 * Who hears about admissions and the money that comes with them: every admin
 * of THAT school (by membership, wherever they are working right now) and its
 * owner, once each. Suspended accounts are left out. Never anyone of another
 * school (deliver() also keeps only current members of the school).
 *
 * The "new application" email used to go to ONE admin (the first profile
 * active in the school), never the owner, in the applicant's wording ("Your
 * application has been updated"), with no link to the application.
 */
export async function admissionsRecipients(schoolId: string): Promise<string[]> {
  const [{ data: school }, admins] = await Promise.all([
    supabaseAdmin.from("schools").select("owner_id").eq("id", schoolId).maybeSingle(),
    memberIdsWithRole(schoolId, "admin"),
  ]);
  const ids = new Set(admins);
  const owner = (school?.owner_id as string | null) ?? null;
  if (owner) ids.add(owner);
  if (!ids.size) return [];
  const { data: profiles, error } = await supabaseAdmin.from("profiles").select("id, is_suspended").in("id", Array.from(ids));
  if (error) return Array.from(ids);
  return (profiles ?? []).filter((p) => p.is_suspended !== true).map((p) => p.id as string);
}

/** The application or enrollment in Admissions (deliver() adds `?school=<id>`, so it opens in that school). */
export const admissionsLink = (applicationId: string) => `/dashboard/admin/admissions?review=${applicationId}`;

/**
 * In-app notification + email to the school's admins and owner through the
 * shared delivery (lib/notifications.ts: preferences, members only, the
 * school's name and link, once per event), each in their own language.
 * Money that needs a refund or a decision is `transactional` (sent whatever
 * the person's choices, like payment receipts). Never throws.
 */
export async function alertAdmissions(opts: {
  schoolId: string;
  applicationId?: string | null;
  type: string;
  titleKey: string;
  bodyKey: string;
  params: (locale: Locale) => Record<string, string | number | null | undefined>;
  /** Defaults to "applications" (the admins' "Application status updates" switch). */
  category?: NotificationCategory;
  transactional?: boolean;
  /** Exactly once for this event (defaults to type + application). */
  dedupeKey?: string;
  /** Defaults to the application in Admissions. */
  link?: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    const userIds = await admissionsRecipients(opts.schoolId);
    if (!userIds.length) return;
    await deliver({
      recipients: userIds.map((userId) => ({ userId })),
      type: opts.type,
      category: opts.category ?? "applications",
      transactional: opts.transactional,
      title: (locale) => t(locale, opts.titleKey, opts.params(locale)),
      body: (locale) => t(locale, opts.bodyKey, opts.params(locale)),
      link: opts.link ?? (opts.applicationId ? admissionsLink(opts.applicationId) : "/dashboard/admin/admissions"),
      schoolId: opts.schoolId,
      membersOnly: true,
      dedupeKey: opts.dedupeKey ?? (opts.applicationId ? `admissions:${opts.type}:${opts.applicationId}` : undefined),
      metadata: { ...(opts.applicationId ? { applicationId: opts.applicationId } : {}), ...(opts.metadata ?? {}) },
    });
  } catch (err) {
    logger.error({ err: String((err as Error)?.message ?? err) }, "[admissions] could not tell the school's admins");
  }
}
