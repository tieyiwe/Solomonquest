import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey, getListUsersQueryKey } from "@workspace/api-client-react";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, ChevronDown, Info, Loader2, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { LoadFailed } from "@/components/common/States";
import { OWNER_POWERS, type OwnerPower } from "@/components/ownerPowers/ownerPowers";
import { ROLE_ICONS } from "@/components/roles/RoleSwitch";
import { authedApi } from "@/lib/authedApi";
import { GATED_ROLES, areaOf, featureName, isGatedRole as isGated, type GatedRole } from "@/lib/featureGroups";
import { PermissionSwitches } from "@/components/roles/PermissionSwitches";
import { MY_SCHOOLS_KEY, type SchoolRole } from "@/lib/memberships";
import { roleLabel } from "@/lib/roleHome";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

/**
 * What someone is in this school, and what each role lets them do, chosen
 * together and confirmed at the end (PUT /users/:id/roles does it in one go).
 * A role gives nothing outside itself: they use one at a time.
 */
interface Privilege { feature: string; school: boolean; own: boolean | null }
interface Answer {
  userId: string; name: string; roles: SchoolRole[]; using: SchoolRole | null; isOwner: boolean; self: boolean;
  /** Another admin's role is the owner's to end. */
  mayEndAdmin?: boolean;
  privileges: Record<GatedRole, Privilege[]>;
  powers: { canGrant: boolean; granted: OwnerPower[] };
}
type Switches = Partial<Record<GatedRole, Record<string, boolean>>>;

const ORDER: SchoolRole[] = ["admin", "teacher", "staff", "student", "parent"];
const names = (roles: readonly SchoolRole[]) => ORDER.filter((r) => roles.includes(r)).map((r) => roleLabel(r)).join(", ");
const savedSwitches = (a: Answer): Switches => Object.fromEntries(GATED_ROLES.map((r) => [r, Object.fromEntries(a.privileges[r].map((p) => [p.feature, p.own ?? p.school]))]));

