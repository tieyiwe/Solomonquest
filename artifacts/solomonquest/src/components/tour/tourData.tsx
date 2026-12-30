import React from "react";
import { t } from "@/i18n";
import { formatDate, formatMoney } from "@/i18n/format";
import { tRich } from "@/components/common/RichText";
import { roleLabel } from "@/lib/roleHome";
import type { UserRole } from "./tourKey";
export type { UserRole } from "./tourKey";
export { getTourKey } from "./tourKey";
import {
  LayoutDashboard, Users, BookOpen, CheckSquare, Settings,
  GraduationCap, ClipboardList, FileText, FolderOpen, BarChart2,
  MessageSquare, Bell, Star, Sparkles, School, Receipt, CalendarCheck,
} from "lucide-react";

export interface TourStep {
  title: string;
  description: string;
  tip?: string;
  illustration: React.ReactNode;
}

// ─── Shared mini-UI building blocks ──────────────────────────────────────────

function MiniSidebar({ links, active }: { links: { icon: React.ElementType; label: string }[]; active: number }) {
  return (
    <div className="w-36 bg-sidebar rounded-l-lg h-full flex flex-col py-3 px-2 gap-1 shrink-0">
      {links.map((l, i) => {
        const Icon = l.icon;
        return (
          <div
            key={i}
            className={`flex items-center gap-2 px-2 py-1.5 rounded-md text-xs font-medium transition-colors ${
              i === active ? "bg-sidebar-accent text-sidebar-accent-foreground shadow-[inset_2px_0_0_hsl(var(--sidebar-primary))]" : "text-sidebar-foreground/70"
            }`}
          >
            <Icon className="h-3 w-3 shrink-0" />
            <span>{l.label}</span>
          </div>
        );
      })}
    </div>
  );
}

function MiniCard({ title, value, color }: { title: string; value: string; color: string }) {
  return (
    <div className="bg-card rounded-lg border border-border p-3 shadow-sm">
      <p className="text-[10px] text-muted-foreground mb-0.5">{title}</p>
      <p className={`text-lg font-bold ${color}`}>{value}</p>
    </div>
  );
}

function MiniTable({ rows }: { rows: string[][] }) {
  return (
    <div className="bg-card rounded-lg border border-border overflow-hidden shadow-sm">
      {rows.map((row, i) => (
        <div key={i} className={`flex items-center gap-3 px-3 py-2 text-[10px] ${i === 0 ? "bg-muted/50 font-semibold text-muted-foreground" : "text-foreground/80 border-t border-border/60"}`}>
          {row.map((cell, j) => (
            <span key={j} className={j === 0 ? "flex-1" : "w-16 text-right"}>{cell}</span>
          ))}
        </div>
      ))}
    </div>
  );
}

function MiniUser({ name, role, avatar }: { name: string; role: string; avatar: string }) {
  return (
    <div className="flex items-center gap-2 bg-card border border-border rounded-lg p-2 shadow-sm">
      <div className="h-7 w-7 rounded-full bg-primary/20 flex items-center justify-center text-primary font-bold text-[10px] shrink-0">
        {avatar}
      </div>
      <div>
        <p className="text-[10px] font-semibold text-foreground">{name}</p>
        <p className="text-[9px] text-muted-foreground">{roleLabel(role)}</p>
      </div>
      <div className={`ml-auto h-1.5 w-1.5 rounded-full ${role === "student" ? "bg-success" : role === "teacher" ? "bg-primary" : "bg-warning"}`} />
    </div>
  );
}

// ─── ADMIN TOUR ───────────────────────────────────────────────────────────────

function adminLinks() {
  return [
  { icon: LayoutDashboard, label: t("nav.overview") },
  { icon: Users, label: t("nav.users") },
  { icon: BookOpen, label: t("nav.courses") },
  { icon: CheckSquare, label: t("nav.admissions") },
  { icon: FolderOpen, label: t("nav.resources") },
  { icon: Settings, label: t("nav.settings") },
  ];
}

