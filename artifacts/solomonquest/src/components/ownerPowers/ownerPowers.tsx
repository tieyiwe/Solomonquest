import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { apiJson } from "@/components/accounting/shared";
import { useAuth } from "@/contexts/AuthContext";
import { t } from "@/i18n";

/**
 * The owner's powers (api-server lib/ownerPowers.ts): changing where the
 * school's money goes, its web address and domain, what is paid to complete an
 * admission, and asking for the school to be deleted belong to the school's owner, who can allow each one to
 * another admin. The API decides; this only draws what it answers.
 */
export const OWNER_POWERS = ["payouts", "web_address", "deletion", "admission_payments"] as const;
export type OwnerPower = (typeof OWNER_POWERS)[number];

interface OwnerPowersAnswer {
  canGrant: boolean;
  powers: Record<OwnerPower, boolean>;
  ready?: boolean;
  admins?: { userId: string; name: string; email: string | null; powers: Record<OwnerPower, boolean> }[];
}

export function useOwnerPowers(schoolIdArg?: string | null) {
  const { user } = useAuth();
  const schoolId = schoolIdArg ?? (user as { schoolId?: string | null } | null)?.schoolId ?? "";
  const q = useQuery({
    queryKey: ["owner-powers", schoolId, user?.id ?? ""],
    queryFn: () => apiJson<OwnerPowersAnswer>(`/api/schools/${schoolId}/owner-powers`),
    enabled: !!schoolId,
    staleTime: 0,
  });
  /** True once the API has said this person may not use the power (never while still loading). */
  const locked = (power: OwnerPower): boolean => !!q.data && q.data.powers?.[power] !== true;
  return { schoolId, data: q.data, loading: q.isLoading, locked, canGrant: q.data?.canGrant === true };
}

/** "Only the school owner, or an admin they allow, can change this". */
export function OwnerOnlyNote({ className = "" }: { className?: string }) {
  return (
    <p role="note" data-testid="owner-only-note" className={`flex items-start gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground ${className}`}>
      <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{t("admin.ownerPowers.locked")}</span>
    </p>
  );
}

/** Shows the settings read-only, with the note, when the power is not this person's. */
export function OwnerPowerGate({ power, schoolId, children }: { power: OwnerPower; schoolId?: string | null; children: ReactNode }) {
  const { locked } = useOwnerPowers(schoolId);
  if (!locked(power)) return <>{children}</>;
  return (
    <div className="space-y-3" data-testid={`owner-locked-${power}`}>
      <OwnerOnlyNote />
      <fieldset disabled className="min-w-0 border-0 p-0 m-0 opacity-70">{children}</fieldset>
    </div>
  );
}

/** The owner's page: each other admin of the school, with a switch for each power. */
export function OwnerPowersCard({ schoolId: schoolIdArg }: { schoolId?: string | null }) {
  const { schoolId, data, canGrant } = useOwnerPowers(schoolIdArg);
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  if (!canGrant || !data) return null;
  const admins = data.admins ?? [];

  const set = async (userId: string, power: OwnerPower, allowed: boolean) => {
    setBusy(`${userId}:${power}`);
    try {
      await apiJson(`/api/schools/${schoolId}/owner-powers/${userId}`, { method: "PUT", body: JSON.stringify({ power, allowed }) });
      await qc.invalidateQueries({ queryKey: ["owner-powers", schoolId] });
      toast.success(t(allowed ? "admin.ownerPowers.allowed" : "admin.ownerPowers.withdrawn"));
    } catch (e) {
      toast.error((e as Error).message || t("admin.ownerPowers.saveFailed"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="border-0 shadow-sm" data-testid="owner-powers-card">
      <CardHeader className="pb-3">
        <div className="flex items-center gap-2">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
            <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
          </div>
          <div className="min-w-0 break-words hyphens-auto">
            <CardTitle className="text-base">{t("admin.ownerPowers.title")}</CardTitle>
            <CardDescription>{t("admin.ownerPowers.desc")}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {admins.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("admin.ownerPowers.noAdmins")}</p>
        ) : (
          admins.map((a) => (
            <div key={a.userId} className="rounded-lg border border-border p-3" data-testid={`owner-powers-admin-${a.userId}`}>
              <p className="text-sm font-medium text-foreground break-words">{a.name}</p>
              {a.email && a.email !== a.name && <p className="text-xs text-muted-foreground break-all">{a.email}</p>}
              <div className="mt-3 space-y-3">
                {OWNER_POWERS.map((p) => {
                  const id = `owner-power-${a.userId}-${p}`;
                  return (
                    <div key={p} className="flex items-start justify-between gap-3">
                      <label htmlFor={id} className="min-w-0 cursor-pointer break-words">
                        <span className="block text-sm text-foreground">{t(`admin.ownerPowers.${p}.label`)}</span>
                        <span className="block text-xs text-muted-foreground">{t(`admin.ownerPowers.${p}.desc`)}</span>
                      </label>
                      <Switch
                        id={id}
                        data-testid={id}
                        className="mt-0.5"
                        checked={a.powers[p] === true}
                        disabled={busy !== null}
                        onCheckedChange={(v) => set(a.userId, p, v)}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}