export function RolesDialog({ userId, name, open, onOpenChange }: { userId: string; name: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92dvh] flex-col gap-0 p-0 sm:max-w-2xl" data-testid="roles-dialog">
        {open && <RolesForm key={userId} userId={userId} name={name} close={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function RolesForm({ userId, name, close }: { userId: string; name: string; close: () => void }) {
  const queryClient = useQueryClient();
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ["member-roles", userId],
    queryFn: () => authedApi<Answer>(`/users/${encodeURIComponent(userId)}/roles`),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const [roles, setRoles] = useState<SchoolRole[]>([]);
  const [switches, setSwitches] = useState<Switches>({});
  const [powers, setPowers] = useState<OwnerPower[]>([]);
  const [opened, setOpened] = useState<SchoolRole | null>(null);
  const [step, setStep] = useState<"choose" | "review">("choose");
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState("");

  // What is saved is where the choosing starts, also after somebody else changed it.
  useEffect(() => {
    if (!data) return;
    setRoles(data.roles);
    setSwitches(savedSwitches(data));
    setPowers(data.powers.granted);
    setStep("choose");
  }, [data]);

  const header = (
    <DialogHeader className="shrink-0 border-b py-4 pl-5 pr-12 text-left sm:pl-5">
      <DialogTitle>{t(step === "review" ? "roles.dialog.reviewTitle" : "roles.dialog.title")}</DialogTitle>
      <DialogDescription>{t(step === "review" ? "roles.dialog.reviewDesc" : "roles.dialog.desc", { name })}</DialogDescription>
    </DialogHeader>
  );
  if (isError) return <>{header}<div className="p-5"><LoadFailed onRetry={() => void refetch()} /></div></>;
  if (!data) return <>{header}<div className="space-y-3 p-5" role="status" aria-label={t("common.loading")}>{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14 w-full rounded-lg" />)}</div></>;

  const was = data.roles;
  const locked = data.self && !data.isOwner;
  const added = roles.filter((r) => !was.includes(r));
  const removed = was.filter((r) => !roles.includes(r));
  const before = savedSwitches(data);
  /** The switches of a role that differ from what they had (or, for a new role, from the school's own settings). */
  const changedIn = (r: GatedRole) => data.privileges[r].filter((p) => switches[r]?.[p.feature] !== before[r]?.[p.feature]);
  const powersGiven = powers.filter((p) => !data.powers.granted.includes(p));
  const powersTaken = data.powers.granted.filter((p) => !powers.includes(p) || !roles.includes("admin"));
  const changed = added.length > 0 || removed.length > 0 || roles.some((r) => isGated(r) && changedIn(r).length > 0) || (data.powers.canGrant && (powersGiven.length > 0 || powersTaken.length > 0));

  const toggleRole = (r: SchoolRole, on: boolean) => {
    setRefused("");
    setRoles((now) => ORDER.filter((x) => (x === r ? on : now.includes(x))));
    if (!on && r === "admin") setPowers([]);
    if (!on && opened === r) setOpened(null);
    // A role just given shows what comes with it: that is chosen before anything is confirmed.
    if (on) setOpened(r);
  };
  const setSwitch = (r: GatedRole, feature: string, on: boolean) => setSwitches((s) => ({ ...s, [r]: { ...s[r], [feature]: on } }));
  const backToSchools = (r: GatedRole) => setSwitches((s) => ({ ...s, [r]: Object.fromEntries(data.privileges[r].map((p) => [p.feature, p.school])) }));

  const confirm = async () => {
    setSaving(true);
    setRefused("");
    try {
      await authedApi(`/users/${encodeURIComponent(userId)}/roles`, {
        method: "PUT",
        body: JSON.stringify({
          roles,
          expected: was,
          // The switches as they were shown: what another admin chose meanwhile is not put back unseen.
          expectedPrivileges: Object.fromEntries(roles.filter(isGated).map((r) => [r, data.privileges[r]])),
          privileges: Object.fromEntries(roles.filter(isGated).map((r) => [r, switches[r] ?? {}])),
          ...(data.powers.canGrant ? { powers: roles.includes("admin") ? powers : [] } : {}),
        }),
      });
      toast.success(added.length || removed.length ? t("roles.dialog.savedTold", { name }) : t("roles.dialog.saved", { name }));
      void queryClient.invalidateQueries({ queryKey: getListUsersQueryKey() });
      void queryClient.invalidateQueries({ queryKey: ["owner-powers"] });
      // The owner's own roles: the menus and the profile switcher follow.
      if (data.self) {
        void queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
        void queryClient.invalidateQueries({ queryKey: MY_SCHOOLS_KEY });
      }
      close();
    } catch (e) {
      const err = e as Error & { code?: string };
      setStep("choose");
      setRefused(err.message);
      if (err.code === "roles_changed") void refetch();
    } finally {
      setSaving(false);
    }
  };

  const refusal = refused && (
    <p role="alert" className="flex gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" data-testid="roles-refused">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{refused}
    </p>
  );

  if (step === "review") {
    const effects = [
      ...added.map((r) => t("roles.dialog.effect.added", { role: roleLabel(r) })),
      ...(roles.length > 1 ? [t("roles.dialog.effect.oneAtATime")] : []),
      ...removed.map((r) => t(
        r === "student" && roles.includes("staff") ? "roles.dialog.effect.keptAsStaff"
          : r === "teacher" && roles.includes("admin") ? "roles.dialog.effect.keptAsAdmin"
            : `roles.dialog.effect.removed.${r}`,
      )),
    ];
    return (
      <>
        {header}
        <div className="min-h-[45dvh] flex-1 space-y-5 overflow-y-auto px-5 py-4" data-testid="roles-review">
          {(added.length > 0 || removed.length > 0) && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">{names(was)}</span>
              <ArrowRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <span className="font-semibold text-foreground">{names(roles)}</span>
            </div>
          )}
          <ul className="space-y-3">
            {roles.map((r) => {
              const Icon = ROLE_ICONS[r];
              const list = isGated(r) ? data.privileges[r] : [];
              const holds = (f: string) => isGated(r) && !!switches[r]?.[f] && (!areaOf(f) || !!switches[r]?.[areaOf(f)!]);
              const off = list.filter((p) => !holds(p.feature));
              const on = list.filter((p) => holds(p.feature));
              const allowed = data.powers.canGrant ? powers : data.powers.granted;
              return (
                <li key={r} className="rounded-lg border p-3 text-sm" data-testid={`roles-review-${r}`}>
                  <p className="flex items-center gap-2 font-medium text-foreground">
                    <Icon className="h-4 w-4 text-primary" aria-hidden="true" />{roleLabel(r)}
                    {added.includes(r) && <Badge variant="outline" className="border-success/30 bg-success/10 text-success">{t("roles.dialog.new")}</Badge>}
                  </p>
                  {r === "admin" && <p className="mt-1 text-muted-foreground">{data.isOwner ? t("roles.dialog.ownerDesc") : allowed.length ? t("roles.dialog.adminWith", { list: allowed.map((p) => t(`admin.ownerPowers.${p}.label`)).join(", ") }) : t("roles.dialog.adminDesc")}</p>}
                  {r === "parent" && <p className="mt-1 text-muted-foreground">{t("roles.dialog.parentDesc")}</p>}
                  {on.length > 0 && <p className="mt-1 text-muted-foreground"><span className="font-medium text-foreground">{t("roles.dialog.can")}</span> {on.map((p) => featureName(p.feature)).join(", ")}</p>}
                  {off.length > 0 && <p className="mt-1 text-muted-foreground"><span className="font-medium text-foreground">{t("roles.dialog.cannot")}</span> {off.map((p) => featureName(p.feature)).join(", ")}</p>}
                </li>
              );
            })}
          </ul>
          {effects.length > 0 && (
            <div className="rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm" data-testid="roles-effects">
              <p className="mb-1 font-medium text-foreground">{t("roles.dialog.whatHappens")}</p>
              <ul className="list-disc space-y-1 pl-5 text-foreground/80">{effects.map((e) => <li key={e}>{e}</li>)}</ul>
            </div>
          )}
        </div>
        <DialogFooter className="shrink-0 gap-2 border-t px-5 py-4">
          <Button variant="outline" onClick={() => setStep("choose")} disabled={saving}>{t("roles.dialog.back")}</Button>
          <Button onClick={() => void confirm()} disabled={saving} data-testid="roles-confirm">
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}{t("roles.dialog.confirm")}
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      {header}
      <div className="min-h-[45dvh] flex-1 space-y-3 overflow-y-auto px-5 py-4" aria-busy={isFetching}>
        {refusal}
        {locked && <p role="note" className="flex gap-2 rounded-lg border bg-muted/50 p-3 text-sm"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("roles.dialog.notYourself")}</p>}
        {ORDER.map((r) => {
          const on = roles.includes(r);
          const Icon = ROLE_ICONS[r];
          const ownersAdmin = r === "admin" && data.isOwner;
          const byInvitation = r === "parent" && !was.includes("parent");
          const ownerEnds = r === "admin" && was.includes("admin") && !ownersAdmin && !locked && data.mayEndAdmin === false;
          const fixed = locked || ownersAdmin || byInvitation || ownerEnds;
          const more = on && !ownersAdmin;
          const isOpen = opened === r && more;
          return (
            <section key={r} className={cn("rounded-xl border", on && "border-primary/40 bg-primary/[0.03]")} data-testid={`roles-row-${r}`}>
              <div className="flex flex-wrap items-start gap-3 p-3 sm:p-4">
                <Checkbox id={`role-${r}`} checked={on} disabled={fixed} onCheckedChange={(v) => toggleRole(r, v === true)} className="mt-1" aria-describedby={`role-${r}-about`} data-testid={`roles-check-${r}`} />
                <div className="min-w-0 flex-1 basis-24">
                  <label htmlFor={`role-${r}`} className={cn("flex flex-wrap items-center gap-2 text-sm font-medium text-foreground", !fixed && "cursor-pointer")}>
                    <Icon className="h-4 w-4 text-primary" aria-hidden="true" />{roleLabel(r)}
                    {data.using === r && was.length > 1 && <Badge variant="outline" className="text-xs">{t("roles.switch.inUse")}</Badge>}
                    {added.includes(r) && <Badge variant="outline" className="border-success/30 bg-success/10 text-xs text-success">{t("roles.dialog.new")}</Badge>}
                  </label>
                  <p id={`role-${r}-about`} className="mt-0.5 text-xs text-muted-foreground">
                    {ownersAdmin ? t("roles.dialog.ownerDesc") : byInvitation ? t("roles.dialog.parentInvite") : t(`roles.dialog.about.${r}`)}
                    {ownerEnds && <> {t("roles.dialog.ownerEndsAdmin")}</>}
                  </p>
                </div>
                {more && (
                  <Button variant="ghost" size="sm" className="ml-auto h-9 shrink-0 gap-1 px-2 text-xs" aria-expanded={isOpen} aria-controls={`role-${r}-privileges`} onClick={() => setOpened(isOpen ? null : r)} data-testid={`roles-open-${r}`}>
                    {t("roles.dialog.privileges")}<ChevronDown className={cn("h-4 w-4 transition-transform", isOpen && "rotate-180")} aria-hidden="true" />
                  </Button>
                )}
              </div>
              {isOpen && (
                <div id={`role-${r}-privileges`} className="space-y-4 border-t px-3 py-3 sm:px-4" data-testid={`roles-privileges-${r}`}>
                  {isGated(r) ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="min-w-0 flex-1 basis-60 text-xs text-muted-foreground">{t("roles.dialog.schoolDefault")}</p>
                        <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs" disabled={locked} onClick={() => backToSchools(r)} data-testid={`roles-reset-${r}`}><RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />{t("roles.dialog.useSchools")}</Button>
                      </div>
                      <PermissionSwitches
                        role={r}
                        value={(f) => switches[r]?.[f] ?? false}
                        usual={(f) => data.privileges[r].find((p) => p.feature === f)?.school ?? false}
                        usualLabel={t("roles.dialog.different")}
                        onChange={(f, v) => setSwitch(r, f, v)}
                        disabled={locked}
                        testId="roles"
                      />
                    </>
                  ) : (
                    <>
                      <p className="text-sm text-muted-foreground">{t("roles.dialog.adminDesc")}</p>
                      {data.powers.canGrant ? (
                        <div className="divide-y">
                          {OWNER_POWERS.map((p) => (
                            <div key={p} className="flex items-start justify-between gap-4 py-2.5">
                              <div className="min-w-0">
                                <p className="text-sm text-foreground">{t(`admin.ownerPowers.${p}.label`)}</p>
                                <p className="text-xs text-muted-foreground">{t(`admin.ownerPowers.${p}.desc`)}</p>
                              </div>
                              <Switch checked={powers.includes(p)} onCheckedChange={(v) => setPowers((l) => OWNER_POWERS.filter((x) => (x === p ? v : l.includes(x))))} aria-label={t(`admin.ownerPowers.${p}.label`)} data-testid={`roles-power-${p}`} />
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">{t("roles.dialog.ownerGives")}</p>
                      )}
                    </>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
      <DialogFooter className="shrink-0 gap-2 border-t px-5 py-4 sm:items-center">
        {roles.length === 0 && <p className="mr-auto text-sm text-destructive" role="alert">{t("roles.dialog.atLeastOne")}</p>}
        <Button variant="outline" onClick={close}>{t(locked ? "roles.dialog.close" : "common.cancel")}</Button>
        {!locked && <Button onClick={() => { setRefused(""); setStep("review"); }} disabled={!changed || roles.length === 0} data-testid="roles-review-go">{t("roles.dialog.review")}</Button>}
      </DialogFooter>
    </>
  );
}
