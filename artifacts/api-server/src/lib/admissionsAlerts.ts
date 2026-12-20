import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { schoolRolesOf } from "./tenant";
import { notifyPeople } from "./zellePayments";
import type { Locale } from "../i18n";

/**
 * Who hears about admissions: every admin of THAT school (their membership
 * there, wherever they are working right now) and its owner, once each.
 * Suspended accounts are left out. Never anyone of another school.
 *
 * The "new application" email used to go to ONE admin (the first profile
 * active in the school), never the owner, in the applicant's wording ("Your
 * application has been updated"), with no link to the application.
 */
export async function admissionsRecipients(schoolId: string): Promise<string[]> {
  const [{ data: school }, { data: members }, { data: active }] = await Promise.all([
    supabaseAdmin.from("schools").select("owner_id").eq("id", schoolId).maybeSingle(),
    supabaseAdmin.from("school_memberships").select("user_id").eq("school_id", schoolId).eq("role", "admin"),
    supabaseAdmin.from("profiles").select("id").eq("school_id", schoolId).eq("role", "admin"),
  ]);
  const candidates = Array.from(new Set([...(members ?? []).map((m) => m.user_id as string), ...(active ?? []).map((p) => p.id as string)]));
  const roles = candidates.length ? await schoolRolesOf(candidates, schoolId) : new Map<string, string>();
  const ids = new Set(candidates.filter((id) => roles.get(id) === "admin"));
  const owner = (school?.owner_id as string | null) ?? null;
  if (owner) ids.add(owner);
  if (!ids.size) return [];
  const { data: profiles, error } = await supabaseAdmin.from("profiles").select("id, is_suspended").in("id", Array.from(ids));
  if (error) return Array.from(ids);
  return (profiles ?? []).filter((p) => p.is_suspended !== true).map((p) => p.id as string);
}

/**
 * The application or enrollment, opened in Admissions. `school` makes an
 * admin who is working in another of their schools switch to this one first.
 */
export const admissionsLink = (applicationId: string, schoolId: string) => `/dashboard/admin/admissions?review=${applicationId}&school=${schoolId}`;

/**
 * In-app notification + email to the school's admins and owner, each in
 * their own language, with a link to the application in Admissions.
 * Never throws.
 */
export async function alertAdmissions(opts: {
  schoolId: string;
  applicationId: string;
  type: string;
  titleKey: string;
  bodyKey: string;
  params: (locale: Locale) => Record<string, string | number | null | undefined>;
}): Promise<void> {
  try {
    const userIds = await admissionsRecipients(opts.schoolId);
    await notifyPeople({
      userIds,
      type: opts.type,
      titleKey: opts.titleKey,
      bodyKey: opts.bodyKey,
      params: opts.params,
      link: admissionsLink(opts.applicationId, opts.schoolId),
      metadata: { applicationId: opts.applicationId },
    });
  } catch (err) {
    logger.error({ err: String((err as Error)?.message ?? err) }, "[admissions] could not tell the school's admins");
  }
}
