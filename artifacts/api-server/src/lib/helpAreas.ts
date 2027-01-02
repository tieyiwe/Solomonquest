/**
 * WHAT A HELPER MAY REACH during a help session (lib/helpSessions.ts).
 *
 * Every request a helper sends belongs to one area. The school sets each area
 * to "open" (no question asked), "ask" (the person being helped must allow it
 * during the session) or "closed". Some things are fixed and no setting opens
 * them:
 *   - NEVER: what only the person themself may do (their password and email,
 *     owner's powers, roles, payouts, another person's session, speaking or
 *     paying in their name, taking a quiz for them, taking data out).
 *   - money, messages and deleting always ask.
 * A path nobody has classified falls in "settings", and is refused while it
 * waits to be looked at (tests/realstack/suites/help checks every route).
 */
export const HELP_AREAS = ["learning", "records", "people", "settings", "account", "money", "messages", "delete"] as const;
export type HelpArea = (typeof HELP_AREAS)[number];
export type HelpRule = "open" | "ask" | "closed";

export const DEFAULT_RULES: Record<HelpArea, HelpRule> = {
  learning: "open",
  records: "ask",
  people: "ask",
  settings: "ask",
  account: "ask",
  money: "ask",
  messages: "ask",
  delete: "ask",
};
/** Never "open", whatever a school saves. */
export const ALWAYS_ASK: ReadonlySet<HelpArea> = new Set(["money", "messages", "delete"]);
/** Allowed once, then asked again. */
export const ONE_TIME: ReadonlySet<HelpArea> = new Set(["delete"]);

export function rulesOf(saved: unknown): Record<HelpArea, HelpRule> {
  const out = { ...DEFAULT_RULES };
  if (saved && typeof saved === "object" && !Array.isArray(saved)) {
    for (const a of HELP_AREAS) {
      const v = (saved as Record<string, unknown>)[a];
      if (v === "closed" || v === "ask" || (v === "open" && !ALWAYS_ASK.has(a))) out[a] = v;
    }
  }
  return out;
}

const W = ["POST", "PUT", "PATCH", "DELETE"];
type Never = { path: RegExp; methods?: string[] };

const NEVER: Never[] = [
  // Another session inside this one, and who may help.
  { path: /^\/help(\/|$)/ },
  { path: /^\/admin\/impersonate(\/|$)/ },
  { path: /^\/super-admin(\/|$)/ },
  { path: /^\/(internal|stripe)(\/|$)/ },
  // From the platform to a school's own admins.
  { path: /^\/platform-announcements(\/|$)/ },
  { path: /^\/assist(\/|$)/ },
  // Their sign-in, and which school they are in.
  { path: /^\/me\/(active-school|active-role|email-verification|end-views)(\/|$)/, methods: W },
  { path: /^\/auth(\/|$)/, methods: W },
  { path: /^\/me\/schools\/(overview|locate)$/ },
  { path: /^\/users\/me\/join-school$/ },
  { path: /^\/users\/[^/]+\/(reset-password|role|roles|test-mode)$/ },
  { path: /^\/bulk\/users\/(role|suspend|delete)/ },
  { path: /^\/permissions$/, methods: W },
  { path: /^\/(bulk\/)?invitations(\/|$)/, methods: W },
  { path: /^\/bulk-import(\/|$)/ },
  // The owner's powers and where the school's money goes.
  { path: /^\/ownership-transfers(\/|$)/ },
  { path: /^\/schools\/[^/]+\/(ownership-transfer|transfer-code|owner-powers|request-deletion|custom-domain|stripe)(\/|$)/ },
  { path: /^\/schools\/create$/ },
  { path: /^\/school-requests(\/|$)/ },
  { path: /^\/accounting\/(zelle\/settings|payment-instructions)$/, methods: W },
  // Paying, applying or giving in their name.
  { path: /^\/(tuition-payments|zelle\/reports|standalone-enrollments)(\/|$)/, methods: W },
  { path: /^\/(guest-[a-z]+)(\/|$)/ },
  { path: /^\/applications$/, methods: ["POST"] },
  { path: /^\/applications\/[^/]+\/(fee-checkout|admission-payment\/(checkout|confirm|terms))(\/|$)/ },
  { path: /^\/schools\/[^/]+\/(donations|waitlist)(\/|$)/, methods: W },
  // Speaking in their name.
  { path: /^\/(chat|messages|forum|video)(\/|$)/, methods: W },
  // Their private notes.
  { path: /^\/notes(\/|$)/ },
  { path: /^\/announcements$/, methods: ["POST"] },
  { path: /^\/parent-digest\/(send-now|test)$/ },
  // The assistant can act anywhere: it would go around every area here.
  { path: /^\/agent(\/|$)/ },
  // The books of a school they owned, and a copy of what was deleted.
  { path: /^\/(me\/)?school-records(\/|$)/ },
  { path: /^\/schools\/[^/]+\/(deletion-check|books)(\/|$)/ },
  { path: /^\/deleted-work(\/|$)/ },
  // Their school work.
  { path: /^\/quizzes\/[^/]+\/attempts(\/[^/]+(\/answers)?)?$/, methods: W },
  { path: /^\/assignments\/[^/]+\/(submissions(\/upload)?|watch-progress)$/, methods: ["POST"] },
  { path: /^\/lessons\/[^/]+\/complete$/ },
  { path: /^\/attendance\/checkin$/ },
  // Taking data out.
  { path: /\/export(\.csv)?(\/|$)|\/download$/ },
  { path: /^\/transcripts\/(shares|release)(\/|$)/, methods: W },
];

