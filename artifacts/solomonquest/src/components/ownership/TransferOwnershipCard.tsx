import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Crown, Loader2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { formatDateTime } from "@/i18n/format";
import { api } from "@/lib/admissions";
import { roleText } from "@/pages/admin/i18nHelpers";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConfirmEmailNotice, isEmailUnverified } from "@/components/account/ConfirmEmailNotice";
import { PasswordDialog, answerLost, ownershipError, ownershipKey, personName, useOwnership } from "./shared";

/**
 * Danger Zone > Transfer school ownership (api-server routes/ownership-transfer.ts):
 * the owner picks an admin or teacher of the school, confirms with their
 * password, and the transfer waits (72 hours) for that person to accept with
 * their own password and the school's transfer code. One at a time; the
 * owner can cancel it. Nobody but the owner gets this card.
 */
export function TransferOwnershipCard({ schoolId }: { schoolId: string | undefined }) {
  const { data: status, refetch } = useOwnership(schoolId);
  const queryClient = useQueryClient();
  const [target, setTarget] = useState("");
  const [ask, setAsk] = useState(false);
  const [unverified, setUnverified] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  if (!schoolId || !status || status.as !== "owner") return null;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ownershipKey(schoolId) });
  const chosen = status.candidates.find((c) => c.id === target);
  const showUnverified = unverified || !status.emailVerified;

  const start = async (password: string): Promise<string | null> => {
    const started = () => {
      const name = chosen ? personName(chosen) : "";
      toast.success(t("ownership.start.sent", { name }));
      setSentTo(name);
      setTarget("");
    };
    try {
      await api(`/schools/${schoolId}/ownership-transfer`, { method: "POST", body: JSON.stringify({ newOwnerId: target, password }) });
      started();
      await refresh();
      return null;
    } catch (err) {
      if (answerLost(err) && (await refetch()).data?.pending?.toUserId === target) {
        started();
        return null;
      }
      if (isEmailUnverified(err)) {
        setUnverified(true);
        setAsk(false);
        return null;
      }
      return ownershipError(err);
    }
  };

  const cancel = async () => {
    setCancelling(true);
    try {
      await api(`/schools/${schoolId}/ownership-transfer/cancel`, { method: "POST", body: JSON.stringify({}) });
      toast.success(t("ownership.pending.cancelled"));
      setSentTo(null);
      await refresh();
    } catch (err) {
      const now = answerLost(err) ? await refetch() : null;
      if (now?.isSuccess && now.data && !now.data.pending) {
        toast.success(t("ownership.pending.cancelled"));
        setSentTo(null);
      } else toast.error(ownershipError(err));
    } finally {
      setCancelling(false);
    }
  };

  return (
    <Card className="border border-warning/30 shadow-sm" data-testid="transfer-ownership-card">
      <CardHeader className="pb-3">
        <div className="flex items-start gap-2">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-warning/10">
            <Crown className="h-5 w-5 text-warning" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <CardTitle className="text-base text-foreground">{t("ownership.start.title")}</CardTitle>
            <CardDescription>{t("ownership.start.desc", { hours: status.ttlHours })}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{t("ownership.start.keepAdmin")}</p>
        {!status.keyConfigured ? (
          <p className="text-sm text-muted-foreground" data-testid="transfer-key-missing">{t("ownership.code.keyMissing")}</p>
        ) : status.pending ? (
          <div className="space-y-3 rounded-lg border bg-muted/30 p-3" data-testid="transfer-pending">
            <p className="font-medium text-foreground">{t("ownership.pending.title", { name: status.pending.toName })}</p>
            <p className="text-sm text-muted-foreground">
              {t("ownership.pending.body", { sent: formatDateTime(status.pending.createdAt), expires: formatDateTime(status.pending.expiresAt) })}
            </p>
            {sentTo && <p className="text-sm text-foreground">{t("ownership.start.nextStep", { name: sentTo })}</p>}
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" variant="outline">
                <Link href="/dashboard/admin/settings?tab=school">{t("ownership.start.openCode")}</Link>
              </Button>
              <Button size="sm" variant="outline" className="border-destructive/40 text-destructive" onClick={() => void cancel()} disabled={cancelling} data-testid="transfer-cancel">
                {cancelling ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <XCircle className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />}
                {t("ownership.pending.cancel")}
              </Button>
            </div>
          </div>
        ) : showUnverified ? (
          <ConfirmEmailNotice />
        ) : status.candidates.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="transfer-no-candidates">{t("ownership.start.none")}</p>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="transfer-target">{t("ownership.start.choose")}</Label>
              <Select value={target} onValueChange={setTarget}>
                <SelectTrigger id="transfer-target" data-testid="transfer-target">
                  <SelectValue placeholder={t("ownership.start.choosePlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {status.candidates.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {personName(c)} <span className="text-muted-foreground">({roleText(c.role, "")})</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {chosen && !chosen.emailVerified && <p className="text-xs text-muted-foreground">{t("ownership.start.unconfirmed")}</p>}
            </div>
            <Button variant="outline" className="w-full border-warning/40 text-warning hover:bg-warning/10 sm:w-auto" disabled={!target} onClick={() => setAsk(true)} data-testid="transfer-start">
              <Crown className="mr-2 h-4 w-4" aria-hidden="true" /> {t("ownership.start.send")}
            </Button>
          </div>
        )}
      </CardContent>
      <PasswordDialog
        open={ask}
        title={t("ownership.start.title")}
        confirmLabel={t("ownership.start.send")}
        onClose={() => setAsk(false)}
        onConfirm={start}
        testId="transfer-start-password"
      />
    </Card>
  );
}
