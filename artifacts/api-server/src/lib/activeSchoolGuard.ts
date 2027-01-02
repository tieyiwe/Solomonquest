import type { Request } from "express";

/**
 * TWO TABS, ONE ACCOUNT
 * =====================
 * The active school is the account's (profiles.school_id): switching in one
 * tab, or on the phone, moves every tab and device of the account. A tab
 * still showing the previous school would otherwise act in the new one under
 * the old one's name: "Add course" pressed on a page headed Alpha would
 * create the course in Beta, and lists reloaded on that page would show
 * Beta's data under Alpha's name.
 *
 * So the web app sends the school its tab is showing with every request
 * (X-SQ-School: <school id>, artifacts/solomonquest/src/lib/activeSchool.ts),
 * and requireAuth refuses a request whose school isn't the account's active
 * one: 409 { code: "school_changed", activeSchoolId }, nothing done. The tab
 * then starts over in the active school. Reads are refused too, so no page
 * shows one school's data under another's name.
 *
 * No header (an older app version, scripts, e-mail links opened fresh): the
 * request runs as before, in the active school. The routes that list and
 * switch schools (requireAuthAnySchool) and GET /auth/me always answer: the
 * app needs them to find out where it is.
 *
 * The same for the ROLE the tab is showing (X-SQ-Role), for someone who has
 * several in one school (several-roles.sql): a page opened as an admin must not
 * go on as one, nor as the student they switched to on their phone. 409
 * { code: "role_changed", activeRole }.
 */
export const SCHOOL_HEADER = "x-sq-school";
export const ROLE_HEADER = "x-sq-role";

type Stale =
  | { error: string; code: "school_changed"; activeSchoolId: string | null }
  | { error: string; code: "role_changed"; activeSchoolId: string | null; activeRole: string | null };

const headerOf = (req: Request, name: string): string | undefined => {
  const raw = req.headers[name];
  return Array.isArray(raw) ? raw[0] : raw;
};

export function staleSchoolRefusal(req: Request, activeSchoolId: string | null, activeRole: string | null): Stale | null {
  const sent = headerOf(req, SCHOOL_HEADER);
  if (sent === undefined) return null;
  if (req.method === "GET" && /^\/api\/auth\/me(\?|$)/.test(req.originalUrl)) return null;
  if (sent === activeSchoolId) {
    const role = headerOf(req, ROLE_HEADER);
    if (role === undefined || role === activeRole) return null;
    return {
      error: "Your profile in this school changed in another tab or on another device, so nothing was done here. The page reloads in that profile.",
      code: "role_changed",
      activeSchoolId,
      activeRole,
    };
  }
  return {
    error: "You switched to another school in another tab or on another device, so nothing was done here. The page reloads in that school.",
    code: "school_changed",
    activeSchoolId,
  };
}
