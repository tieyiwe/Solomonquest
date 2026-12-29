import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { formatDateTime } from "@/i18n/format";
import { api } from "@/lib/admissions";
import { roleText } from "@/pages/admin/i18nHelpers";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LoadFailed } from "@/components/common/States";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TransferCodeCard } from "./TransferCodeCard";
import { PasswordDialog, answerLost, ownershipError, ownershipKey, personName, useOwnership } from "./shared";

/**
 * Platform console > a school's Actions > Ownership and transfer code (super
 * admins only): the school's transfer code for support (reveal or replace,
 * with the password; recorded and e-mailed to the owner), the pending
 * transfer, and the support transfer for when the owner can't be reached
 * (an audited override: password and a written reason; the new owner must
 * be an admin or teacher of the school with a confirmed email).
 */
export function SupportOwnershipDialog({ school, onClose }: { school: { id: string; name: string } | null; onClose: () => void }) {
  const open = !!school;
  const { data: status, isLoading, refetch } = useOwnership(school?.id);
  const queryClient = useQueryClient();
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState("");
  const [ask, setAsk] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ownershipKey(school?.id) });

  const override = async (password: string): Promise<string | null> => {
    try {
      await api(`/schools/${school!.id}/ownership-transfer/override`, { method: "POST", body: JSON.stringify({ newOwnerId: target, reason, password }) });
      toast.success(t("ownership.support.done"));
      setTarget("");
      setReason("");
      await refresh();
      return null;
    } catch (err) {
      // Done, and only the answer lost? Then the school has its new owner.
      if (answerLost(err) && (await refetch()).data?.school.ownerId === target) {
        toast.success(t("ownership.support.done"));
        setTarget("");
        setReason("");
        return null;
      }
      return ownershipError(err);
    }
  };
  const cancelPending = async () => {
    setCancelling(true);
    try {
      await api(`/schools/${school!.id}/ownership-transfer/cancel`, { method: "POST", body: JSON.stringify({}) });
      toast.success(t("ownership.pending.cancelled"));
      await refresh();
    } catch (err) {
      toast.error(ownershipError(err));
    } finally {
      setCancelling(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="support-ownership-dialog">
        <DialogHeader>
          <DialogTitle>{t("ownership.support.title", { school: school?.name ?? "" })}</DialogTitle>
          <DialogDescription>{t("ownership.support.help")}</DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <div className="flex justify-center py-6" role="status" aria-label={t("common.loading")}><Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /></div>
        ) : !status ? (
          <LoadFailed onRetry={() => void refetch()} />
        ) : (
          <div className="space-y-5">
            <p className="text-sm text-foreground" data-testid="support-owner">
              {status.school.ownerId ? t("ownership.support.owner", { name: status.school.ownerName }) : t("ownership.support.noOwner")}
            </p>
            {status.pending && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 p-3 text-sm">
                <span className="min-w-0 flex-1">{t("ownership.support.pending", { name: status.pending.toName, date: formatDateTime(status.pending.expiresAt) })}</span>
                <Button size="sm" variant="outline" onClick={() => void cancelPending()} disabled={cancelling}>{t("ownership.support.cancelPending")}</Button>
              </div>
            )}
            <TransferCodeCard schoolId={school?.id} compact />
            <section className="space-y-3 rounded-lg border p-4" aria-labelledby="support-override-title">
              <h3 id="support-override-title" className="font-semibold">{t("ownership.support.overrideTitle")}</h3>
              <p className="text-sm text-muted-foreground">{t("ownership.support.overrideBody")}</p>
              {status.candidates.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("ownership.start.none")}</p>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="support-target">{t("ownership.start.choose")}</Label>
                    <Select value={target} onValueChange={setTarget}>
                      <SelectTrigger id="support-target" data-testid="support-target">
                        <SelectValue placeholder={t("ownership.start.choosePlaceholder")} />
                      </SelectTrigger>
                      <SelectContent>
                        {status.candidates.map((c) => (
                          <SelectItem key={c.id} value={c.id} disabled={!c.emailVerified}>
                            {personName(c)} ({roleText(c.role, "")}){!c.emailVerified ? ` · ${t("ownership.errors.recipientUnverified")}` : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="support-reason">{t("ownership.support.reason")}</Label>
                    <Textarea id="support-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} rows={3} data-testid="support-reason" />
                  </div>
                  <Button variant="outline" className="border-warning/40 text-warning" disabled={!target || reason.trim().length < 10 || !status.keyConfigured} onClick={() => setAsk(true)} data-testid="support-transfer">
                    {t("ownership.support.transfer")}
                  </Button>
                </>
              )}
            </section>
          </div>
        )}
        <PasswordDialog open={ask} title={t("ownership.support.overrideTitle")} confirmLabel={t("ownership.support.transfer")} onClose={() => setAsk(false)} onConfirm={override} testId="support-transfer-password" />
      </DialogContent>
    </Dialog>
  );
}
