import { areaOf, plainPath } from "./helpAreas";

/**
 * A TESTER VIEWING AS AN ADMIN (Test Mode with "Admin access")
 * ============================================================
 * Any account can be made a tester, also a student's, and the view is a real
 * session of a real admin. It is there to look around and try the everyday
 * work, so it changes nobody's role or way in, deletes nothing and touches no
 * money (the owner's decision, docs/sweeps/2026-12-28.md). Looking at all of
 * it stays allowed. A platform administrator's "View as" isn't a tester's.
 */
export const TESTER_LIMIT = {
  code: "tester_limit",
  error: "Testers viewing as an admin can't change roles, delete anything or handle money. Ask one of the school's admins to do it.",
} as const;

const REFUSED: RegExp[] = [
  // Who is who: roles, Test Mode, new people with a role, what a role may do.
  /^\/users\/[^/]+\/(role|roles|test-mode|lift-suspension)$/,
  /^\/bulk\/users\/role$/,
  /^\/(bulk\/)?invitations(\/|$)/,
  /^\/bulk-import(\/|$)/,
  /^\/permissions$/,
  // The set-up link of an admitted student: whoever has it is signed in as them.
  /^\/applications\/[^/]+\/account-link$/,
  // Deleting that isn't a DELETE.
  /\/(delete|delete-permanently|request-deletion)$/,
  // Money outside the money pages (areaOf): what applying costs, and the owner's powers.
  /^\/admissions\/(settings\/fee|programs\/[^/]+)$/,
  /^\/schools\/[^/]+\/(stripe|owner-powers|ownership-transfer|transfer-code)(\/|$)/,
  /^\/ownership-transfers(\/|$)/,
];

/** Is this change one a tester may not make while viewing as an admin? */
export function testerMayNot(method: string, rawPath: string, body: unknown): boolean {
  const path = plainPath(rawPath);
  if (method.toUpperCase() === "DELETE" || areaOf(path) === "money" || REFUSED.some((rx) => rx.test(path))) return true;
  // Approving is everyday work; letting someone off what they owe with it isn't.
  const b = (body ?? {}) as { waiveFee?: unknown; waivePayment?: unknown };
  return /^\/(bulk\/)?applications\//.test(path) && (!!b.waiveFee || !!b.waivePayment);
}