export function adminTourSteps(): TourStep[] {
  return [
  {
    title: t("tour.admin.s1.title"),
    description: t("tour.admin.s1.description"),
    illustration: (
      <div className="flex items-center justify-center h-full">
        <div className="relative">
          <div className="h-20 w-20 rounded-2xl bg-primary/10 flex items-center justify-center">
            <School className="h-10 w-10 text-primary" />
          </div>
          <div className="absolute -top-2 -right-2 h-8 w-8 bg-gold text-gold-foreground shadow-sm rounded-full flex items-center justify-center">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.admin.s2.title"),
    description: t("tour.admin.s2.description"),
    tip: t("tour.admin.s2.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={adminLinks()} active={0} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.overview")}</p>
          <div className="grid grid-cols-2 gap-1.5">
            <MiniCard title={t("tour.demo.students")} value="128" color="text-primary" />
            <MiniCard title={t("nav.courses")} value="12" color="text-primary" />
            <MiniCard title={t("tour.demo.pending")} value="5" color="text-warning" />
            <MiniCard title={t("tour.demo.teachers")} value="8" color="text-success" />
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.admin.s3.title"),
    description: t("tour.admin.s3.description"),
    tip: t("tour.admin.s3.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={adminLinks()} active={1} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.users")}</p>
          <div className="flex flex-col gap-1.5">
            <MiniUser name="Alice Johnson" role="student" avatar="AJ" />
            <MiniUser name="Mr. Roberts" role="teacher" avatar="MR" />
            <MiniUser name="Sam Okafor" role="staff" avatar="SO" />
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.admin.s4.title"),
    description: t("tour.admin.s4.description"),
    tip: t("tour.admin.s4.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={adminLinks()} active={2} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.courses")}</p>
          <MiniTable rows={[
            [t("tour.demo.courseName"), t("tour.demo.students"), t("tour.demo.status")],
            [t("tour.demo.mathematics101"), "32", t("tour.demo.active")],
            [t("tour.demo.englishLit"), "28", t("tour.demo.active")],
            [t("tour.demo.physicsA"), "19", t("tour.demo.draft")],
          ]} />
        </div>
      </div>
    ),
  },
  {
    title: t("tour.admin.s5.title"),
    description: t("tour.admin.s5.description"),
    tip: t("tour.admin.s5.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={adminLinks()} active={3} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.admissions")}</p>
          <MiniTable rows={[
            [t("tour.demo.applicant"), t("tour.demo.status")],
            ["Jane Doe", t("tour.demo.pending")],
            ["Tom Brown", t("tour.demo.approved")],
            ["Kim Lee", t("tour.demo.rejected")],
          ]} />
        </div>
      </div>
    ),
  },
  {
    title: t("tour.admin.s6.title"),
    description: t("tour.admin.s6.description"),
    tip: t("tour.admin.s6.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={adminLinks()} active={5} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("tour.demo.settingsBranding")}</p>
          <div className="bg-card rounded-lg border border-border overflow-hidden shadow-sm">
            <div className="h-10 bg-brand" />
            <div className="p-2 flex items-center gap-2">
              <div className="h-7 w-7 rounded-full border-2 border-white bg-primary flex items-center justify-center text-primary-foreground font-bold text-[9px] -mt-4 shadow-sm">S</div>
              <div>
                <p className="text-[9px] font-semibold">{t("tour.demo.mySchool")}</p>
                <p className="text-[8px] text-muted-foreground">{t("tour.demo.setYourBranding")}</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.admin.s7.title"),
    description: t("tour.admin.s7.description"),
    tip: t("tour.admin.s7.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={adminLinks()} active={0} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.analytics")}</p>
          <div className="bg-card rounded-lg border border-border p-2 shadow-sm">
            <div className="flex items-end gap-1 h-12 mt-1">
              {[40, 65, 50, 80, 70, 90, 75].map((h, i) => (
                <div key={i} className="flex-1 rounded-sm bg-primary/20 relative" style={{ height: `${h}%` }}>
                  <div className="absolute bottom-0 left-0 right-0 bg-primary rounded-sm" style={{ height: `${h * 0.6}%` }} />
                </div>
              ))}
            </div>
            <p className="text-[8px] text-muted-foreground text-center mt-1">{t("tour.demo.weeklyEngagement")}</p>
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.admin.s8.title"),
    description: t("tour.admin.s8.description"),
    illustration: (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <div className="h-16 w-16 rounded-full bg-success/10 flex items-center justify-center mx-auto mb-3">
            <Star className="h-8 w-8 text-success fill-success" />
          </div>
          <p className="text-sm font-semibold text-foreground/80">{t("tour.demo.readyToManageYourSchool")}</p>
          <p className="text-[10px] text-muted-foreground mt-1">{tRich("tour.demo.clickHelp", { q: <strong>?</strong> })}</p>
        </div>
      </div>
    ),
  },
  ];
}

