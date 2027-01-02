import { getLocale, t } from "@/i18n";
import type { Audience, CategoryId, Guide, HelpCategoryInfo } from "../types";
import { ht } from "../i18n";
import { visitorGuides } from "./visitor";
import { everyoneGuides } from "./everyone";
import { studentGuides } from "./student";
import { teacherGuides } from "./teacher";
import { adminGuides } from "./admin";
import { parentGuides, staffGuides } from "./parent-staff";
import { superAdminGuides } from "./superAdmin";
import { admissionsGuides } from "./admissions";
import { accountingGuides } from "./accounting";

export const GUIDES: Guide[] = [
  ...visitorGuides,
  ...everyoneGuides,
  ...studentGuides,
  ...teacherGuides,
  ...adminGuides,
  ...parentGuides,
  ...staffGuides,
  ...superAdminGuides,
  ...admissionsGuides,
  ...accountingGuides,
];

/**
 * A guide in the current language: prose, tips and keywords swapped for their
 * translations (see ../i18n). Mock-screen labels are translated as they are
 * drawn (MockScreen), so element ids and animation targets never change.
 * English keywords are kept alongside the translated ones for search.
 */
const localized = new Map<string, Guide>();
function localize(g: Guide): Guide {
  const locale = getLocale();
  if (locale === "en") return g;
  const key = `${locale}:${g.slug}`;
  let out = localized.get(key);
  if (!out) {
    out = {
      ...g,
      title: ht(g.title),
      summary: ht(g.summary),
      where: ht(g.where),
      keywords: g.keywords && [...g.keywords.map((k) => ht(k)), ...g.keywords],
      steps: g.steps.map((s) => ({ ...s, title: ht(s.title), text: ht(s.text), tip: ht(s.tip) })),
      troubleshoot: g.troubleshoot?.map((x) => ({ problem: ht(x.problem), fix: ht(x.fix) })),
    };
    localized.set(key, out);
  }
  return out;
}

const BY_SLUG = new Map(GUIDES.map((g) => [g.slug, g]));
export const getGuide = (slug: string | undefined | null): Guide | undefined => {
  const g = slug ? BY_SLUG.get(slug) : undefined;
  return g && localize(g);
};

const CATEGORY_ICONS: [CategoryId, string][] = [
  ["start", "rocket"],
  ["account", "user"],
  ["communication", "message"],
  ["learning", "book"],
  ["grades", "award"],
  ["payments", "card"],
  ["teaching", "pen"],
  ["grading", "check"],
  ["insights", "chart"],
  ["people", "users"],
  ["academics", "layers"],
  ["finance", "wallet"],
  ["certificates", "award"],
  ["school-setup", "settings"],
  ["platform", "shield"],
];

/** Help topics in display order, titled in the current language. */
export function getCategories(): HelpCategoryInfo[] {
  return CATEGORY_ICONS.map(([id, icon]) => ({ id, icon, title: t(`help.categories.${id}.title`), blurb: t(`help.categories.${id}.blurb`) }));
}
export const categoryInfo = (id: CategoryId) => getCategories().find((c) => c.id === id)!;

/** "Teachers", "Parents"… in the current language. */
export const audienceLabel = (a: Audience): string => t(`help.audience.${a}`);

/** "Popular for you" per audience, in order. */
export const POPULAR: Record<Audience, string[]> = {
  visitor: ["find-a-school", "apply-to-a-school", "accept-an-invite", "sign-in-and-reset-password"],
  student: ["student-submit-assignment", "student-take-a-quiz", "student-modules-and-lessons", "student-live-class-checkin", "student-pay-tuition", "student-grades-and-transcript"],
  staff: ["staff-getting-started", "admin-terms", "profile-photo-and-details", "chat", "forum"],
  teacher: ["teacher-gradebook-rubrics", "teacher-quiz-builder", "teacher-create-assignment", "teacher-modules-and-lessons", "teacher-attendance", "teacher-at-risk"],
  parent: ["parent-getting-linked", "parent-dashboard", "parent-notifications", "change-password"],
  admin: ["admin-invite-people", "admin-bulk-import", "admin-courses", "admin-stripe-connect", "admin-accounting", "admin-certificate-settings"],
  super_admin: ["super-console-tour", "super-schools", "super-feature-flags", "super-announcements", "super-health", "super-advanced-settings"],
};

/** A guide only for the platform console (written for super admins alone). */
export const isPlatformOnly = (g: Pick<Guide, "roles">): boolean => g.roles.every((r) => r === "super_admin");

/**
 * Guides written for an audience ("all" = every guide). `viewer` is who is
 * looking: only a super admin ever gets platform-only guides (a school
 * admin's "all" and switcher used to list the console's guides too), and
 * owner-only guides (handing the school over) go to super admins and the
 * owner of the school the person is working in (`isOwner`), never to the
 * school's other admins.
 */
export function guidesFor(aud: Audience | "all", viewer: Audience = aud === "all" ? "admin" : aud, isOwner = false): Guide[] {
  const pool = aud === "all" ? GUIDES : GUIDES.filter((g) => g.roles.includes(aud));
  return pool
    .filter((g) => viewer === "super_admin" || !isPlatformOnly(g))
    .filter((g) => !g.ownerOnly || viewer === "super_admin" || isOwner)
    .map(localize);
}

/**
 * Whether a viewer may open a guide: one written for them; a school admin
 * also every guide for school roles (to help their people); only a super
 * admin the platform console's guides; owner-only guides the owner and
 * super admins.
 */
export function canView(viewer: Audience, g: Guide, isOwner = false): boolean {
  if (viewer === "super_admin") return true;
  if (g.ownerOnly && !isOwner) return false;
  if (viewer === "admin") return !isPlatformOnly(g);
  return g.roles.includes(viewer);
}

/** Estimated reading/watching time in minutes. */
export function readMinutes(g: Guide): number {
  const words = [g.summary, ...g.steps.flatMap((s) => [s.title, s.text, s.tip ?? ""]), ...(g.troubleshoot ?? []).flatMap((t) => [t.problem, t.fix])]
    .join(" ").split(/\s+/).filter(Boolean).length;
  const seconds = (words / 200) * 60 + (g.format === "animated" ? g.steps.length * 4.5 : 0);
  return Math.max(1, Math.ceil(seconds / 60));
}

/** Simple ranked search: every word must match somewhere; title and keywords weigh more.
 *  Searches the guides as given, so pass localized guides (guidesFor) to search in the viewer's language. */
export function searchGuides(pool: Guide[], query: string): Guide[] {
  const locale = getLocale();
  // case- and accent-insensitive, so "frequencia" finds "Frequência"
  const lower = (x: string) => x.toLocaleLowerCase(locale).normalize("NFD").replace(/\p{M}/gu, "");
  const words = lower(query).split(/\s+/).filter((w) => w.length > 1);
  if (!words.length) return [];
  const scored: { g: Guide; score: number }[] = [];
  for (const g of pool) {
    const title = lower(g.title);
    const keys = lower((g.keywords ?? []).join(" "));
    const summary = lower(`${g.summary} ${g.where ?? ""}`);
    const body = lower(g.steps.map((s) => `${s.title} ${s.text} ${s.tip ?? ""}`).join(" "));
    let score = 0;
    let all = true;
    for (const w of words) {
      const s = (title.includes(w) ? 4 : 0) + (keys.includes(w) ? 3 : 0) + (summary.includes(w) ? 2 : 0) + (body.includes(w) ? 1 : 0);
      if (!s) { all = false; break; }
      score += s;
    }
    if (all) scored.push({ g, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((x) => x.g);
}
