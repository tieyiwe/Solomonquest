/**
 * The search palette's index of pages, sub-pages (tabs and sections) and
 * actions, per role.
 *
 * Built from the same menu definitions as the sidebars and the phone tab bar
 * (components/layout/navConfig.ts), so a page is findable exactly when it is
 * in the viewer's menu: every sub-page and action hangs off a menu page and
 * is dropped when that page isn't in the viewer's menu (an admin-only page
 * never shows for a teacher or student). Titles, breadcrumb paths and
 * keywords are translated; English keywords are always searched too.
 *
 * Deep links: `?tab=` opens a tab, `?action=` presses the page's matching
 * data-sq-action button, `#id` scrolls to a section (components/search/DeepLinks).
 */
import { ALL_ON, latestFeatures, latestStudiesHere, openTab, withFeatures, type RoleFeature, type RoleFeatures } from "@/lib/roleFeatures";
import {
  ArrowRightLeft, Award, Bell, BookOpen, CalendarCheck, CreditCard, FileText, Globe, KeyRound, Layers, LayoutList,
  Mail, Megaphone, Palette, PlusCircle, Settings, Trash2, UserPlus, Users, Video, Wallet, type LucideIcon,
} from "lucide-react";
import { t, tEn } from "@/i18n";
import {
  getAdminLinks,
  getParentLinks,
  getParentMoreLinks,
  getSettingsSubLinks,
  getStudentLinks,
  getTeacherLinks,
  NAV_GROUPS,
  type NavLink,
} from "@/components/layout/navConfig";

export type NavKind = "page" | "action";

export interface NavEntry {
  id: string;
  kind: NavKind;
  title: string;
  /** Breadcrumb of parents, e.g. ["Accounting"] for "Accounting › Zelle". */
  path: string[];
  href: string;
  icon: LucideIcon;
  /** Translated + English synonyms, lower-cased and accent-free. */
  keywords: string;
  /** English title (so "users" finds "Usuários" for a Portuguese reader). */
  titleEn: string;
}

export interface NavContext {
  role: string | null | undefined;
  canViewOverview?: boolean;
  courses?: { id: string; title: string }[];
  features?: RoleFeatures;
}