// ─── TEACHER TOUR ─────────────────────────────────────────────────────────────

function teacherLinks() {
  return [
  { icon: LayoutDashboard, label: t("nav.overview") },
  { icon: BookOpen, label: t("nav.myCourses") },
  { icon: FileText, label: t("nav.assignments") },
  { icon: ClipboardList, label: t("nav.gradebook") },
  { icon: FolderOpen, label: t("nav.resources") },
  ];
}

/**
 * `courses`: the classes they have already. A teacher is often invited with
 * their classes chosen (components/admin/InviteCourses.tsx), so the first thing
 * they see is those; one without any learns that nothing is wrong.
 */
export function teacherTourSteps(courses?: string[]): TourStep[] {
  const named = (courses ?? []).slice(0, 3);
  const mine = !courses ? "s3" : courses.length ? "classes" : "noClasses";
  return [
  {
    title: t("tour.teacher.s1.title"),
    description: t("tour.teacher.s1.description"),
    illustration: (
      <div className="flex items-center justify-center h-full">
        <div className="relative">
          <div className="h-20 w-20 rounded-2xl bg-primary/10 flex items-center justify-center">
            <GraduationCap className="h-10 w-10 text-primary" />
          </div>
          <div className="absolute -top-2 -right-2 h-8 w-8 bg-gold text-gold-foreground shadow-sm rounded-full flex items-center justify-center">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t(`tour.teacher.${mine}.title`),
    description: mine === "classes" ? t("tour.teacher.classes.description", { count: courses!.length }) : t(`tour.teacher.${mine}.description`),
    tip: t(`tour.teacher.${mine}.tip`),
    illustration: (
      <div className="flex h-full gap-2">
        {/* A phone has no room for both, and no sidebar either: the classes are what matters. */}
        <div className="hidden sm:block"><MiniSidebar links={teacherLinks()} active={1} /></div>
        <div className="min-w-0 flex-1 bg-muted/50 rounded-lg sm:rounded-l-none p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.myCourses")}</p>
          {mine === "noClasses" ? (
            <p className="rounded-lg border border-dashed border-border bg-card p-3 text-center text-[10px] text-muted-foreground">{t("teacher.overview.noCourses")}</p>
          ) : named.length ? (
            <div className="flex flex-col gap-1.5" data-testid="tour-classes">
              {named.map((name, i) => (
                <div key={i} className="flex items-center gap-2 rounded-lg border border-border bg-card p-2 shadow-sm">
                  <BookOpen className="h-3 w-3 shrink-0 text-primary" />
                  <span className="truncate text-[10px] text-foreground/80">{name}</span>
                </div>
              ))}
            </div>
          ) : (
          <MiniTable rows={[
            [t("tour.demo.course"), t("tour.demo.students")],
            [t("tour.demo.maths101"), t("tour.demo.enrolled", { count: 32 })],
            [t("tour.demo.englishLit"), t("tour.demo.enrolled", { count: 28 })],
            [t("tour.demo.physicsA"), t("tour.demo.enrolled", { count: 19 })],
          ]} />
          )}
        </div>
      </div>
    ),
  },
  {
    title: t("tour.teacher.s2.title"),
    description: t("tour.teacher.s2.description"),
    tip: t("tour.teacher.s2.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={teacherLinks()} active={0} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.overview")}</p>
          <div className="grid grid-cols-2 gap-1.5">
            <MiniCard title={t("nav.myCourses")} value="4" color="text-primary" />
            <MiniCard title={t("tour.demo.ungraded")} value="7" color="text-warning" />
            <MiniCard title={t("tour.demo.students")} value="94" color="text-primary" />
            <MiniCard title={t("tour.demo.thisWeek")} value="3 ✓" color="text-success" />
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.teacher.s4.title"),
    description: t("tour.teacher.s4.description"),
    tip: t("tour.teacher.s4.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={teacherLinks()} active={2} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.assignments")}</p>
          <MiniTable rows={[
            [t("tour.demo.assignment"), t("tour.demo.due"), t("tour.demo.grade")],
            [t("tour.demo.essay1"), formatDate(new Date(2026, 0, 20), { month: "short", day: "numeric" }), "✓"],
            [t("tour.demo.quiz3"), formatDate(new Date(2026, 0, 22), { month: "short", day: "numeric" }), "—"],
            [t("tour.demo.project"), formatDate(new Date(2026, 0, 30), { month: "short", day: "numeric" }), "—"],
          ]} />
        </div>
      </div>
    ),
  },
  {
    title: t("tour.teacher.s5.title"),
    description: t("tour.teacher.s5.description"),
    tip: t("tour.teacher.s5.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={teacherLinks()} active={3} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.gradebook")}</p>
          <MiniTable rows={[
            [t("tour.demo.student"), t("tour.demo.essay"), t("tour.demo.quiz"), t("tour.demo.avg")],
            ["A. Brown", "88", "92", "90"],
            ["B. Kim", "74", "80", "77"],
            ["C. Cruz", "95", "91", "93"],
          ]} />
        </div>
      </div>
    ),
  },
  {
    title: t("tour.teacher.s6.title"),
    description: t("tour.teacher.s6.description"),
    tip: t("tour.teacher.s6.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={teacherLinks()} active={4} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.resources")}</p>
          <div className="flex flex-col gap-1.5">
            {[t("tour.demo.lectureSlidespdf"), t("tour.demo.readingListdocx"), t("tour.demo.labGuidepdf")].map((name, i) => (
              <div key={i} className="flex items-center gap-2 bg-card border border-border rounded-lg p-2 shadow-sm">
                <FolderOpen className="h-3 w-3 text-primary shrink-0" />
                <span className="text-[10px] text-foreground/80 truncate">{name}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.teacher.s7.title"),
    description: t("tour.teacher.s7.description"),
    illustration: (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <div className="h-16 w-16 rounded-full bg-primary/10 flex items-center justify-center mx-auto mb-3">
            <Star className="h-8 w-8 text-primary fill-primary" />
          </div>
          <p className="text-sm font-semibold text-foreground/80">{t("tour.demo.happyTeaching")}</p>
          <p className="text-[10px] text-muted-foreground mt-1">{tRich("tour.demo.clickHelp", { q: <strong>?</strong> })}</p>
        </div>
      </div>
    ),
  },
  ];
}

