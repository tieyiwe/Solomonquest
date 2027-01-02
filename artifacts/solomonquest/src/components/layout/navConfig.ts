import {
  LayoutDashboard, Users, BookOpen, Settings, CheckSquare, FolderOpen, HelpCircle, Handshake, BarChart2, Bell,
  AlertTriangle, MessageSquare, Paintbrush, Layers, CalendarDays, CalendarRange, History,
  FileX2, DollarSign,
  Wallet, Award, Upload, Library, Mail, Activity, CalendarCheck, BookOpenCheck, FileText, ClipboardList,
  AlarmClock, Scroll, FileBarChart, HandHeart, type LucideIcon,
} from "lucide-react";
import { t } from "@/i18n";

/**
 * Every role's menu, in one place: the sidebars, the phone tab bar and
 * "More" sheet, and the search palette's page index (lib/navIndex.ts) all
 * read these, so they can't drift apart.
 */
export interface NavLink {
  href: string;
  label: string;
  shortLabel?: string;
  icon: LucideIcon;
  exact?: boolean;
}

export function getAdminLinks(): NavLink[] {
  return [
  { href: "/dashboard/admin", label: t("nav.overview"), icon: LayoutDashboard },
  { href: "/calendar", label: t("nav.calendar"), icon: CalendarDays },
  { href: "/dashboard/admin/users", label: t("nav.users"), icon: Users },
  { href: "/dashboard/admin/courses", label: t("nav.courses"), icon: BookOpen },
  { href: "/dashboard/admin/tuition", label: t("nav.tuition"), icon: DollarSign },
  { href: "/dashboard/admin/accounting", label: t("nav.accounting"), icon: Wallet },
  { href: "/dashboard/admin/giving", label: t("nav.giving"), icon: HandHeart },
  { href: "/dashboard/admin/programs", label: t("nav.programs"), icon: Layers },
  { href: "/dashboard/admin/terms", label: t("nav.termsScheduling"), icon: CalendarRange },
  { href: "/dashboard/admin/admissions", label: t("nav.admissions"), icon: CheckSquare },
  { href: "/dashboard/admin/resources", label: t("nav.resources"), icon: FolderOpen },
  { href: "/dashboard/admin/certificates", label: t("nav.certificates"), icon: Award },
  { href: "/dashboard/admin/question-banks", label: t("nav.questionBanks"), icon: Library },
  { href: "/dashboard/admin/bulk-import", label: t("nav.bulkImport"), icon: Upload },
  { href: "/dashboard/admin/analytics", label: t("nav.analytics"), icon: BarChart2 },
  { href: "/dashboard/admin/activity", label: t("nav.activity"), icon: Activity },
  { href: "/dashboard/admin/at-risk", label: t("nav.atRisk"), icon: AlertTriangle },
  { href: "/dashboard/admin/attendance", label: t("nav.attendance"), icon: CalendarCheck },
  { href: "/dashboard/admin/audit-log", label: t("nav.auditLog"), icon: History },
  { href: "/dashboard/admin/deleted-work", label: t("nav.deletedWork"), icon: FileX2 },
  { href: "/chat", label: t("nav.chat"), icon: MessageSquare },
  { href: "/dashboard/admin/parent-digest", label: t("nav.parentDigest"), icon: Mail },
  { href: "/help-sessions", label: t("nav.helpSessions"), icon: Handshake },
  { href: "/sops", label: t("nav.sops"), icon: BookOpenCheck },
  // Settings sub-links kept here so BottomNav includes them
  { href: "/dashboard/admin/reminders", label: t("nav.reminders"), icon: Bell },
  { href: "/dashboard/admin/branding", label: t("nav.branding"), icon: Paintbrush },
  { href: "/dashboard/admin/danger-zone", label: t("nav.dangerZone"), icon: AlertTriangle },
  { href: "/dashboard/admin/settings", label: t("nav.settings"), icon: Settings },
  ];
}

