import { supabaseAdmin } from "./supabase";
import { must } from "./must";

/**
 * The school a notification is about, so that someone who belongs to several
 * schools can tell (and lands in the right one):
 *
 *  - the e-mail is headed with that school's name and logo;
 *  - its link (in the e-mail and in the bell) carries `?school=<id>`, and the
 *    web app switches to that school before opening the page, if it is one of
 *    the person's schools and not the one they are working in;
 *  - the in-app row keeps `metadata.schoolId`.
 *
 * Taken from the caller (`schoolId`), else the notification's metadata
 * (`schoolId`, or the school of `courseId`), else a course id in the link.
 * Null when none of these is known: the notification goes out as before.
 */
export interface NotificationSchool {
  id: string;
  name: string;
  logoUrl: string | null;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// An id we may look up: letters, digits, "-" and "_" only (a uuid in practice; a bad
// one simply finds no row). Requiring the uuid shape here dropped every notice in
// test worlds with readable ids.
const PLAIN_ID = /^[A-Za-z0-9_-]{1,64}$/;

type About = {
  schoolId?: string | null;
  metadata?: Record<string, unknown> | null;
  links?: (string | null | undefined)[];
};

export async function notificationSchool(opts: About): Promise<NotificationSchool | null> {
  return findNotificationSchool(opts).catch(() => null);
}

/** The same, but throws when the database can't say. */
export async function findNotificationSchool(opts: About): Promise<NotificationSchool | null> {
  let schoolId = opts.schoolId ?? (typeof opts.metadata?.schoolId === "string" ? (opts.metadata.schoolId as string) : null);
  if (!schoolId) {
    const fromMeta = typeof opts.metadata?.courseId === "string" ? (opts.metadata.courseId as string) : null;
    const fromLink = (opts.links ?? []).map((l) => (l ?? "").match(new RegExp(`/courses/(${UUID.source})`, "i"))?.[1]).find(Boolean) ?? null;
    const courseId = fromMeta ?? fromLink;
    if (courseId && PLAIN_ID.test(courseId)) {
      const data = must(await supabaseAdmin.from("courses").select("school_id").eq("id", courseId).maybeSingle());
      schoolId = (data?.school_id as string | null) ?? null;
    }
  }
  if (!schoolId || !PLAIN_ID.test(schoolId)) return null;
  const school = must(await supabaseAdmin.from("schools").select("id, name, logo_url").eq("id", schoolId).maybeSingle());
  if (!school) return null;
  return { id: school.id as string, name: (school.name as string | null) ?? "", logoUrl: (school.logo_url as string | null) ?? null };
}

/** The link with `school=<id>` added to its query (in-app paths only). */
export function linkWithSchool(link: string | null | undefined, schoolId: string | null | undefined): string | null {
  if (!link) return link ?? null;
  if (!schoolId || !link.startsWith("/") || /[?&]school=/.test(link)) return link;
  const hash = link.indexOf("#");
  const [base, frag] = hash >= 0 ? [link.slice(0, hash), link.slice(hash)] : [link, ""];
  return `${base}${base.includes("?") ? "&" : "?"}school=${encodeURIComponent(schoolId)}${frag}`;
}
