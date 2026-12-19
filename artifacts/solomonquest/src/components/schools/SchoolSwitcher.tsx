import { useState } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, ChevronsUpDown, LayoutGrid, Loader2, Plus } from "lucide-react";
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

/** Shared by the top-bar menu and the account-menu dialog. */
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
        await switchActiveSchool(school.schoolId, queryClient, setLocation, path);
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

/** One school in a list: mark, name, role (+ owner), current/suspended state. */
export function SchoolRow({ school, busy }: { school: MySchool; busy?: boolean }) {
  return (
    <span className="flex w-full min-w-0 items-center gap-3">
      <SchoolMark school={school} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">{school.name}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {[roleLabel(school.role), school.isOwner ? t("schools.switcher.owner") : null, school.suspended ? t("schools.switcher.suspended") : null]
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
 * The school switcher in the admin top bar, for anyone in 2+ schools: the
 * current school's mark and name; the menu lists every school (role, current
 * one checked), "All my schools" for admins of 2+ schools, and "Add another
 * school". Renders nothing for someone in a single school.
 */
export function SchoolSwitcher({ compact = false, className }: { compact?: boolean; className?: string }) {
  const { data } = useMySchools();
  const [, setLocation] = useLocation();
  const { switchTo, switchingId } = useSchoolSwitch();
  const schools = data?.schools ?? [];
  if (schools.length < 2) return null;
  const current = schools.find((s) => s.active) ?? schools[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid="school-switcher"
        aria-label={t("schools.switcher.open", { school: current.name })}
        className={cn(
          "group flex min-w-0 items-center gap-2.5 rounded-full border border-border/80 bg-card/80 py-1 pl-1 pr-2.5 text-left shadow-[0_1px_0_rgba(0,0,0,0.02)] outline-none transition-colors hover:border-foreground/20 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring",
          className,
        )}
      >
        <SchoolMark school={current} className={compact ? "h-7 w-7" : "h-8 w-8"} />
        <span className="min-w-0">
          <span className={cn("block truncate font-serif font-semibold leading-tight text-foreground", compact ? "max-w-[9.5rem] text-[1.02rem]" : "max-w-[15rem] text-[1.08rem]")}>
            {current.name}
          </span>
          {!compact && <span className="block truncate text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{roleLabel(current.role)}</span>}
        </span>
        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={8} collisionPadding={12} className="w-[min(21rem,calc(100vw-2rem))] rounded-2xl p-1.5 shadow-xl" data-testid="school-switcher-menu">
        <DropdownMenuLabel className="flex items-center gap-2 px-2.5 pb-1.5 pt-2">
          <span aria-hidden="true" className="h-px w-5 bg-gold" />
          <span className="sq-label text-muted-foreground">{t("schools.switcher.yourSchools")}</span>
        </DropdownMenuLabel>
        <div className="max-h-[min(22rem,60vh)] overflow-y-auto">
          {schools.map((s) => (
            <DropdownMenuItem
              key={s.schoolId}
              disabled={s.suspended || !!switchingId}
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
        </div>
        {(data?.canViewOverview || current.role === "admin") && <DropdownMenuSeparator className="my-1.5" />}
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
        {current.role === "admin" && (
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
