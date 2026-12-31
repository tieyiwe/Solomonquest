import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Info, RotateCcw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadFailed } from "@/components/common/States";
import { PermissionSwitches } from "@/components/roles/PermissionSwitches";
import { GATED_ROLES, ROLE_FEATURES, normally, offeredTo, type GatedRole, type RoleFeature } from "@/lib/featureGroups";
import { authedApi } from "@/lib/authedApi";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

type Saved = Partial<Record<GatedRole, Record<string, boolean>>>;

/** Settings, Role Permissions: what each kind of person may see and do in the school. */
export function RolePermissions({ schoolId }: { schoolId: string | undefined }) {
  const queryClient = useQueryClient();
  const key = ["role-permissions", schoolId];
  const { data: saved, isError, refetch } = useQuery({
    queryKey: key,
    enabled: !!schoolId,
    queryFn: async () => (await authedApi<{ permissions: Saved }>(`/permissions?school_id=${schoolId}`)).permissions ?? {},
  });
  const [role, setRole] = useState<GatedRole | "admin">("teacher");
  /** Switches being saved ("teacher.chat"): shown as tapped, and as they were again when it fails. */
  const [trying, setTrying] = useState<Record<string, boolean>>({});
  const [resetting, setResetting] = useState(false);
  const busy = resetting || Object.keys(trying).length > 0;
  const [asking, setAsking] = useState(false);

  // Never the normal switches when the saved ones couldn't be read: they'd show as on what the school turned off.
  if (isError && !saved) return <LoadFailed onRetry={() => void refetch()} className="max-w-3xl" />;

  const valueOf = (r: GatedRole, f: RoleFeature) => trying[`${r}.${f}`] ?? saved?.[r]?.[f] ?? normally(f, r);
  const changedIn = (r: GatedRole) => ROLE_FEATURES.filter((f) => offeredTo(f, r) && valueOf(r, f) !== normally(f, r)).length;
  const put = (r: GatedRole, body: Record<string, unknown>) => authedApi("/permissions", { method: "PUT", body: JSON.stringify({ school_id: schoolId, role: r, ...body }) });
  /** Only what the server took is written down here: each switch by itself, so one answer never undoes another. */
  const keep = async (r: GatedRole, change: (now: Record<string, boolean>) => Record<string, boolean>) => {
    await queryClient.cancelQueries({ queryKey: key });
    queryClient.setQueryData<Saved>(key, (now) => ({ ...now, [r]: change(now?.[r] ?? {}) }));
  };

  const flip = async (r: GatedRole, f: RoleFeature, on: boolean) => {
    setTrying((now) => ({ ...now, [`${r}.${f}`]: on }));
    try {
      await put(r, { feature: f, enabled: on });
      await keep(r, (now) => ({ ...now, [f]: on }));
    } catch {
      toast.error(t("admin.settings.permissionFailed"));
    } finally {
      setTrying(({ [`${r}.${f}`]: _done, ...rest }) => rest);
      void refetch();
    }
  };
  const reset = async (r: GatedRole) => {
    setResetting(true);
    try {
      await put(r, { reset: true });
      await keep(r, () => ({}));
      toast.success(t("permissions.resetDone"));
    } catch {
      toast.error(t("admin.settings.permissionFailed"));
    } finally {
      setResetting(false);
      void refetch();
    }
  };

  return (
    <div className="max-w-3xl space-y-4" data-testid="role-permissions">
      <div className="flex gap-2 rounded-lg border border-primary/30 bg-primary/10 p-3 text-sm text-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="space-y-1">
          <p>{t("permissions.intro")}</p>
          <p className="text-muted-foreground">{t("permissions.onePerson")}</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-1 border-b">
        {([...GATED_ROLES, "admin"] as const).map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={role === r}
            onClick={() => setRole(r)}
            data-testid={`perm-role-${r}`}
            className={cn("-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors sm:px-4", role === r ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground/80")}
          >
            {t(r === "admin" ? "common.roles.admin" : `admin.settings.roles.${r}`)}
            {r !== "admin" && saved && changedIn(r) > 0 && <Badge variant="outline" className="h-5 border-primary/40 px-1.5 text-[11px] text-primary" title={t("permissions.changedCount", { n: changedIn(r) })}>{changedIn(r)}</Badge>}
          </button>
        ))}
      </div>

      {role === "admin" ? (
        <Card className="border-0 shadow-sm" data-testid="perm-admins">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base"><ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />{t("permissions.adminTitle")}</CardTitle>
            <CardDescription>{t("permissions.adminDesc")}</CardDescription>
          </CardHeader>
          <CardContent><Button asChild variant="outline"><Link href="/dashboard/admin/users">{t("permissions.openUsers")}</Link></Button></CardContent>
        </Card>
      ) : (
        <Card className="border-0 shadow-sm">
          <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between sm:space-y-0">
            <div className="space-y-1.5">
              <CardTitle className="text-base">{t(`admin.settings.roles.${role}Title`)}</CardTitle>
              <CardDescription>{t(`admin.settings.roles.${role}Desc`)}{saved && changedIn(role) > 0 && ` ${t("permissions.changedCount", { n: changedIn(role) })}.`}</CardDescription>
            </div>
            <Button variant="outline" size="sm" className="shrink-0 gap-1.5" disabled={!saved || !changedIn(role) || busy} onClick={() => setAsking(true)} data-testid="perm-reset">
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />{t("permissions.reset")}
            </Button>
          </CardHeader>
          <CardContent>
            {!saved ? (
              <div className="space-y-4" role="status" aria-label={t("common.loading")}>{Array.from({ length: 8 }, (_, i) => <div key={i} className="flex items-center justify-between"><Skeleton className="h-4 w-40" /><Skeleton className="h-6 w-10 rounded-full" /></div>)}</div>
            ) : (
              <PermissionSwitches
                key={role}
                role={role}
                value={(f) => valueOf(role, f)}
                usual={(f) => normally(f, role)}
                usualLabel={t("permissions.changed")}
                busy={(f) => `${role}.${f}` in trying}
                disabled={resetting}
                testId="perm"
                onChange={(f, on) => void flip(role, f, on)}
              />
            )}
          </CardContent>
        </Card>
      )}

      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("permissions.resetAsk")}</AlertDialogTitle>
            <AlertDialogDescription>{t("permissions.resetDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction data-testid="perm-reset-yes" onClick={() => role !== "admin" && void reset(role)}>{t("permissions.reset")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
