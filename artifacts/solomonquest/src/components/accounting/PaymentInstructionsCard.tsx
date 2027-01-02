import { useEffect, useState } from "react";
import { ConfirmEmailNotice, isEmailUnverified } from "@/components/account/ConfirmEmailNotice";
import { OwnerPowerGate } from "@/components/ownerPowers/ownerPowers";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { LoadFailed } from "@/components/common/States";
import { apiJson } from "./shared";
import { t } from "@/i18n";

const MAX = 2000;

/** School setting: how to pay while online payment isn't connected. */
export function PaymentInstructionsCard() {
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState("");
  const [online, setOnline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // An empty box would invite writing over instructions that are there.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Where families send money waits for a confirmed email (api-server lib/emailGate.ts).
  const [needsEmail, setNeedsEmail] = useState(false);

  useEffect(() => {
    setFailed(false);
    setLoading(true);
    apiJson<{ paymentInstructions: string; onlinePayments: boolean }>("/api/accounting/payment-instructions")
      .then((d) => {
        setValue(d.paymentInstructions ?? "");
        setSaved(d.paymentInstructions ?? "");
        setOnline(d.onlinePayments);
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [attempt]);

  const save = async () => {
    setSaving(true);
    try {
      const d = await apiJson<{ paymentInstructions: string }>("/api/accounting/payment-instructions", {
        method: "PUT",
        body: JSON.stringify({ paymentInstructions: value }),
      });
      setNeedsEmail(false);
      setSaved(d.paymentInstructions);
      setValue(d.paymentInstructions);
      toast.success(t("accounting.instructions.saved"));
    } catch (e: any) {
      if (isEmailUnverified(e)) setNeedsEmail(true);
      else toast.error(e.message || t("accounting.instructions.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t("accounting.instructions.title")}</CardTitle>
        <CardDescription>
          {online ? t("accounting.instructions.descOnline") : t("accounting.instructions.descOffline")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 [&_fieldset]:space-y-3">
        {loading ? (
          <Skeleton className="h-32" />
        ) : failed ? (
          <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />
        ) : (
          <OwnerPowerGate power="payouts">
            <Label htmlFor="payment-instructions" className="sr-only">{t("accounting.instructions.title")}</Label>
            <Textarea
              id="payment-instructions"
              rows={6}
              maxLength={MAX}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={t("accounting.instructions.placeholder")}
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">{value.length}/{MAX}</span>
              <Button onClick={save} disabled={saving || value === saved}>
                {saving && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}{t("common.save")}
              </Button>
            </div>
            {needsEmail && <ConfirmEmailNotice />}
          </OwnerPowerGate>
        )}
      </CardContent>
    </Card>
  );
}
