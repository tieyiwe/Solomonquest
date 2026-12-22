import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Copy, Eye, EyeOff, KeyRound, RefreshCw, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";
import { api } from "@/lib/admissions";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { PasswordDialog, ownershipError, ownershipKey, useOwnership } from "./shared";

/**
 * Settings > School > Transfer code: the school's secret code a new owner
 * types to accept the school (api-server lib/transferCode.ts). Only the
 * school's owner and platform super admins get this card (the API answers
 * 403 to everyone else, and the card then renders nothing).
 *
 * Hidden by default. Reveal asks for the password again; the code shows for
 * 60 seconds, then hides, and also hides when the person leaves the page or
 * the tab goes to the background. Copy exists only while it shows. Every
 * reveal and every new code is recorded and e-mailed to the owner.
 */
export function TransferCodeCard({ schoolId, compact = false }: { schoolId: string | undefined; compact?: boolean }) {
  const { data: status } = useOwnership(schoolId);
  const queryClient = useQueryClient();
  const [code, setCode] = useState<string | null>(null);
  const [left, setLeft] = useState(0);
  const [ask, setAsk] = useState<"reveal" | "regenerate" | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const hide = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    setCode(null);
    setLeft(0);
  }, []);

  const show = useCallback((value: string, seconds: number) => {
    if (timer.current) clearInterval(timer.current);
    setCode(value);
    setLeft(seconds);
    const until = Date.now() + seconds * 1000;
    timer.current = setInterval(() => {
      const s = Math.ceil((until - Date.now()) / 1000);
      if (s <= 0) hide();
      else setLeft(s);
    }, 250);
  }, [hide]);

  // Leaving the page (unmount) or switching away from the tab hides it.
  useEffect(() => {
    const onHidden = () => { if (document.visibilityState === "hidden") hide(); };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", hide);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", hide);
      hide();
    };
  }, [hide]);

  if (!schoolId || !status) return null;

  const run = (kind: "reveal" | "regenerate") => async (password: string): Promise<string | null> => {
    try {
      const r = await api<{ code: string; hideAfterSeconds: number }>(`/schools/${schoolId}/transfer-code/${kind}`, {
        method: "POST",
        body: JSON.stringify({ password }),
      });
      show(r.code, r.hideAfterSeconds || status.revealSeconds || 60);
      if (kind === "regenerate") toast.success(t("ownership.code.newMade"));
      void queryClient.invalidateQueries({ queryKey: ownershipKey(schoolId) });
      return null;
    } catch (err) {
      return ownershipError(err);
    }
  };

  const copy = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      toast.success(t("ownership.code.copied"));
    } catch {
      toast.error(t("ownership.code.copyFailed"));
    }
  };

  return (
    <Card className={compact ? "border shadow-none" : "border-0 shadow-sm"} data-testid="transfer-code-card">
      <CardHeader className="pb-3">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gold/15">
            <KeyRound className="h-5 w-5 text-gold-ink" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <CardTitle className="text-base">{t("ownership.code.title")}</CardTitle>
            <CardDescription>{t("ownership.code.desc")}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-foreground" data-testid="transfer-code-warning">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <span>{t("ownership.code.warning")}</span>
        </p>
        {!status.keyConfigured ? (
          <p className="text-sm text-muted-foreground" data-testid="transfer-code-key-missing">{t("ownership.code.keyMissing")}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <output
                className="min-w-0 rounded-lg border bg-muted/40 px-3 py-2 font-mono text-lg tracking-[0.2em] text-foreground"
                aria-live="polite"
                data-testid="transfer-code-value"
                data-revealed={code ? "true" : "false"}
              >
                {code ?? "••••-••••-••"}
              </output>
              <span className="text-xs text-muted-foreground" data-testid="transfer-code-state">
                {code ? t("ownership.code.hidesIn", { seconds: left }) : status.code.exists ? t("ownership.code.hidden") : t("ownership.code.none")}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {code ? (
                <>
                  <Button size="sm" variant="outline" onClick={() => void copy()} data-testid="transfer-code-copy">
                    <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> {t("ownership.code.copy")}
                  </Button>
                  <Button size="sm" variant="outline" onClick={hide} data-testid="transfer-code-hide">
                    <EyeOff className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> {t("ownership.code.hide")}
                  </Button>
                </>
              ) : (
                <Button size="sm" onClick={() => setAsk("reveal")} data-testid="transfer-code-reveal">
                  <Eye className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> {t("ownership.code.reveal")}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setAsk("regenerate")} data-testid="transfer-code-regenerate">
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> {t("ownership.code.regenerate")}
              </Button>
            </div>
            {status.code.exists && status.code.createdAt && (
              <p className="text-xs text-muted-foreground">{t("ownership.code.created", { date: formatDate(status.code.createdAt) })}</p>
            )}
          </>
        )}
      </CardContent>
      <PasswordDialog
        open={ask === "reveal"}
        title={t("ownership.code.revealTitle")}
        body={t("ownership.code.revealBody")}
        onClose={() => setAsk(null)}
        onConfirm={run("reveal")}
        testId="transfer-code-password"
      />
      <PasswordDialog
        open={ask === "regenerate"}
        title={t("ownership.code.regenerateTitle")}
        body={t("ownership.code.regenerateBody")}
        onClose={() => setAsk(null)}
        onConfirm={run("regenerate")}
        testId="transfer-code-regenerate-password"
      />
    </Card>
  );
}