// Sidebar sections (display grouping only — routes and order of adminLinks are unchanged).
export const NAV_GROUPS: { labelKey: string; hrefs: string[] }[] = [
  { labelKey: "nav.groups.overview", hrefs: ["/dashboard/admin", "/calendar", "/dashboard/admin/analytics", "/dashboard/admin/activity"] },
  {
    labelKey: "nav.groups.academics",
    hrefs: [
      "/dashboard/admin/users",
      "/dashboard/admin/courses",
      "/dashboard/admin/programs",
      "/dashboard/admin/terms",
      "/dashboard/admin/admissions",
      "/dashboard/admin/resources",
      "/dashboard/admin/at-risk",
      "/dashboard/admin/attendance",
      "/dashboard/admin/certificates",
      "/dashboard/admin/question-banks",
    ],
  },
  { labelKey: "nav.groups.finance", hrefs: ["/dashboard/admin/tuition", "/dashboard/admin/accounting", "/dashboard/admin/giving"] },
  // Help Center lives once, in the sidebar footer (it opens the help drawer).
  { labelKey: "nav.groups.communication", hrefs: ["/chat", "/help-sessions", "/dashboard/admin/parent-digest"] },
  // Danger Zone lives under Settings (after Branding), not here.
  { labelKey: "nav.groups.administration", hrefs: ["/dashboard/admin/audit-log", "/dashboard/admin/deleted-work", "/dashboard/admin/bulk-import", "/sops"] },
];

export function getSettingsSubLinks() {
  return [
    { href: "/dashboard/admin/reminders", label: t("nav.reminders"), icon: Bell },
    { href: "/dashboard/admin/branding", label: t("nav.branding"), icon: Paintbrush },
    { href: "/dashboard/admin/danger-zone", label: t("nav.dangerZone"), icon: AlertTriangle },
  ];
}

export const SETTINGS_SUB_HREFS = ["/dashboard/admin/reminders", "/dashboard/admin/branding", "/dashboard/admin/danger-zone"];
const settingsHrefs = new Set(SETTINGS_SUB_HREFS);
export function getMainLinks() {
  return getAdminLinks().filter(
    (l) => l.href !== "/dashboard/admin/settings" && !settingsHrefs.has(l.href)
  );
}

/** Admin tab bar (4 most-used) and the rest, for the "More" sheet. */
export function getAdminBottomNav() {
  const adminLinks = getAdminLinks();
  const primary = pickTabs(adminLinks, ADMIN_TAB_HREFS);
  const primaryHrefs = new Set(primary.map((l) => l.href));
  return { primary, overflow: adminLinks.filter((l) => !primaryHrefs.has(l.href)) };
}

export function getTeacherLinks(): NavLink[] {
  return [
    { href: "/dashboard/teacher", label: t("nav.overview"), icon: LayoutDashboard, exact: true },
    { href: "/calendar", label: t("nav.calendar"), icon: CalendarDays, exact: false },
    { href: "/dashboard/teacher/assignments", label: t("nav.assignments"), icon: FileText, exact: false },
    { href: "/dashboard/teacher/gradebook", label: t("nav.gradebook"), icon: ClipboardList, exact: false },
    { href: "/dashboard/teacher/terms", label: t("nav.terms"), icon: CalendarRange, exact: false },
    { href: "/dashboard/teacher/attendance", label: t("nav.attendance"), icon: CalendarCheck, exact: false },
    { href: "/dashboard/teacher/resources", label: t("nav.resources"), icon: FolderOpen, exact: false },
    { href: "/resources", label: t("nav.schoolResources"), icon: FolderOpen, exact: false },
    { href: "/dashboard/teacher/analytics", label: t("nav.analytics"), icon: BarChart2, exact: false },
    { href: "/dashboard/teacher/at-risk", label: t("nav.atRisk"), shortLabel: t("nav.short.atRisk"), icon: AlertTriangle, exact: false },
    { href: "/dashboard/teacher/reminders", label: t("nav.reminders"), icon: AlarmClock, exact: false },
    { href: "/dashboard/teacher/question-banks", label: t("nav.questionBanks"), icon: Library, exact: false },
    { href: "/chat", label: t("nav.chat"), icon: MessageSquare, exact: false },
    { href: "/sops", label: t("nav.sops"), icon: BookOpenCheck, exact: false },
    { href: "/help-sessions", label: t("nav.helpSessions"), icon: Handshake, exact: false },
    { href: "/help", label: t("nav.helpCenter"), icon: HelpCircle, exact: false },
  ];
}
/** Teacher tab bar: Overview, Assignments, Gradebook, Attendance. */
export const TEACHER_TAB_HREFS = ["/dashboard/teacher", "/dashboard/teacher/assignments", "/dashboard/teacher/gradebook", "/dashboard/teacher/attendance"];

