import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Radio } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { formatNumber, formatRelative } from "@/i18n/format";
import { roleText } from "@/pages/admin/i18nHelpers";
import { fetchOnlineNow, initials, type ActivityPerson } from "./activityApi";

/** Green "online" dot (muted verdant, the app's "live / healthy" signal). */
export function LiveDot({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn("relative inline-flex h-2.5 w-2.5 shrink-0", className)}>
      <span className="absolute inset-0 rounded-full bg-success/40 motion-safe:animate-ping [animation-duration:2.4s]" />
      <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-success ring-2 ring-card" />
    </span>
  );
}

/** Plural group name ("Students"), for counts and filters. */
export function roleLabel(role: string | null | undefined) {
  return role ? t(`admin.activity.role.${role}`) : "—";
}
/** One person's role ("Student"). */
export function personRole(role: string | null | undefined) {
  if (!role) return "—";
  const r = roleText(role);
  return r.charAt(0).toUpperCase() + r.slice(1).replace(/_/g, " ");
}

/** Dashboard card: who is online right now (seen in the last 5 minutes). */
export function OnlineNowCard() {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["admin-dashboard", "online-now"],
    queryFn: fetchOnlineNow,
    retry: false,
    staleTime: 60_000, // no polling: refreshes when the admin comes back to the tab
  });
  if (isError && !data) return null;
  const online = data?.onlineNow;
  const people: ActivityPerson[] = online?.people ?? [];
  const roles = (["student", "teacher", "admin", "parent", "staff"] as const).filter((r) => (online?.byRole[r] ?? 0) > 0);

  return (
    <section className="sq-card flex flex-col p-5 sm:p-6" aria-labelledby="online-now-heading" data-testid="dash-online-now">
      <p className="sq-label flex items-center gap-2 text-muted-foreground">
        <Radio className="h-3.5 w-3.5 text-success" aria-hidden="true" />
        {t("admin.activity.onlineNowEyebrow")}
      </p>
      <div className="mt-2.5 flex items-baseline gap-3">
        {isLoading ? (
          <Skeleton className="h-10 w-12" />
        ) : (
          <span className="sq-numeral text-[2.75rem] text-foreground">{formatNumber(online?.total ?? 0)}</span>
        )}
        <h2 id="online-now-heading" className="text-[1rem] font-medium text-foreground">
          {t("admin.activity.onlineNowTitle", { count: online?.total ?? 0 })}
        </h2>
      </div>
      {!isLoading && roles.length > 0 && (
        <p className="mt-1 text-sm text-muted-foreground">
          {roles.map((r) => `${formatNumber(online!.byRole[r])} ${(online!.byRole[r] === 1 ? personRole(r) : roleLabel(r)).toLowerCase()}`).join(" · ")}
        </p>
      )}
      <div className="mt-4 flex-1">
        {isLoading ? (
          <div className="flex -space-x-2">
            {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-9 w-9 rounded-full" />)}
          </div>
        ) : people.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("admin.activity.nobodyOnline")}</p>
        ) : (
          <ul className="flex flex-wrap items-center gap-y-2">
            {people.slice(0, 8).map((p) => (
              <li key={p.id} className="-mr-2" title={`${p.name} · ${personRole(p.role)} · ${p.lastSeen ? formatRelative(p.lastSeen) : ""}`}>
                <span className="relative inline-block">
                  <Avatar className="h-9 w-9 border-2 border-card">
                    <AvatarImage src={p.avatarUrl || ""} alt="" />
                    <AvatarFallback className="bg-muted text-[11px] font-semibold text-foreground/80">{initials(p.name)}</AvatarFallback>
                  </Avatar>
                  <LiveDot className="absolute -bottom-0.5 -right-0.5" />
                </span>
                <span className="sr-only">{p.name}</span>
              </li>
            ))}
            {people.length > 8 && (
              <li className="ml-4 text-xs font-medium text-muted-foreground">+{formatNumber((online?.total ?? people.length) - 8)}</li>
            )}
          </ul>
        )}
      </div>
      <div className="mt-4 border-t border-border/70 pt-3">
        <Link
          href="/dashboard/admin/activity"
          className="group inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-foreground/80 underline-offset-4 hover:text-foreground hover:underline"
        >
          {t("admin.activity.viewAll")}
          <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}