// ─── STUDENT TOUR ─────────────────────────────────────────────────────────────

function studentLinks() {
  return [
  { icon: LayoutDashboard, label: t("nav.overview") },
  { icon: BookOpen, label: t("nav.myCourses") },
  { icon: CheckSquare, label: t("nav.assignments") },
  { icon: ClipboardList, label: t("nav.transcript") },
  { icon: MessageSquare, label: t("nav.forum") },
  ];
}

function staffLinks() {
  return [
    { icon: LayoutDashboard, label: t("nav.overview") },
    { icon: CheckSquare, label: t("nav.calendar") },
    { icon: MessageSquare, label: t("nav.chat") },
    { icon: ClipboardList, label: t("nav.sops") },
    { icon: MessageSquare, label: t("nav.forum") },
  ];
}

export function studentTourSteps(): TourStep[] {
  return [
  {
    title: t("tour.student.s1.title"),
    description: t("tour.student.s1.description"),
    illustration: (
      <div className="flex items-center justify-center h-full">
        <div className="relative">
          <div className="h-20 w-20 rounded-2xl bg-success/10 flex items-center justify-center">
            <GraduationCap className="h-10 w-10 text-success" />
          </div>
          <div className="absolute -top-2 -right-2 h-8 w-8 bg-gold text-gold-foreground shadow-sm rounded-full flex items-center justify-center">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.student.s2.title"),
    description: t("tour.student.s2.description"),
    tip: t("tour.student.s2.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={studentLinks()} active={0} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.overview")}</p>
          <div className="grid grid-cols-2 gap-1.5">
            <MiniCard title={t("nav.courses")} value="4" color="text-primary" />
            <MiniCard title={t("tour.demo.dueSoon")} value="2" color="text-warning" />
            <MiniCard title={t("tour.demo.avgGrade")} value="84%" color="text-success" />
            <MiniCard title={t("tour.demo.messages")} value="3" color="text-primary" />
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.student.s3.title"),
    description: t("tour.student.s3.description"),
    tip: t("tour.student.s3.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={studentLinks()} active={1} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.myCourses")}</p>
          <MiniTable rows={[
            [t("tour.demo.course"), t("tour.demo.progress")],
            [t("tour.demo.mathematics101"), "68%"],
            [t("tour.demo.englishLit"), "82%"],
            [t("tour.demo.physicsA"), "45%"],
          ]} />
        </div>
      </div>
    ),
  },
  {
    title: t("tour.student.s4.title"),
    description: t("tour.student.s4.description"),
    tip: t("tour.student.s4.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={studentLinks()} active={2} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.assignments")}</p>
          <MiniTable rows={[
            [t("tour.demo.task"), t("tour.demo.due"), t("tour.demo.status")],
            [t("tour.demo.essay1"), formatDate(new Date(2026, 0, 20), { month: "short", day: "numeric" }), t("tour.demo.submitted")],
            [t("tour.demo.quiz3"), formatDate(new Date(2026, 0, 22), { month: "short", day: "numeric" }), t("tour.demo.pending")],
            [t("tour.demo.project"), formatDate(new Date(2026, 0, 30), { month: "short", day: "numeric" }), "—"],
          ]} />
        </div>
      </div>
    ),
  },
  {
    title: t("tour.student.s5.title"),
    description: t("tour.student.s5.description"),
    tip: t("tour.student.s5.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={studentLinks()} active={3} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.transcript")}</p>
          <MiniTable rows={[
            [t("tour.demo.course"), t("tour.demo.grade")],
            [t("tour.demo.mathematics101"), "A (92)"],
            [t("tour.demo.englishLit"), "B+ (87)"],
            [t("tour.demo.physicsA"), "A- (90)"],
          ]} />
        </div>
      </div>
    ),
  },
  {
    title: t("tour.student.s6.title"),
    description: t("tour.student.s6.description"),
    tip: t("tour.student.s6.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={studentLinks()} active={4} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.forum")}</p>
          <div className="flex flex-col gap-1.5">
            {[t("tour.demo.welcomeToTheClass"), t("tour.demo.week3ReadingGuide"), t("tour.demo.assignment2Tips")].map((topic, i) => (
              <div key={i} className="bg-card border border-border rounded-lg p-2 shadow-sm">
                <p className="text-[10px] font-medium text-foreground">{topic}</p>
                <p className="text-[8px] text-muted-foreground mt-0.5">{t("tour.demo.repliesReactions")}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.student.s7.title"),
    description: t("tour.student.s7.description"),
    illustration: (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <div className="h-16 w-16 rounded-full bg-success/10 flex items-center justify-center mx-auto mb-3">
            <Star className="h-8 w-8 text-success fill-success" />
          </div>
          <p className="text-sm font-semibold text-foreground/80">{t("tour.demo.goodLuckWithYourStudies")}</p>
          <p className="text-[10px] text-muted-foreground mt-1">{tRich("tour.demo.clickHelp", { q: <strong>?</strong> })}</p>
        </div>
      </div>
    ),
  },
  ];
}

