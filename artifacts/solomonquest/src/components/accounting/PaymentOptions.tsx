import { useState } from "react";
import { OwnerOnlyNote, useOwnerPowers } from "@/components/ownerPowers/ownerPowers";
import { ConfirmEmailNotice, isEmailUnverified } from "@/components/account/ConfirmEmailNotice";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, CreditCard, ExternalLink, Landmark, Loader2, Smartphone } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadFailed } from "@/components/common/States";
import { apiFetch, apiJson } from "./shared";
import { t } from "@/i18n";

/**
 * How families pay: Zelle, the school's own payment instructions (cash, bank
 * transfer...) and card payments through the school's Stripe account. Card
 * payments are optional and may not exist on the platform yet, so they are
 * shown as "coming soon" / "not connected", never as an error.
 */

type ConnectStatus = "not_connected" | "pending" | "connected" | "restricted";
export interface StripeStatus {
  status: ConnectStatus;
  chargesEnabled?: boolean;
  /** Older servers don't send it; treat as ready only when connected. */
  platformReady?: boolean;
}

export function useStripeStatus(schoolId: string) {
  return useQuery<StripeStatus | null>({
    queryKey: ["stripe-status", schoolId],
    queryFn: async () => {
      const res = await apiFetch(`/api/schools/${schoolId}/stripe/status`);
      if (!res.ok) return null;
      return res.json();
    },
    enabled: !!schoolId,
    retry: false,
  });
}

function cardState(s: StripeStatus | null | undefined): "connected" | "pending" | "restricted" | "not_connected" | "coming_soon" {
  if (!s) return "not_connected";
  if (s.status === "connected") return "connected";
  if (s.platformReady === false) return "coming_soon";
  return s.status;
}

const CARD_STYLE: Record<ReturnType<typeof cardState>, string> = {
  connected: "bg-success/10 text-success",
  pending: "bg-warning/10 text-warning",
  restricted: "bg-destructive/10 text-destructive",
  not_connected: "bg-muted text-muted-foreground",
  coming_soon: "bg-muted text-muted-foreground",
};

function cardLabel(state: ReturnType<typeof cardState>): string {
  return t(`accounting.payOptions.card.${state}`);
}

/** Compact "how families pay" strip for the Tuition page. */
export function PaymentOptionsSummary({ schoolId }: { schoolId: string }) {
  const zelle = useQuery<{ enabled: boolean; setUp: boolean } | null>({
    queryKey: ["zelle-settings-summary", schoolId],
    refetchOnMount: "always",
    queryFn: () => apiJson<{ enabled: boolean; setUp: boolean }>("/api/accounting/zelle/settings").catch(() => null),
    retry: false,
  });
  const instructions = useQuery<{ paymentInstructions: string } | null>({
    queryKey: ["payment-instructions-summary", schoolId],
    refetchOnMount: "always",
    queryFn: () => apiJson<{ paymentInstructions: string }>("/api/accounting/payment-instructions").catch(() => null),
    retry: false,
  });
  const stripe = useStripeStatus(schoolId);
  const zelleOn = !!(zelle.data?.enabled && zelle.data?.setUp);
  const hasInstructions = !!instructions.data?.paymentInstructions?.trim();
  const card = cardState(stripe.data);
  // Not answered (yet, or at all) is not "off": shown as —.
  const known = !!zelle.data && !!instructions.data && !!stripe.data;
  const unknown = "bg-muted text-muted-foreground";
  return (
    <Card data-testid="payment-options-summary">
      <CardContent className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">{t("accounting.payOptions.title")}</h2>
            <p className="text-xs text-muted-foreground">{t("accounting.payOptions.subtitle")}</p>
          </div>
          <Button size="sm" variant="outline" asChild>
            <Link href="/dashboard/admin/accounting?tab=settings">
              {t("accounting.payOptions.manage")} <ArrowRight className="h-3.5 w-3.5 ml-1" />
            </Link>
          </Button>
        </div>
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-sm">
          <Option icon={Smartphone} label={t("accounting.payOptions.zelle")} value={!zelle.data ? "—" : zelleOn ? t("accounting.payOptions.on") : t("accounting.payOptions.off")} tone={zelleOn ? "bg-success/10 text-success" : "bg-muted text-muted-foreground"} />
          <Option icon={Landmark} label={t("accounting.payOptions.instructions")} value={!instructions.data ? "—" : hasInstructions ? t("accounting.payOptions.set") : t("accounting.payOptions.notSet")} tone={hasInstructions ? "bg-success/10 text-success" : "bg-muted text-muted-foreground"} />
          <Option icon={CreditCard} label={t("accounting.payOptions.cardOptional")} value={stripe.data ? cardLabel(card) : "—"} tone={stripe.data ? CARD_STYLE[card] : unknown} />
        </ul>
        {known && !zelleOn && !hasInstructions && card !== "connected" && (
          <p className="text-xs text-warning" data-testid="no-payment-options">{t("accounting.payOptions.noneYet")}</p>
        )}
      </CardContent>
    </Card>
  );
}

