import { useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Briefcase, GraduationCap, Loader2, Presentation, ShieldCheck, Users, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { MoreSection } from "@/components/layout/MoreSheet";
import { switchActiveRole, useMyRoles, type SchoolRole } from "@/lib/memberships";
import { dashboardPathForRole, roleLabel } from "@/lib/roleHome";
import { t } from "@/i18n";

/**
 * Someone with several roles in one school (a student who helps as staff, a
 * teacher who studies) uses one at a time. What each one opens is decided by
 * the API from the role in use (api-server routes/member-roles.ts); these are
 * the ways to change it.
 */
export const ROLE_ICONS: Record<SchoolRole, LucideIcon> = { admin: ShieldCheck, teacher: Presentation, staff: Briefcase, student: GraduationCap, parent: Users };

export function useRoleSwitch() {
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  const { schoolId, using, roles } = useMyRoles();
  const [busy, setBusy] = useState<SchoolRole | null>(null);
  /** `path`: the page to open there, when it is one of that role's. */
  const switchTo = async (role: SchoolRole, path?: string) => {
    if (busy || !schoolId || role === using) return;
    setBusy(role);
    try {
      await switchActiveRole(schoolId, role, queryClient, setLocation, path);
      toast.success(t("roles.switch.switched", { role: roleLabel(role) }));
    } catch (e) {
      toast.error((e as Error).message || t("roles.switch.failed"));
    } finally {
      setBusy(null);
    }
  };
  return { roles, using, switchTo, busy };
}

/** "Your profiles" for the phone "More" sheet. Null for someone with one role. */
export function useRolesMoreSection(): MoreSection | null {
  const { roles, using, switchTo, busy } = useRoleSwitch();
  if (roles.length < 2) return null;
  return {
    label: t("roles.switch.title"),
    items: roles.map((r) => ({
      onSelect: () => void switchTo(r),
      label: roleLabel(r),
      hint: r === using ? t("schools.switcher.current") : undefined,
      icon: ROLE_ICONS[r],
      current: r === using,
      disabled: !!busy,
      keepOpen: r === using,
      testId: `more-switch-role-${r}`,
    })),
  };
}

/**
 * A page of another role of theirs (a link in a notification, a bookmark):
 * said, with the way there, rather than sent home without a word. Nothing of
 * the page is loaded: the role in use has no right to it.
 */
export function OtherRolePage({ role }: { role: SchoolRole }) {
  const { using, switchTo, busy } = useRoleSwitch();
  const [, setLocation] = useLocation();
  const Icon = ROLE_ICONS[role];
  const here = `${window.location.pathname}${window.location.search}`;
  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6" data-testid="other-role-page">
      <div className="max-w-md space-y-4 text-center">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10">
          <Icon className="h-7 w-7 text-primary" aria-hidden="true" />
        </span>
        <h1 className="text-xl font-semibold">{t("roles.other.title", { role: roleLabel(role) })}</h1>
        <p className="text-sm text-muted-foreground">{t("roles.other.body", { using: roleLabel(using), role: roleLabel(role) })}</p>
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
          <Button className="min-h-11" disabled={!!busy} onClick={() => void switchTo(role, here)} data-testid="other-role-switch">
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            {t("roles.other.switch", { role: roleLabel(role) })}
          </Button>
          <Button variant="outline" className="min-h-11" disabled={!!busy} onClick={() => setLocation(dashboardPathForRole(using))}>
            {t("roles.other.stay")}
          </Button>
        </div>
      </div>
    </main>
  );
}

export const STUDY_PAGES = /^(\/dashboard\/student\/(assignments|quizzes|quiz|transcript|tuition|certificates|courses)|\/reports\/students\/me)(\/|$)/;

/** Staff and students share their pages: a study page opened as staff shows nothing of the student's, and says why. */
export function StudiesInOtherProfile(): ReactNode {
  const { roles, using, switchTo, busy } = useRoleSwitch();
  const [location] = useLocation();
  if (using !== "staff" || !roles.includes("student") || !STUDY_PAGES.test(location)) return null;
  return (
    <div role="note" data-testid="studies-elsewhere" className="print:hidden mb-4 flex flex-col gap-3 rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
      <span>{t("roles.other.studies")}</span>
      <Button size="sm" className="min-h-10 shrink-0" disabled={!!busy} onClick={() => void switchTo("student", `${window.location.pathname}${window.location.search}`)}>
        {t("roles.other.switch", { role: roleLabel("student") })}
      </Button>
    </div>
  );
}