/** Needed by every page, says nothing private: no question asked. */
const ALWAYS_OPEN: Never[] = [
  { path: /^\/(healthz|platform\/status)?$/ },
  { path: /^\/auth\/me$/, methods: ["GET"] },
  { path: /^\/me\/(schools|email-verification)$/, methods: ["GET"] },
  { path: /^\/schools(\/|$)/, methods: ["GET"] },
  { path: /^\/permissions\/my$/, methods: ["GET"] },
  { path: /^\/sops(\/|$)/, methods: ["GET"] },
  { path: /^\/notifications\/unread-count$/, methods: ["GET"] },
];

const AREA_OF: [RegExp, HelpArea][] = [
  [/^\/(accounting|tuition|tuition-plans|tuition-payments|zelle|giving)(\/|$)/, "money"],
  [/^\/admissions\/(payment-settings|refunds)(\/|$)/, "money"],
  [/^\/applications\/[^/]+\/(admission-payment|fee-received|waive-fee)(\/|$)/, "money"],
  [/^\/(chat|messages|notes|forum|notifications)(\/|$)/, "messages"],
  [/^\/users\/me(\/|$)/, "account"],
  [/^\/(submissions|bulk\/submissions|gradebook|grades|transcripts?|certificates|progress|prior-grades|at-risk|analytics|students|parents|attendance|reports?)(\/|$)/, "records"],
  [/^\/courses\/[^/]+\/(attendance|progress|students)(\/|$)|^\/assignments\/[^/]+\/(submissions|extensions|watch-progress)(\/|$)|^\/bulk\/assignments\/[^/]+\/extensions(\/|$)/, "records"],
  [/^\/quizzes\/[^/]+\/(attempts|analytics)(\/|$)/, "records"],
  [/^\/programs\/(deleted|[^/]+\/delete-preview)$|^\/courses\/[^/]+\/audit-log$/, "people"],
  [/^\/(users|bulk\/users|invitations|bulk\/invitations|applications|bulk\/applications|admissions|search|activity-log|admin)(\/|$)/, "people"],
  [/^\/courses\/[^/]+\/enroll|^\/programs\/[^/]+\/(students|enroll-student)(\/|$)/, "people"],
  [/^\/(schools|permissions|reminders|parent-digest|convert)(\/|$)/, "settings"],
  [/^\/(courses|bulk\/courses|programs|modules|module-items|lessons|assignments|bulk\/assignments|quizzes|question-banks|terms|calendar|announcements|school-resources|resources|video|video-links|dashboard)(\/|$)/, "learning"],
];

const hit = (list: Never[], method: string, path: string) => list.some((r) => (!r.methods || r.methods.includes(method)) && r.path.test(path));

/** The person's own record by its id is their profile ("account"), not "people". */
const ownPath = (path: string, helpedId: string | undefined) =>
  helpedId ? path.replace(/^\/users\/([0-9a-f-]{32,36})(?=\/|$)/, (all, id: string) => (id.replace(/-/g, "") === helpedId.toLowerCase().replace(/-/g, "") ? "/users/me" : all)) : path;

/** A path the way Express compares it: any case, with or without a trailing slash. */
export const plainPath = (rawPath: string) => rawPath.split("?")[0].toLowerCase().replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
/** The area a path (from plainPath) belongs to. */
export const areaOf = (path: string): HelpArea | undefined => AREA_OF.find(([rx]) => rx.test(path))?.[1];

/** What one request needs. `known: false` when no rule names its path (treated as settings). */
export function classify(rawMethod: string, rawPath: string, helpedId?: string): { kind: "never" } | { kind: "open" } | { kind: "areas"; areas: HelpArea[]; known: boolean } {
  const method = rawMethod.toUpperCase() === "HEAD" ? "GET" : rawMethod.toUpperCase();
  const path = plainPath(rawPath);
  if (hit(NEVER, method, path)) return { kind: "never" };
  if (hit(ALWAYS_OPEN, method, path)) return { kind: "open" };
  const area = areaOf(ownPath(path, helpedId));
  const areas: HelpArea[] = [area ?? "settings"];
  if (method === "DELETE" || (method !== "GET" && /\/(delete|void|revoke|end|archive|delete-permanently)$/.test(path))) areas.push("delete");
  return { kind: "areas", areas, known: area !== undefined };
}