function Option({ icon: Icon, label, value, tone }: { icon: typeof CreditCard; label: string; value: string; tone: string }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 min-w-0">
      <span className="flex min-w-[min(100%,7rem)] flex-1 items-center gap-2">
        <Icon className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">{label}</span>
      </span>
      <Badge variant="secondary" className={`${tone} shrink-0`}>{value}</Badge>
    </li>
  );
}

/** Accounting > Settings: card payments through the school's own Stripe account (optional). */
export function CardPaymentsCard({ schoolId }: { schoolId: string }) {
  const stripe = useStripeStatus(schoolId);
  const locked = useOwnerPowers(schoolId).locked("payouts");
  const [busy, setBusy] = useState(false);
  // Payout details wait for a confirmed email (api-server lib/emailGate.ts).
  const [needsEmail, setNeedsEmail] = useState(false);
  const state = cardState(stripe.data);

  const connect = async () => {
    setBusy(true);
    try {
      const data = await apiJson<{ url: string }>(`/api/schools/${schoolId}/stripe/connect`, { method: "POST" });
      window.location.href = data.url;
    } catch (err: any) {
      if (isEmailUnverified(err)) setNeedsEmail(true);
      else toast.error(err.message || t("accounting.payOptions.stripeSetupFailed"));
      setBusy(false);
    }
  };
  const openDashboard = async () => {
    setBusy(true);
    try {
      const data = await apiJson<{ url: string }>(`/api/schools/${schoolId}/stripe/dashboard-link`, { method: "POST" });
      window.open(data.url, "_blank", "noopener");
    } catch (err: any) {
      if (isEmailUnverified(err)) setNeedsEmail(true);
      else toast.error(err.message || t("accounting.payOptions.stripeDashboardFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-testid="card-payments">
      <CardContent className="p-4 flex flex-wrap items-center gap-4">
        <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
          <CreditCard className="h-5 w-5 text-primary" aria-hidden="true" />
        </div>
        <div className="flex-1 min-w-[200px]">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold">{t("accounting.payOptions.cardTitle")}</p>
            {/* Not answered (yet, or at all) is not "not connected". */}
            {stripe.data && <Badge variant="secondary" className={CARD_STYLE[state]} data-testid="card-status">{cardLabel(state)}</Badge>}
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            {state === "coming_soon" ? t("accounting.payOptions.cardComingSoon") : t("accounting.payOptions.cardExplain")}
          </p>
        </div>
        {state === "connected" ? (
          <Button size="sm" variant="outline" onClick={openDashboard} disabled={busy || locked}>
            {busy ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <ExternalLink className="h-3.5 w-3.5 mr-1.5" />}
            {t("accounting.payOptions.openDashboard")}
          </Button>
        ) : state !== "coming_soon" && stripe.data ? (
          <Button size="sm" variant="outline" onClick={connect} disabled={busy || !schoolId || locked}>
            {busy ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <CreditCard className="h-3.5 w-3.5 mr-1.5" />}
            {state === "pending" ? t("accounting.payOptions.finishConnecting") : t("accounting.payOptions.connectStripe")}
          </Button>
        ) : null}
        {!stripe.data && !stripe.isFetching && <LoadFailed onRetry={() => void stripe.refetch()} className="basis-full py-4" />}
        {locked && state !== "coming_soon" && <OwnerOnlyNote className="basis-full" />}
        {needsEmail && <ConfirmEmailNotice className="basis-full" />}
      </CardContent>
    </Card>
  );
}