/** Lower-case, accent-free, so "frequencia" matches "Frequência". */
export function fold(s: string): string {
  return s.toLocaleLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

/** Synonyms for an entry id: `search.kw.<id>` in the viewer's language plus English. */
function keywordsFor(id: string): string {
  // "admin-accounting" also uses the shared "accounting" synonyms.
  const ids = [id, id.replace(/^(admin|teacher|student|parent)-/, "")];
  const parts: string[] = [];
  for (const k of new Set(ids)) {
    const key = `search.kw.${k}`;
    const local = t(key);
    if (local !== key) parts.push(local, tEn(key));
  }
  return fold(parts.join(" "));
}

interface SubDef {
  id: string;
  parent: string; // menu href it hangs off
  titleKey: string;
  /** Only for who may do this (Role Permissions). */
  needs?: RoleFeature;
  href: string;
  icon?: LucideIcon;
  kind?: NavKind;
}

/** Tabs and sections inside menu pages (all roles; filtered by the parent being in the menu). */
const SUBPAGES: SubDef[] = [
  // Admin › Users
  { id: "users-teachers", parent: "/dashboard/admin/users", titleKey: "admin.users.tabTeachers", href: "/dashboard/admin/users?tab=teachers" },
  { id: "users-students", parent: "/dashboard/admin/users", titleKey: "admin.users.tabStudents", href: "/dashboard/admin/users?tab=students" },
  { id: "users-staff", parent: "/dashboard/admin/users", titleKey: "admin.users.tabStaff", href: "/dashboard/admin/users?tab=staff" },
  { id: "users-parents", parent: "/dashboard/admin/users", titleKey: "admin.users.tabParents", href: "/dashboard/admin/users?tab=parents" },
  { id: "users-invitations", parent: "/dashboard/admin/users", titleKey: "admin.users.tabInvitations", href: "/dashboard/admin/users?tab=invitations", icon: Mail },
  // Admin › Accounting
  { id: "accounting-overview", parent: "/dashboard/admin/accounting", titleKey: "accounting.page.tabOverview", href: "/dashboard/admin/accounting?tab=overview" },
  { id: "accounting-students", parent: "/dashboard/admin/accounting", titleKey: "accounting.page.tabStudents", href: "/dashboard/admin/accounting?tab=students" },
  { id: "accounting-expenses", parent: "/dashboard/admin/accounting", titleKey: "accounting.page.tabExpenses", href: "/dashboard/admin/accounting?tab=expenses" },
  { id: "accounting-zelle", parent: "/dashboard/admin/accounting", titleKey: "zelle.queue.tab", href: "/dashboard/admin/accounting?tab=zelle", icon: ArrowRightLeft },
  { id: "accounting-settings", parent: "/dashboard/admin/accounting", titleKey: "accounting.page.tabSettings", href: "/dashboard/admin/accounting?tab=settings", icon: Settings },
  // Admin › Tuition
  { id: "tuition-fees", parent: "/dashboard/admin/tuition", titleKey: "accounting.tuition.setupTitle", href: "/dashboard/admin/tuition#fees-heading" },
  { id: "tuition-admission-payments", parent: "/dashboard/admin/tuition", titleKey: "admissionPayments.settings.title", href: "/dashboard/admin/tuition#admission-payments" },
  { id: "tuition-charges", parent: "/dashboard/admin/tuition", titleKey: "accounting.tuition.chargesTitle", href: "/dashboard/admin/tuition#charges-heading" },
  // Admin › Giving
  { id: "giving-sponsorships", parent: "/dashboard/admin/giving", titleKey: "giving.admin.tabSponsorships", href: "/dashboard/admin/giving?tab=sponsorships" },
  { id: "giving-donations", parent: "/dashboard/admin/giving", titleKey: "giving.admin.tabDonations", href: "/dashboard/admin/giving?tab=donations" },
  { id: "giving-settings", parent: "/dashboard/admin/giving", titleKey: "giving.admin.tabSettings", href: "/dashboard/admin/giving?tab=settings", icon: Settings },
  // Admin › Programs
  { id: "programs-list", parent: "/dashboard/admin/programs", titleKey: "admin.programs.tabPrograms", href: "/dashboard/admin/programs?tab=programs" },
  { id: "programs-deleted", parent: "/dashboard/admin/programs", titleKey: "admin.programs.tabDeleted", href: "/dashboard/admin/programs?tab=deleted", icon: Trash2 },
  // Admin › Admissions
  { id: "admissions-waitlist", parent: "/dashboard/admin/admissions", titleKey: "waitlist.admin.title", href: "/dashboard/admin/admissions/waitlist" },
  { id: "admissions-settings", parent: "/dashboard/admin/admissions", titleKey: "admin.admissionSettings.title", href: "/dashboard/admin/admissions/settings", icon: Settings },
  { id: "admissions-details", parent: "/dashboard/admin/admissions", titleKey: "admin.admissionSettings.tabDetails", href: "/dashboard/admin/admissions/settings?tab=details" },
  { id: "admissions-fee", parent: "/dashboard/admin/admissions", titleKey: "admin.admissionSettings.applicationFee", href: "/dashboard/admin/admissions/settings?tab=fee", icon: CreditCard },
  { id: "admissions-programs", parent: "/dashboard/admin/admissions", titleKey: "admin.admissionSettings.tabPrograms", href: "/dashboard/admin/admissions/settings?tab=programs" },
  // Admin › Certificates
  { id: "certificates-settings", parent: "/dashboard/admin/certificates", titleKey: "admin.certificates.tabSettings", href: "/dashboard/admin/certificates?tab=settings" },
  { id: "certificates-pending", parent: "/dashboard/admin/certificates", titleKey: "admin.certificates.tabPending", href: "/dashboard/admin/certificates?tab=pending" },
  { id: "certificates-issued", parent: "/dashboard/admin/certificates", titleKey: "admin.certificates.tabIssued", href: "/dashboard/admin/certificates?tab=issued" },
  // Admin › Bulk import, Parent digest
  { id: "bulk-students", parent: "/dashboard/admin/bulk-import", titleKey: "admin.bulk.tabStudents", href: "/dashboard/admin/bulk-import?tab=students" },
  { id: "bulk-courses", parent: "/dashboard/admin/bulk-import", titleKey: "admin.bulk.tabCourses", href: "/dashboard/admin/bulk-import?tab=courses" },
  { id: "digest-email", parent: "/dashboard/admin/parent-digest", titleKey: "admin.digest.email", href: "/dashboard/admin/parent-digest?tab=email" },
  { id: "digest-inapp", parent: "/dashboard/admin/parent-digest", titleKey: "admin.digest.inApp", href: "/dashboard/admin/parent-digest?tab=inapp" },
  // Admin › Attendance (same page as the teacher's)
  { id: "admin-attendance-summary", parent: "/dashboard/admin/attendance", titleKey: "attendance.tabs.summary", href: "/dashboard/admin/attendance?tab=summary" },
  { id: "admin-attendance-changes", parent: "/dashboard/admin/attendance", titleKey: "attendance.tabs.changes", href: "/dashboard/admin/attendance?tab=changes" },
  // Admin › Settings
  { id: "settings-permissions", parent: "/dashboard/admin/settings", titleKey: "admin.settings.tabPermissions", href: "/dashboard/admin/settings?tab=permissions" },
  { id: "settings-form", parent: "/dashboard/admin/settings", titleKey: "admin.settings.tabForm", href: "/dashboard/admin/settings?tab=form" },
  { id: "settings-school", parent: "/dashboard/admin/settings", titleKey: "admin.settings.tabSchool", href: "/dashboard/admin/settings?tab=school" },
  { id: "settings-reminders", parent: "/dashboard/admin/settings", titleKey: "admin.settings.tabReminders", href: "/dashboard/admin/settings?tab=reminders", icon: Bell },
  { id: "settings-agent", parent: "/dashboard/admin/settings", titleKey: "admin.settings.aiAssistant", href: "/dashboard/admin/settings?tab=agent" },
  // Admin › Branding
  { id: "branding-identity", parent: "/dashboard/admin/branding", titleKey: "admin.branding.tabIdentity", href: "/dashboard/admin/branding?tab=identity", icon: Palette },
  { id: "branding-colors", parent: "/dashboard/admin/branding", titleKey: "admin.branding.tabColors", href: "/dashboard/admin/branding?tab=colors", icon: Palette },
  { id: "branding-domain", parent: "/dashboard/admin/branding", titleKey: "admin.branding.tabDomain", href: "/dashboard/admin/branding?tab=domain", icon: Globe },
  // Teacher › Attendance
  { id: "attendance-roll", parent: "/dashboard/teacher/attendance", titleKey: "attendance.tabs.roll", href: "/dashboard/teacher/attendance?tab=roll" },
  { id: "attendance-summary", parent: "/dashboard/teacher/attendance", titleKey: "attendance.tabs.summary", href: "/dashboard/teacher/attendance?tab=summary" },
  { id: "attendance-changes", parent: "/dashboard/teacher/attendance", titleKey: "attendance.tabs.changes", href: "/dashboard/teacher/attendance?tab=changes" },
];

/** Things to do, each opening the right page (and dialog) directly. */
const ACTIONS: SubDef[] = [
  { id: "act-invite", parent: "/dashboard/admin/users", titleKey: "search.actions.invite", href: "/dashboard/admin/users?tab=teachers&action=invite", icon: UserPlus, kind: "action" },
  { id: "act-invite-student", parent: "/dashboard/admin/users", titleKey: "search.actions.inviteStudent", href: "/dashboard/admin/users?tab=students&action=invite", icon: UserPlus, kind: "action" },
  { id: "act-new-course", parent: "/dashboard/admin/courses", titleKey: "search.actions.newCourse", href: "/dashboard/admin/courses?action=new-course", icon: PlusCircle, kind: "action" },
  { id: "act-new-program", parent: "/dashboard/admin/programs", titleKey: "search.actions.newProgram", href: "/dashboard/admin/programs?tab=programs&action=new-program", icon: Layers, kind: "action" },
  { id: "act-record-payment", parent: "/dashboard/admin/accounting", titleKey: "search.actions.recordPayment", href: "/dashboard/admin/accounting?tab=students", icon: Wallet, kind: "action" },
  { id: "act-zelle", parent: "/dashboard/admin/accounting", titleKey: "search.actions.confirmZelle", href: "/dashboard/admin/accounting?tab=zelle", icon: ArrowRightLeft, kind: "action" },
  { id: "act-set-tuition", parent: "/dashboard/admin/tuition", titleKey: "search.actions.setTuition", href: "/dashboard/admin/tuition#fees-heading", icon: Wallet, kind: "action" },
  { id: "act-admin-announce", parent: "/dashboard/admin", titleKey: "search.actions.newAnnouncement", href: "/dashboard/admin?action=new-announcement", icon: Megaphone, kind: "action" },
  { id: "act-admin-attendance", parent: "/dashboard/admin/attendance", titleKey: "search.actions.takeAttendance", href: "/dashboard/admin/attendance", icon: CalendarCheck, kind: "action" },
  { id: "act-new-assignment", needs: "assignments_manage", parent: "/dashboard/teacher/assignments", titleKey: "search.actions.newAssignment", href: "/dashboard/teacher/assignments?action=new-assignment", icon: PlusCircle, kind: "action" },
  { id: "act-new-quiz", needs: "quizzes_manage", parent: "/dashboard/teacher/assignments", titleKey: "search.actions.newQuiz", href: "/dashboard/teacher/quiz-builder", icon: LayoutList, kind: "action" },
  { id: "act-take-attendance", needs: "attendance_take", parent: "/dashboard/teacher/attendance", titleKey: "search.actions.takeAttendance", href: "/dashboard/teacher/attendance?tab=roll", icon: CalendarCheck, kind: "action" },
  { id: "act-live-class", needs: "video_start", parent: "/dashboard/teacher", titleKey: "search.actions.startLiveClass", href: "/dashboard/teacher", icon: Video, kind: "action" },
  { id: "act-hand-in", needs: "assignments_submit", parent: "/dashboard/student/assignments", titleKey: "search.actions.handIn", href: "/dashboard/student/assignments", icon: FileText, kind: "action" },
  { id: "act-pay-tuition", parent: "/dashboard/student/tuition", titleKey: "search.actions.payTuition", href: "/dashboard/student/tuition", icon: Wallet, kind: "action" },
  { id: "act-parent-pay", parent: "/dashboard/parent/tuition", titleKey: "search.actions.payTuition", href: "/dashboard/parent/tuition", icon: Wallet, kind: "action" },
];

/** Account pages every signed-in person has (profile sections are #anchors on /profile). */
function accountEntries(): NavEntry[] {
  const profile = t("nav.profile");
  const mk = (id: string, title: string, titleEnKey: string, href: string, icon: LucideIcon, kind: NavKind, path: string[]): NavEntry => ({
    id, kind, title, titleEn: fold(tEn(titleEnKey)), path, href, icon, keywords: keywordsFor(id),
  });
  return [
    mk("profile", profile, "nav.profile", "/profile", Users, "page", []),
    mk("profile-language", t("profile.language.title"), "profile.language.title", "/profile#myprofilepage-language", Globe, "page", [profile]),
    mk("profile-password", t("profile.password.title"), "profile.password.title", "/profile#myprofilepage-current-password", KeyRound, "page", [profile]),
    mk("profile-email", t("profile.email.title"), "profile.email.title", "/profile#myprofilepage-new-email", Mail, "page", [profile]),
    mk("notification-settings", t("layout.notificationSettings"), "layout.notificationSettings", "/settings/notifications", Bell, "page", []),
    mk("notifications", t("layout.notifications"), "layout.notifications", "/notifications", Bell, "page", []),
    mk("act-change-language", t("search.actions.changeLanguage"), "search.actions.changeLanguage", "/profile#myprofilepage-language", Globe, "action", [profile]),
    mk("act-change-password", t("search.actions.changePassword"), "search.actions.changePassword", "/profile#myprofilepage-current-password", KeyRound, "action", [profile]),
  ];
}

/** The viewer's own menu (same as their sidebar / tab bar + More). */
export function menuFor(role: string | null | undefined): NavLink[] {
  if (role === "admin" || role === "super_admin") {
    // Settings and its sub-pages sit outside the grouped list in the sidebar.
    return getAdminLinks();
  }
  if (role === "teacher") return withFeatures(getTeacherLinks());
  if (role === "parent") return [...getParentLinks(), ...getParentMoreLinks()];
  if (role === "student" || role === "staff") return withFeatures(getStudentLinks(role, latestStudiesHere()));
  return [];
}

/** Section name for a menu page ("Finance" for Tuition), admins only. */
function sectionFor(href: string): string | null {
  const settings = new Set(["/dashboard/admin/settings", ...getSettingsSubLinks().map((l) => l.href)]);
  if (settings.has(href)) return t("nav.groups.school");
  const g = NAV_GROUPS.find((x) => x.hrefs.includes(href));
  return g ? t(g.labelKey) : null;
}

function idFromHref(href: string): string {
  return href.replace(/^\/dashboard\//, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "home";
}

export function buildNavIndex(ctx: NavContext): NavEntry[] {
  const role = ctx.role;
  const isAdmin = role === "admin" || role === "super_admin";
  const features = isAdmin ? ALL_ON : ctx.features ?? latestFeatures();
  const menu = menuFor(role);
  const byHref = new Map(menu.map((l) => [l.href, l]));
  const out: NavEntry[] = [];
  const seen = new Set<string>();
  const push = (e: NavEntry) => {
    const key = `${e.kind}:${e.href}:${e.title}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(e);
  };

  // 1. Menu pages.
  for (const l of menu) {
    const id = idFromHref(l.href);
    const section = isAdmin ? sectionFor(l.href) : null;
    push({
      id,
      kind: "page",
      title: l.label,
      titleEn: fold(enLabel(l.href, role)),
      path: section && section !== l.label ? [section] : [],
      href: l.href,
      icon: l.icon,
      keywords: keywordsFor(id),
    });
  }
  if (isAdmin && ctx.canViewOverview) {
    push({ id: "all-schools", kind: "page", title: t("schools.overview.title"), titleEn: fold(tEn("schools.overview.title")), path: [t("schools.nav.group")], href: "/dashboard/admin/schools", icon: Layers, keywords: keywordsFor("all-schools") });
  }
  if (role === "super_admin") {
    push({ id: "platform-admin", kind: "page", title: t("nav.platformAdmin"), titleEn: fold(tEn("nav.platformAdmin")), path: [], href: "/super_admin", icon: Settings, keywords: keywordsFor("platform-admin") });
  }

  // 2. Tabs / sections and 3. actions, only under pages in this menu.
  for (const d of [...SUBPAGES, ...ACTIONS]) {
    const parent = byHref.get(d.parent);
    if (!parent || (d.needs && !features[d.needs])) continue;
    push({
      id: d.id,
      kind: d.kind ?? "page",
      title: t(d.titleKey),
      titleEn: fold(tEn(d.titleKey)),
      path: [parent.label],
      href: d.href,
      icon: d.icon ?? parent.icon,
      keywords: keywordsFor(d.id),
    });
  }

  // 4. Courses and their tabs (teachers and students: their own courses).
  if (role === "teacher" || role === "student") {
    const base = role === "teacher" ? "/dashboard/teacher/courses" : "/dashboard/student/courses";
    const tabs =
      role === "teacher"
        ? ["overview", "students", "modules", "progress", "resources", "assignments", "quizzes", "video"].map((v) => [v, `course.detail.tabs.${v}`])
        : ["overview", "modules", "resources", "assignments", "quizzes", "classmates", "video"].map((v) => [v, v === "video" ? "student.course.tabs.live" : `student.course.tabs.${v}`]);
    for (const c of ctx.courses ?? []) {
      const href = `${base}/${c.id}`;
      push({ id: `course-${c.id}`, kind: "page", title: c.title, titleEn: "", path: [t("nav.myCourses")], href, icon: BookOpen, keywords: keywordsFor("course") });
      for (const [value, key] of tabs) {
        if (value === "overview" || openTab(value, features) !== value) continue;
        push({ id: `course-${c.id}-${value}`, kind: "page", title: t(key), titleEn: fold(tEn(key)), path: [c.title], href: `${href}?tab=${value}`, icon: BookOpen, keywords: keywordsFor(`course-tab-${value}`) });
      }
      if (role === "teacher" && features.announcements_post) {
        push({ id: `course-${c.id}-announce`, kind: "action", title: t("search.actions.newAnnouncementIn", { course: c.title }), titleEn: fold(tEn("search.actions.newAnnouncement")), path: [c.title], href: `${href}?tab=overview#announce`, icon: Megaphone, keywords: keywordsFor("act-admin-announce") });
      }
    }
  }

  if (role) for (const e of accountEntries()) push(e);
  return out;
}

