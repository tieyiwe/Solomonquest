import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { must } from "./must";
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
  // Asked again when the database doesn't answer: one moment without it and
  // the school never heard of a payment, a refund it owes or a dispute.
  const [school, admins] = await threeTries(async () => Promise.all([
    supabaseAdmin.from("schools").select("owner_id").eq("id", schoolId).maybeSingle().then(must),
    memberIdsWithRole(schoolId, "admin"),
  ]));
  const ids = new Set(admins);
  const owner = (school?.owner_id as string | null) ?? null;
  if (owner) ids.add(owner);
  if (!ids.size) return [];
  const { data: profiles, error } = await supabaseAdmin.from("profiles").select("id, is_suspended").in("id", Array.from(ids));
  if (error) return Array.from(ids);
  return (profiles ?? []).filter((p) => p.is_suspended !== true).map((p) => p.id as string);
}

async function threeTries<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (err) {
      if (attempt >= 2) throw err;
      await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
    }
  }
}

/** The application or enrollment in Admissions (deliver() adds `?school=<id>`, so it opens in that school). */
export const admissionsLink = (applicationId: string) => `/dashboard/admin/admissions?review=${applicationId}`;

/**
 * In-app notification + email to the school's admins and owner through the
 * shared delivery (lib/notifications.ts: preferences, members only, the
 * school's name and link, once per event), each in their own language.
 * Money that needs a refund or a decision is `transactional` (sent whatever
 * the person's choices, like payment receipts). Never throws, unless `orThrow`
 * (for what is asked again after an error, as Stripe's events are).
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
  /** Who it names, besides the applicant (looked up from the application). */
  about?: readonly (string | null | undefined)[];
  /** Throws when nobody could be told. */
  orThrow?: boolean;
}): Promise<void> {
  try {
    const userIds = await admissionsRecipients(opts.schoolId);
    if (!userIds.length) return;
    const applicant = opts.applicationId
      ? (await supabaseAdmin.from("student_applications").select("applicant_id").eq("id", opts.applicationId).maybeSingle()).data?.applicant_id as string | null | undefined
      : null;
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
      orThrow: opts.orThrow,
      dedupeKey: opts.dedupeKey ?? (opts.applicationId ? `admissions:${opts.type}:${opts.applicationId}` : undefined),
      about: [applicant, ...(opts.about ?? [])],
      metadata: { ...(opts.applicationId ? { applicationId: opts.applicationId } : {}), ...(opts.metadata ?? {}) },
    });
  } catch (err) {
    logger.error({ err: String((err as Error)?.message ?? err) }, "[admissions] could not tell the school's admins");
    if (opts.orThrow) throw err;
  }
}