/** The student's own pages. Staff see them only when they study in the school too. */
const studyLinks = (): NavLink[] => [
  { href: "/dashboard/student/assignments", label: t("nav.assignments"), icon: FileText, exact: false },
  { href: "/dashboard/student/quizzes", label: t("nav.quizzes"), icon: ClipboardList, exact: false },
  { href: "/dashboard/student/transcript", label: t("nav.transcript"), shortLabel: t("nav.short.transcript"), icon: Scroll, exact: false },
  { href: "/dashboard/student/tuition", label: t("nav.tuition"), icon: Wallet, exact: false },
  { href: "/dashboard/student/certificates", label: t("nav.certificates"), icon: Award, exact: false },
];

/** Students and staff share the layout (and /dashboard/student), not the menu. */
export function getStudentLinks(role?: string | null, studies = true): NavLink[] {
  const overview = { href: "/dashboard/student", label: t("nav.overview"), icon: LayoutDashboard, exact: true };
  const calendar = { href: "/calendar", label: t("nav.calendar"), icon: CalendarDays, exact: false };
  const forum = { href: "/forum", label: t("nav.forum"), icon: MessageSquare, exact: false };
  const chat = { href: "/chat", label: t("nav.chat"), icon: MessageSquare, exact: false };
  const messages = { href: "/messages", label: t("nav.messages"), icon: Mail, exact: false };
  const resources = { href: "/resources", label: t("nav.schoolResources"), icon: FolderOpen, exact: false };
  const help = [
    { href: "/help-sessions", label: t("nav.helpSessions"), icon: Handshake, exact: false },
    { href: "/help", label: t("nav.helpCenter"), icon: HelpCircle, exact: false },
  ];
  if (role === "staff") {
    return [
      overview, calendar, chat, messages, forum, resources,
      { href: "/dashboard/admin/terms", label: t("nav.termsScheduling"), icon: CalendarRange, exact: false },
      { href: "/sops", label: t("nav.sops"), icon: BookOpenCheck, exact: false },
      ...(studies ? studyLinks() : []),
      ...help,
    ];
  }
  const [assignments, quizzes, transcript, tuition, certificates] = studyLinks();
  return [
    overview, calendar,
    { href: "/dashboard/student/terms", label: t("nav.terms"), icon: CalendarRange, exact: false },
    assignments, quizzes, resources, forum, transcript,
    { href: "/reports/students/me", label: t("nav.progressReport"), icon: FileBarChart, exact: false },
    chat, messages, tuition, certificates, ...help,
  ];
}
/** Staff tab bar: the first four of these that are switched on. */
export const STAFF_TAB_HREFS = ["/dashboard/student", "/calendar", "/chat", "/messages", "/sops", "/dashboard/admin/terms", "/forum"];
/** Student tab bar: Overview, Calendar, Assignments, Transcript. */
export const STUDENT_TAB_HREFS = ["/dashboard/student", "/calendar", "/dashboard/student/assignments", "/dashboard/student/transcript"];

export function getParentLinks(): NavLink[] {
  return [
    { href: "/dashboard/parent", label: t("nav.overview"), icon: LayoutDashboard, exact: true },
    { href: "/dashboard/parent/tuition", label: t("nav.tuition"), icon: Wallet },
    { href: "/calendar", label: t("nav.calendar"), icon: CalendarDays },
    { href: "/notifications", label: t("layout.notifications"), icon: Bell },
  ];
}
/** Parent "More" sheet links (plus Help and Sign out). */
export function getParentMoreLinks(): NavLink[] {
  return [
    { href: "/messages", label: t("nav.messages"), icon: Mail },
    { href: "/resources", label: t("nav.schoolResources"), icon: FolderOpen },
    { href: "/help-sessions", label: t("nav.helpSessions"), icon: Handshake },
    { href: "/profile", label: t("nav.profile"), icon: Users },
  ];
}

/** Admin tab bar: Overview, Users, Courses, Chat. */
export const ADMIN_TAB_HREFS = ["/dashboard/admin", "/dashboard/admin/users", "/dashboard/admin/courses", "/chat"];

export function pickTabs(links: NavLink[], hrefs: string[]): NavLink[] {
  return hrefs.map((h) => links.find((l) => l.href === h)).filter((l): l is NavLink => !!l);
}