/** English label of a menu link (labels are already translated in `menuFor`). */
function enLabel(href: string, role: string | null | undefined): string {
  const keyByHref: Record<string, string> = {};
  const all: [string, string][] = [
    ["/dashboard/admin", "nav.overview"], ["/dashboard/teacher", "nav.overview"], ["/dashboard/student", "nav.overview"], ["/dashboard/parent", "nav.overview"],
    ["/calendar", "nav.calendar"], ["/dashboard/admin/users", "nav.users"], ["/dashboard/admin/courses", "nav.courses"],
    ["/dashboard/admin/tuition", "nav.tuition"], ["/dashboard/student/tuition", "nav.tuition"], ["/dashboard/parent/tuition", "nav.tuition"],
    ["/dashboard/admin/accounting", "nav.accounting"], ["/dashboard/admin/giving", "nav.giving"], ["/dashboard/admin/programs", "nav.programs"], ["/dashboard/admin/terms", "nav.termsScheduling"], ["/dashboard/teacher/terms", "nav.terms"], ["/dashboard/student/terms", "nav.terms"],
    ["/dashboard/admin/admissions", "nav.admissions"], ["/dashboard/admin/resources", "nav.resources"], ["/dashboard/teacher/resources", "nav.resources"], ["/resources", "nav.schoolResources"],
    ["/dashboard/admin/certificates", "nav.certificates"], ["/dashboard/student/certificates", "nav.certificates"],
    ["/dashboard/admin/question-banks", "nav.questionBanks"], ["/dashboard/teacher/question-banks", "nav.questionBanks"],
    ["/dashboard/admin/bulk-import", "nav.bulkImport"], ["/dashboard/admin/analytics", "nav.analytics"], ["/dashboard/teacher/analytics", "nav.analytics"],
    ["/dashboard/admin/activity", "nav.activity"], ["/dashboard/admin/at-risk", "nav.atRisk"], ["/dashboard/teacher/at-risk", "nav.atRisk"],
    ["/dashboard/admin/attendance", "nav.attendance"], ["/dashboard/teacher/attendance", "nav.attendance"], ["/dashboard/admin/audit-log", "nav.auditLog"], ["/dashboard/admin/deleted-work", "nav.deletedWork"],
    ["/chat", "nav.chat"], ["/messages", "nav.messages"], ["/forum", "nav.forum"], ["/dashboard/admin/parent-digest", "nav.parentDigest"], ["/sops", "nav.sops"], ["/help-sessions", "nav.helpSessions"],
    ["/dashboard/admin/reminders", "nav.reminders"], ["/dashboard/teacher/reminders", "nav.reminders"], ["/dashboard/admin/branding", "nav.branding"],
    ["/dashboard/admin/danger-zone", "nav.dangerZone"], ["/dashboard/admin/settings", "nav.settings"], ["/help", "nav.helpCenter"],
    ["/dashboard/teacher/assignments", "nav.assignments"], ["/dashboard/student/assignments", "nav.assignments"],
    ["/dashboard/teacher/gradebook", "nav.gradebook"], ["/dashboard/student/quizzes", "nav.quizzes"], ["/dashboard/student/transcript", "nav.transcript"],
    ["/reports/students/me", "nav.progressReport"], ["/notifications", "layout.notifications"], ["/profile", "nav.profile"],
  ];
  for (const [h, k] of all) keyByHref[h] = k;
  void role;
  return keyByHref[href] ? tEn(keyByHref[href]) : "";
}