// ─── STAFF TOUR ───────────────────────────────────────────────────────────────

// ─── PARENT TOUR ──────────────────────────────────────────────────────────────

export function parentTourSteps(): TourStep[] {
  return [
  {
    title: t("tour.parent.s1.title"),
    description: t("tour.parent.s1.description"),
    illustration: (
      <div className="flex items-center justify-center h-full">
        <div className="relative">
          <div className="h-20 w-20 rounded-2xl bg-chart-5/10 flex items-center justify-center">
            <Users className="h-10 w-10 text-chart-5" />
          </div>
          <div className="absolute -top-2 -right-2 h-8 w-8 bg-gold text-gold-foreground shadow-sm rounded-full flex items-center justify-center">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.parent.s2.title"),
    description: t("tour.parent.s2.description"),
    tip: t("tour.parent.s2.tip"),
    illustration: (
      <div className="flex flex-col gap-2 h-full justify-center">
        <MiniUser name="Jordan M." role="student" avatar="JM" />
        <MiniUser name="Casey M." role="student" avatar="CM" />
      </div>
    ),
  },
  {
    title: t("tour.parent.s3.title"),
    description: t("tour.parent.s3.description"),
    illustration: (
      <div className="flex h-full gap-2">
        <div className="flex-1 bg-muted/50 rounded-lg p-3 flex flex-col gap-2">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold text-foreground/80">
            <GraduationCap className="h-3 w-3" /> {t("tour.demo.recentGrades")}
          </div>
          <MiniTable rows={[[t("tour.demo.assignment"), t("tour.demo.grade")], [t("tour.demo.algebraQuiz"), "92"], [t("tour.demo.essayDraft"), "88"]]} />
        </div>
        <div className="flex-1 bg-muted/50 rounded-lg p-3 flex flex-col gap-2">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold text-foreground/80">
            <CalendarCheck className="h-3 w-3" /> {t("tour.demo.attendance")}
          </div>
          <MiniCard title={t("tour.demo.present")} value="18" color="text-success" />
        </div>
      </div>
    ),
  },
  {
    title: t("tour.parent.s4.title"),
    description: t("tour.parent.s4.description"),
    illustration: (
      <div className="flex items-center h-full gap-3">
        <div className="h-14 w-14 rounded-xl bg-chart-5/10 flex items-center justify-center shrink-0">
          <Receipt className="h-7 w-7 text-chart-5" />
        </div>
        <MiniTable rows={[[t("tour.demo.tuition"), t("tour.demo.status")], [formatMoney(450), t("tour.demo.paid")], [formatMoney(450), t("tour.demo.pending")]]} />
      </div>
    ),
  },
  {
    title: t("tour.parent.s5.title"),
    description: t("tour.parent.s5.description"),
    illustration: (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <div className="h-16 w-16 rounded-full bg-chart-5/10 flex items-center justify-center mx-auto mb-3">
            <Star className="h-8 w-8 text-chart-5 fill-chart-5" />
          </div>
          <p className="text-sm font-semibold text-foreground/80">{t("tour.demo.welcomeToSolomonquest")}</p>
          <p className="text-[10px] text-muted-foreground mt-1">{tRich("tour.demo.clickHelp", { q: <strong>?</strong> })}</p>
        </div>
      </div>
    ),
  },
  ];
}

export function staffTourSteps(): TourStep[] {
  return [
  {
    title: t("tour.staff.s1.title"),
    description: t("tour.staff.s1.description"),
    illustration: (
      <div className="flex items-center justify-center h-full">
        <div className="relative">
          <div className="h-20 w-20 rounded-2xl bg-warning/10 flex items-center justify-center">
            <Users className="h-10 w-10 text-warning" />
          </div>
          <div className="absolute -top-2 -right-2 h-8 w-8 bg-gold text-gold-foreground shadow-sm rounded-full flex items-center justify-center">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.staff.s2.title"),
    description: t("tour.staff.s2.description"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={staffLinks()} active={0} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("tour.demo.staffOverview")}</p>
          <div className="grid grid-cols-2 gap-1.5">
            <MiniCard title={t("nav.messages")} value="3" color="text-warning" />
            <MiniCard title={t("nav.chat")} value="2" color="text-primary" />
            <MiniCard title={t("nav.calendar")} value="5" color="text-success" />
            <MiniCard title={t("nav.sops")} value="7" color="text-primary" />
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.staff.s3.title"),
    description: t("tour.staff.s3.description"),
    tip: t("tour.staff.s3.tip"),
    illustration: (
      <div className="flex h-full gap-2">
        <MiniSidebar links={staffLinks()} active={4} />
        <div className="flex-1 bg-muted/50 rounded-r-lg p-3 flex flex-col gap-2">
          <p className="text-[10px] font-semibold text-foreground/80">{t("nav.forum")}</p>
          <div className="flex flex-col gap-1.5">
            {[t("tour.demo.staffAnnouncements"), t("tour.demo.qaEnrollmentHelp"), t("tour.demo.timetableUpdate")].map((topic, i) => (
              <div key={i} className="bg-card border border-border rounded-lg p-2 shadow-sm">
                <p className="text-[10px] font-medium text-foreground">{topic}</p>
                <p className="text-[8px] text-muted-foreground mt-0.5">{t("tour.demo.clickToReadReply")}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    ),
  },
  {
    title: t("tour.staff.s4.title"),
    description: t("tour.staff.s4.description"),
    illustration: (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <div className="h-16 w-16 rounded-full bg-warning/10 flex items-center justify-center mx-auto mb-3">
            <Star className="h-8 w-8 text-warning fill-warning" />
          </div>
          <p className="text-sm font-semibold text-foreground/80">{t("tour.demo.welcomeToTheTeam")}</p>
          <p className="text-[10px] text-muted-foreground mt-1">{tRich("tour.demo.clickHelp", { q: <strong>?</strong> })}</p>
        </div>
      </div>
    ),
  },
  ];
}


export function getTourSteps(role?: UserRole | null, courses?: string[]): TourStep[] {
  if (role === "admin" || role === "super_admin") return adminTourSteps();
  if (role === "teacher") return teacherTourSteps(courses);
  if (role === "staff") return staffTourSteps();
  if (role === "parent") return parentTourSteps();
  return studentTourSteps();
}

