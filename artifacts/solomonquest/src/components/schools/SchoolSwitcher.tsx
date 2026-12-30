import { useState } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Building2, Check, ChevronsUpDown, LayoutGrid, Loader2, Plus } from "lucide-react";
import { getGetMySchoolQueryKey, useGetMySchool } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import type { MoreSection } from "@/components/layout/MoreSheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SafeImage } from "@/components/common/SafeImage";
import { switchActiveSchool, useMySchools, type MySchool } from "@/lib/memberships";
import { ROLE_ICONS, useRoleSwitch } from "@/components/roles/RoleSwitch";
import { roleLabel } from "@/lib/roleHome";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

const HEX = /^#[0-9a-fA-F]{6}$/;

/** A school's mark: its logo on a light tile, else its initial on its own colour. */
export function SchoolMark({
  school,
  className = "h-9 w-9",
}: {
  school: Pick<MySchool, "name" | "logoUrl" | "primaryColor">;
  className?: string;
}) {
  const initial = (
    <span
      aria-hidden="true"
      className={cn(className, "flex shrink-0 items-center justify-center rounded-lg font-serif text-[1.05rem] font-semibold text-white shadow-sm ring-1 ring-black/5")}
      style={{ backgroundColor: school.primaryColor && HEX.test(school.primaryColor) ? school.primaryColor : "#141d33" }}
    >
      {(school.name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
  if (!school.logoUrl || !/^https?:\/\//i.test(school.logoUrl)) return initial;
  return (
    <SafeImage
      src={school.logoUrl}
      alt=""
      aria-hidden="true"
      className={cn(className, "shrink-0 rounded-lg bg-white object-contain p-0.5 shadow-sm ring-1 ring-black/5")}
      fallback={initial}
    />
  );
}

/** Shared by the top-bar menu, the phone "More" sheet and the account-menu dialog. */
export function useSchoolSwitch() {
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const switchTo = async (school: MySchool, path?: string) => {
    if (switchingId) return;
    if (school.active && !path) return;
    setSwitchingId(school.schoolId);
    try {
      if (school.active && path) {
        setLocation(path);
      } else {
        await switchActiveSchool(school.schoolId, queryClient, setLocation, path, school.name);
        toast.success(t("schools.switcher.switched", { school: school.name }));
      }
    } catch (e) {
      toast.error((e as Error).message || t("schools.switcher.failed"));
    } finally {
      setSwitchingId(null);
    }
  };
  return { switchTo, switchingId };
}

/**
 * The school the signed-in person is working in: { name, logoUrl,
 * primaryColor } for the header. From the school itself (keyed by the active
 * school, so a switch never shows the previous one), else from the person's
 * school list while that loads. Null for platform staff and the school-less.
 */
export function useCurrentSchool(): { id: string; name: string; logoUrl: string | null; primaryColor: string | null } | null {
  const { user } = useAuth();
  const schoolId = user?.schoolId ?? null;
  const isSchoolUser = !!schoolId && user?.role !== "super_admin" && user?.role !== "platform_supervisor";
  // Same cache entry as the layouts and the theme; a switch clears it, and an
  // entry for another school is never trusted (the list answers meanwhile).
  const { data: school } = useGetMySchool({ query: { queryKey: getGetMySchoolQueryKey(), enabled: isSchoolUser } as never });
  const { data: mine } = useMySchools();
  if (!isSchoolUser) return null;
  const s = school as { id?: string; name?: string | null; logoUrl?: string | null; logo_url?: string | null; primaryColor?: string | null; primary_color?: string | null } | undefined;
  if (s && s.id === schoolId && s.name) {
    return { id: schoolId, name: s.name, logoUrl: s.logoUrl ?? s.logo_url ?? null, primaryColor: s.primaryColor ?? s.primary_color ?? null };
  }
  const listed = mine?.schools.find((x) => x.schoolId === schoolId);
  return listed ? { id: schoolId, name: listed.name, logoUrl: listed.logoUrl, primaryColor: listed.primaryColor } : null;
}

/** One school in a list: mark, name, role (+ owner), current/suspended state. */
export function SchoolRow({ school, busy }: { school: MySchool; busy?: boolean }) {
  return (
    <span className="flex w-full min-w-0 items-center gap-3">
      <SchoolMark school={school} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">{school.name}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {[(school.roles?.length ?? 0) > 1 ? school.roles!.map(roleLabel).join(", ") : roleLabel(school.role), school.isOwner ? t("schools.switcher.owner") : null, school.suspended ? t("schools.switcher.suspended") : null]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
      {busy ? (
        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
      ) : school.active ? (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gold text-gold-foreground" aria-label={t("schools.switcher.current")}>
          <Check className="h-3 w-3" aria-hidden="true" />
        </span>
      ) : null}
    </span>
  );
}

/**
 * The school the person is working in, always at the top of every page of
 * every school role (desktop top bar and phone app bar): its mark and name
 * (and, on desktop, the person's role there). For someone in 2+ schools it is
 * also the switcher: one tap opens the list of their schools (role, current
 * one checked), "All my schools" for admins of 2+ schools, and "Add another
 * school" for admins. Someone who is several things in the school (teacher
 * and student, say) changes profile here too, whatever the number of schools.
 *
 *   variant "bar"    desktop top bar: name + role
 *   variant "phone"  phone app bar: `title` (the page) above the school, or
 *                    the school alone on the role's home
 */
export function SchoolSwitcher({ variant = "bar", title, className }: { variant?: "bar" | "phone"; title?: string | null; className?: string }) {
  const { user } = useAuth();
  const { data } = useMySchools();
  const [, setLocation] = useLocation();
  const { switchTo, switchingId } = useSchoolSwitch();
  const current = useCurrentSchool();
  const { roles, using, switchTo: changeRole, busy: roleBusy } = useRoleSwitch();
  if (!current) return null;
  const schools = data?.schools ?? [];
  const manySchools = schools.length >= 2;
  const several = manySchools || roles.length > 1;
  const role = roleLabel(schools.find((s) => s.active)?.role ?? user?.role);
  const mark = { name: current.name, logoUrl: current.logoUrl, primaryColor: current.primaryColor };

  const body =
    variant === "phone" ? (
      <>
        <SchoolMark school={mark} className="h-7 w-7" />
        <span className="min-w-0 flex-1 text-left">
          {title && roles.length > 1 ? (
            <>
              <span className="block truncate text-[16px] font-semibold leading-tight text-foreground" data-testid="app-bar-page">{title}</span>
              <span className="block truncate text-[12px] font-medium leading-tight text-muted-foreground">
                <span data-testid="current-role">{role}</span> · <span data-testid="current-school-name">{current.name}</span>
              </span>
            </>
          ) : title ? (
            <>
              <span className="block truncate text-[16px] font-semibold leading-tight text-foreground" data-testid="app-bar-page">{title}</span>
              <span className="block truncate text-[12px] font-medium leading-tight text-muted-foreground" data-testid="current-school-name">{current.name}</span>
            </>
          ) : (
            <>
              <span className="block truncate text-[17px] font-semibold leading-tight text-foreground" data-testid="current-school-name">{current.name}</span>
              <span className="block truncate text-[11px] font-medium uppercase tracking-[0.12em] leading-tight text-muted-foreground">{role}</span>
            </>
          )}
        </span>
        {several && <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
      </>
    ) : (
      <>
        <SchoolMark school={mark} className="h-8 w-8" />
        <span className="min-w-0">
          <span className="block max-w-[15rem] truncate font-serif text-[1.08rem] font-semibold leading-tight text-foreground" data-testid="current-school-name">{current.name}</span>
          <span className="block truncate text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{role}</span>
        </span>
        {several && <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" aria-hidden="true" />}
      </>
    );

  const shape =
    variant === "phone"
      ? "flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-xl py-1 pr-1 text-left focus-visible:ring-inset"
      : "flex min-w-0 items-center gap-2.5 rounded-full border border-border/80 bg-card/80 py-1 pl-1 pr-3 text-left shadow-[0_1px_0_rgba(0,0,0,0.02)]";

  if (!several) {
    return (
      <div className={cn(shape, className)} data-testid="current-school" aria-label={t("schools.switcher.workingIn", { school: current.name })}>
        {body}
      </div>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid="school-switcher"
        aria-label={roles.length > 1 ? t(manySchools ? "roles.switch.openBoth" : "roles.switch.open", { role, school: current.name }) : t("schools.switcher.open", { school: current.name })}
        className={cn(shape, "group outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring", variant === "bar" && "hover:border-foreground/20", className)}
      >
        <span className="contents" data-testid="current-school">{body}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={8} collisionPadding={12} className="w-[min(21rem,calc(100vw-2rem))] rounded-2xl p-1.5 shadow-xl" data-testid="school-switcher-menu">
        {roles.length > 1 && (
          <>
            <DropdownMenuLabel className="flex items-center gap-2 px-2.5 pb-1.5 pt-2">
              <span aria-hidden="true" className="h-px w-5 bg-gold" />
              <span className="sq-label text-muted-foreground">{t("roles.switch.title")}</span>
            </DropdownMenuLabel>
            {roles.map((r) => {
              const Icon = ROLE_ICONS[r];
              return (
                <DropdownMenuItem
                  key={r}
                  disabled={!!roleBusy || !!switchingId}
                  onSelect={(e) => {
                    if (r === using) return;
                    e.preventDefault();
                    void changeRole(r);
                  }}
                  data-testid={`switch-role-${r}`}
                  aria-current={r === using ? "true" : undefined}
                  className={cn("cursor-pointer gap-3 rounded-xl px-2.5 py-2", r === using && "bg-muted/60")}
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/40">
                    <Icon className="h-4 w-4 text-foreground/80" aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1 text-sm font-medium text-foreground">{roleLabel(r)}</span>
                  {roleBusy === r ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
                  ) : r === using ? (
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gold text-gold-foreground" aria-label={t("schools.switcher.current")}>
                      <Check className="h-3 w-3" aria-hidden="true" />
                    </span>
                  ) : null}
                </DropdownMenuItem>
              );
            })}
            {(manySchools || data?.canViewOverview || user?.role === "admin") && <DropdownMenuSeparator className="my-1.5" />}
          </>
        )}
        {manySchools && <DropdownMenuLabel className="flex items-center gap-2 px-2.5 pb-1.5 pt-2">
          <span aria-hidden="true" className="h-px w-5 bg-gold" />
          <span className="sq-label text-muted-foreground">{t("schools.switcher.yourSchools")}</span>
        </DropdownMenuLabel>}
        {manySchools && <div className="max-h-[min(22rem,60vh)] overflow-y-auto">
          {schools.map((s) => (
            <DropdownMenuItem
              key={s.schoolId}
              disabled={(s.suspended && !s.active) || !!switchingId}
              onSelect={(e) => {
                if (s.active) return;
                e.preventDefault();
                void switchTo(s);
              }}
              data-testid={`switch-school-${s.slug ?? s.schoolId}`}
              aria-current={s.active ? "true" : undefined}
              className={cn("cursor-pointer rounded-xl px-2.5 py-2", s.active && "bg-muted/60")}
            >
              <SchoolRow school={s} busy={switchingId === s.schoolId} />
            </DropdownMenuItem>
          ))}
        </div>}
        {manySchools && (data?.canViewOverview || user?.role === "admin") && <DropdownMenuSeparator className="my-1.5" />}
        {data?.canViewOverview && (
          <DropdownMenuItem className="cursor-pointer gap-3 rounded-xl px-2.5 py-2" onSelect={() => setLocation("/dashboard/admin/schools")} data-testid="all-my-schools">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/40">
              <LayoutGrid className="h-4 w-4 text-foreground/80" aria-hidden="true" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium text-foreground">{t("schools.overview.title")}</span>
              <span className="block truncate text-xs text-muted-foreground">{t("schools.switcher.overviewHint", { count: data.adminSchoolCount })}</span>
            </span>
          </DropdownMenuItem>
        )}
        {user?.role === "admin" && (
          <DropdownMenuItem className="cursor-pointer gap-3 rounded-xl px-2.5 py-2" onSelect={() => setLocation("/onboarding/setup?new=1")}>
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-dashed border-border">
              <Plus className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            </span>
            <span className="text-sm text-foreground/90">{t("schools.switcher.addSchool")}</span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * "Your schools" for the phone "More" sheet: one row per school (two taps
 * from anywhere: More, then the school). Null for someone in one school.
 */
export function useSchoolsMoreSection(): MoreSection | null {
  const { data } = useMySchools();
  const { switchTo, switchingId } = useSchoolSwitch();
  const schools = data?.schools ?? [];
  if (schools.length < 2) return null;
  return {
    label: t("schools.switcher.yourSchools"),
    items: schools.map((s) => ({
      onSelect: () => void switchTo(s),
      label: s.name,
      hint: [roleLabel(s.role), s.active ? t("schools.switcher.current") : null, s.suspended ? t("schools.switcher.suspended") : null].filter(Boolean).join(" · "),
      icon: Building2,
      leading: <SchoolMark school={s} className="h-8 w-8" />,
      current: s.active,
      disabled: (s.suspended && !s.active) || !!switchingId,
      keepOpen: s.active,
      testId: `more-switch-school-${s.slug ?? s.schoolId}`,
    })),
  };
}