/** Destinations shown before anything is typed. */
export const POPULAR: Record<string, string[]> = {
  admin: ["/dashboard/admin/users", "/dashboard/admin/courses", "/dashboard/admin/accounting", "/dashboard/admin/admissions", "/dashboard/admin/tuition", "/dashboard/admin/settings"],
  teacher: ["/dashboard/teacher/assignments", "/dashboard/teacher/gradebook", "/dashboard/teacher/attendance", "/dashboard/teacher/quiz-builder", "/calendar", "/chat"],
  student: ["/dashboard/student/assignments", "/dashboard/student/quizzes", "/dashboard/student/transcript", "/dashboard/student/tuition", "/calendar"],
  staff: ["/dashboard/admin/terms", "/sops", "/calendar", "/chat"],
  parent: ["/dashboard/parent", "/dashboard/parent/tuition", "/messages", "/calendar"],
};

export function popularEntries(entries: NavEntry[], role: string | null | undefined): NavEntry[] {
  const list = POPULAR[role === "super_admin" ? "admin" : role ?? ""] ?? [];
  return list.map((h) => entries.find((e) => e.href === h)).filter((e): e is NavEntry => !!e);
}

/** One edit (insert, delete, substitute or swap) apart? Cheap typo tolerance. */
function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

function wordScore(w: string, e: { title: string; titleEn: string; path: string; keywords: string }): number {
  const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (e.title === w) return 100;
  if (e.title.startsWith(w)) return 80;
  const tw = words(e.title);
  if (tw.some((x) => x.startsWith(w))) return 65;
  if (e.titleEn && (e.titleEn.startsWith(w) || words(e.titleEn).some((x) => x.startsWith(w)))) return 55;
  const kw = words(e.keywords);
  if (kw.some((x) => x.startsWith(w))) return 45;
  if (w.length < 2) return 0; // one letter: only word starts
  if (e.title.includes(w)) return 40;
  if (words(e.path).some((x) => x.startsWith(w))) return 25;
  if (e.keywords.includes(w)) return 20;
  // One typo: against whole words, or the start of a longer word ("acounting").
  if (w.length >= 4 && [...tw, ...kw].some((x) => withinOneEdit(w, x) || (x.length > w.length && withinOneEdit(w, x.slice(0, w.length))))) return 10;
  return 0;
}

/** Ranked matches: every typed word must hit the title, path or keywords. */
export function searchNav(entries: NavEntry[], query: string, limit = 12): NavEntry[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored: { e: NavEntry; s: number }[] = [];
  for (const e of entries) {
    const f = { title: fold(e.title), titleEn: e.titleEn, path: fold(e.path.join(" ")), keywords: e.keywords };
    let total = 0;
    let ok = true;
    for (const w of words) {
      const s = wordScore(w, f);
      if (!s) {
        ok = false;
        break;
      }
      total += s;
    }
    // Pages before actions on a tie; shallower pages first.
    if (ok) scored.push({ e, s: total - e.path.length * 2 + (e.kind === "page" ? 1 : 0) });
  }
  return scored.sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.e);
}
