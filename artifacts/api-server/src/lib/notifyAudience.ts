import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { again, mustIfThere } from "./must";
import { type Localized } from "../i18n";
import { deliver, prefAllows as basePrefAllows, type NotificationCategory, type DeliveryRecipient } from "./notifications";
import type { SchoolRole } from "./tenant";

/**
 * Fan-out notifications (announcements, grades, released quiz scores,
 * extensions, "now open") to a potentially large audience. The delivery
 * itself (preferences, the school, members only, exactly once, batching) is
 * lib/notifications.ts deliver(); this keeps the audience helpers.
 *
 * Callers should NOT await this from a request handler. Use
 * `dispatchNotifications(...)`, which runs it in the background and logs
 * failures, so the HTTP response never waits on email delivery.
 */

// "digest" = the parent progress digest (lib/parentDigest.ts uses digestChannels,
// which follows the same rules: a missing key means on).
export type AudienceCategory = NotificationCategory;

export interface AudienceRecipient extends DeliveryRecipient {
  /** In-app path the notification opens, e.g. /dashboard/student/assignments */
  link: string;
}

export interface AudienceNotification {
  recipients: AudienceRecipient[];
  type: string;
  category: AudienceCategory;
  /**
   * Plain text, or a function giving it in a recipient's language. Rendered
   * once per language and each recipient gets theirs.
   */
  title: Localized;
  body: Localized;
  /** Never notify this user (the author / actor). */
  excludeUserId?: string | null;
  metadata?: Record<string, unknown>;
  /** Who it names or is about, besides a parent's own child (lib/notifications.ts). */
  about?: readonly (string | null | undefined)[];
  /** The school it is about (looked up from courseId / metadata.courseId when missing). */
  schoolId?: string | null;
  courseId?: string | null;
  /** Only current members of that school (a parent told about a child: both of them). */
  membersOnly?: boolean | readonly SchoolRole[];
  dedupeKey?: string;
  dedupeWindowSeconds?: number;
  collapseKey?: string;
}

export function prefAllows(prefs: unknown, channel: "in_app" | "email", category: AudienceCategory): boolean {
  return basePrefAllows(prefs, channel, category);
}

export async function notifyAudience(n: AudienceNotification): Promise<{ inApp: number; emailed: number }> {
  const r = await deliver(n);
  return { inApp: r.inApp, emailed: r.emailed };
}

/** Fire-and-forget wrapper for request handlers. */
export function dispatchNotifications(n: AudienceNotification): void {
  notifyAudience(n).catch((err) => logger.error({ err }, "notifyAudience failed"));
}

const ID_CHUNK = 200;

/** Parent ids linked to each of these students (parent_student_links). */
export async function parentsOfStudents(studentIds: string[]): Promise<{ parentId: string; studentId: string }[]> {
  const unique = Array.from(new Set(studentIds.filter(Boolean)));
  const out: { parentId: string; studentId: string }[] = [];
  for (let i = 0; i < unique.length; i += ID_CHUNK) {
    // parent-portal.sql not applied: no parents to notify. Anything else is asked again, then thrown.
    const data = await again(async () =>
      mustIfThere(await supabaseAdmin.from("parent_student_links").select("parent_id, student_id").in("student_id", unique.slice(i, i + ID_CHUNK))));
    for (const l of data ?? []) out.push({ parentId: l.parent_id as string, studentId: l.student_id as string });
  }
  return out;
}

/** parentsOfStudents() for a notice: when they can't be read, the students still hear of it. */
export async function parentsToTell(studentIds: string[]): Promise<{ parentId: string; studentId: string }[]> {
  return parentsOfStudents(studentIds).catch((err) => {
    logger.error({ err: (err as Error).message }, "the parents could not be read: this notice leaves without them");
    return [];
  });
}

/** Where a parent lands for news about one child: that child's progress report. */
export function parentLinkForChild(studentId: string): string {
  return `/reports/students/${studentId}`;
}

/**
 * Student + linked parents for a grade-type event. Students get
 * `studentLink`; parents get their child's progress report (and, with
 * membersOnly, only while that child is a student of the school).
 */
export async function studentAndParentRecipients(
  studentIds: string[],
  studentLink: (studentId: string) => string
): Promise<AudienceRecipient[]> {
  const recipients: AudienceRecipient[] = studentIds.map((id) => ({ userId: id, link: studentLink(id) }));
  for (const l of await parentsToTell(studentIds)) {
    recipients.push({ userId: l.parentId, link: parentLinkForChild(l.studentId), forStudentId: l.studentId });
  }
  return recipients;
}
