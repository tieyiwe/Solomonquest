import { useEffect, useState, useCallback } from "react";
import { Link } from "wouter";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/lib/supabase";
import { toast } from "sonner";
import { CheckCircle2, DollarSign, CreditCard, ExternalLink, Loader2, Receipt } from "lucide-react";
import { EmptyState } from "@/components/common/States";
import PageHeader from "@/components/layout/PageHeader";
import { HelpLink } from "@/help/components/HelpLink";
import { RecordPaymentDialog } from "@/components/accounting/RecordPaymentDialog";
import { Rich } from "@/components/accounting/Rich";
import { getLocale, t } from "@/i18n";
import { formatDate, formatMoneyCents } from "@/i18n/format";

async function apiFetch(path: string, options: RequestInit = {}) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session?.access_token}`,
      ...(options.headers ?? {}),
    },
  });
}

interface TuitionPlan {
  id: string;
  courseId: string | null;
  programId: string | null;
  amountCents: number;
  allowFullPayment: boolean;
  allowInstallments: boolean;
  installmentCount: number;
}

interface TuitionPayment {
  id: string;
  studentId: string;
  studentName: string;
  courseId: string | null;
  programId: string | null;
  amountCents: number;
  paymentMethod: "full" | "installments";
  installmentCount: number;
  status: "pending" | "partial" | "paid";
  createdAt: string;
}

const STATUS_STYLES: Record<string, string> = {
  paid: "bg-success/10 text-success hover:bg-success/20",
  partial: "bg-warning/10 text-warning hover:bg-warning/20",
  pending: "bg-muted text-muted-foreground hover:bg-muted",
};

function formatCents(cents: number) {
  if (getLocale() !== "en") return formatMoneyCents(cents, "usd");
  return `$${(cents / 100).toFixed(2)}`;
}

type ConnectStatus = "not_connected" | "pending" | "connected" | "restricted";

function connectStatusLabel(s: ConnectStatus): string {
  if (s === "pending") return t("accounting.tuition.pending");
  if (s === "connected") return t("accounting.tuition.connected");
  if (s === "restricted") return t("accounting.tuition.restricted");
  return t("accounting.tuition.notConnected");
}

function paymentStatusLabel(s: string): string {
  if (s === "pending") return t("accounting.tuition.statusPending");
  if (s === "partial") return t("accounting.tuition.statusPartial");
  if (s === "paid") return t("accounting.tuition.statusPaid");
  return s;
}

const CONNECT_STATUS_STYLE: Record<ConnectStatus, string> = {
  not_connected: "bg-muted text-muted-foreground",
  pending: "bg-warning/10 text-warning",
  connected: "bg-success/10 text-success",
  restricted: "bg-destructive/10 text-destructive",
};

export default function AdminTuition() {
  const { user } = useAuth();
  const schoolId = (user?.schoolId ?? (user as any)?.school_id) || "";
  const [plans, setPlans] = useState<TuitionPlan[] | null>(null);
  const [payments, setPayments] = useState<TuitionPayment[] | null>(null);
  const [recordFor, setRecordFor] = useState<TuitionPayment | null>(null);
  const [connectStatus, setConnectStatus] = useState<ConnectStatus | null>(null);
  const [connectLoading, setConnectLoading] = useState(false);

  const fetchAll = useCallback(async () => {
    try {
      const [plansRes, paymentsRes] = await Promise.all([
        apiFetch("/api/tuition-plans"),
        apiFetch("/api/tuition-payments"),
      ]);
      if (plansRes.ok) setPlans(await plansRes.json());
      if (paymentsRes.ok) setPayments(await paymentsRes.json());
      if (!plansRes.ok || !paymentsRes.ok) toast.error(t("accounting.tuition.loadFailed"));
    } catch {
      toast.error(t("accounting.tuition.loadFailed"));
    }
  }, []);

  const fetchConnectStatus = useCallback(async () => {
    if (!schoolId) return;
    try {
      const res = await apiFetch(`/api/schools/${schoolId}/stripe/status`);
      if (res.ok) {
        const data = await res.json();
        setConnectStatus(data.status);
      }
    } catch {
      // Non-fatal — the connect card just shows "Not connected" until this succeeds
    }
  }, [schoolId]);

  useEffect(() => {
    fetchAll();
    fetchConnectStatus();
  }, [fetchAll, fetchConnectStatus]);

  const handleConnectStripe = async () => {
    if (!schoolId) return;
    setConnectLoading(true);
    try {
      const res = await apiFetch(`/api/schools/${schoolId}/stripe/connect`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("accounting.tuition.stripeSetupFailed"));
      window.location.href = data.url;
    } catch (err: any) {
      toast.error(err.message || t("accounting.tuition.stripeSetupFailed"));
      setConnectLoading(false);
    }
  };

  const handleOpenDashboard = async () => {
    if (!schoolId) return;
    setConnectLoading(true);
    try {
      const res = await apiFetch(`/api/schools/${schoolId}/stripe/dashboard-link`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("accounting.tuition.stripeDashboardFailed"));
      window.open(data.url, "_blank");
    } catch (err: any) {
      toast.error(err.message || t("accounting.tuition.stripeDashboardFailed"));
    } finally {
      setConnectLoading(false);
    }
  };

  const totalCollected = (payments ?? [])
    .filter((p) => p.status === "paid")
    .reduce((sum, p) => sum + p.amountCents, 0);
  const totalOutstanding = (payments ?? [])
    .filter((p) => p.status !== "paid")
    .reduce((sum, p) => sum + p.amountCents, 0);

  return (
    <AdminLayout>
      <div className="space-y-6">
        <PageHeader
          icon={DollarSign}
          title={t("accounting.tuition.title")}
          actions={<HelpLink slug="admin-stripe-connect" label={t("accounting.tuition.help")} />}
          description={
            <>
              {t("accounting.tuition.intro")}{" "}
              {connectStatus === "connected"
                ? t("accounting.tuition.introConnected")
                : t("accounting.tuition.introNotConnected")}
            </>
          }
        />

        <Card>
          <CardContent className="p-4 flex flex-wrap items-center gap-4">
            <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
              <CreditCard className="h-5 w-5 text-primary" />
            </div>
            <div className="flex-1 min-w-[200px]">
              <div className="flex items-center gap-2">
                <p className="text-sm font-semibold">{t("accounting.tuition.onlinePayments")}</p>
                {connectStatus && (
                  <Badge className={CONNECT_STATUS_STYLE[connectStatus]} variant="secondary">
                    {connectStatusLabel(connectStatus)}
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                {t("accounting.tuition.stripeExplain")}
              </p>
            </div>
            {connectStatus === "connected" ? (
              <Button size="sm" variant="outline" onClick={handleOpenDashboard} disabled={connectLoading}>
                {connectLoading ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <ExternalLink className="h-3.5 w-3.5 mr-1.5" />}
                {t("accounting.tuition.openDashboard")}
              </Button>
            ) : (
              <Button size="sm" onClick={handleConnectStripe} disabled={connectLoading || !schoolId}>
                {connectLoading ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <CreditCard className="h-3.5 w-3.5 mr-1.5" />}
                {connectStatus === "pending" ? t("accounting.tuition.finishConnecting") : t("accounting.tuition.connectStripe")}
              </Button>
            )}
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{t("accounting.tuition.plansSet")}</p>
              <p className="sq-numeral text-[2.2rem] mt-1">{plans === null ? <Skeleton className="h-8 w-12" /> : plans.length}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{t("accounting.tuition.collected")}</p>
              <p className="sq-numeral text-[2.2rem] mt-1 text-success">
                {payments === null ? <Skeleton className="h-8 w-20" /> : formatCents(totalCollected)}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{t("accounting.tuition.outstanding")}</p>
              <p className="sq-numeral text-[2.2rem] mt-1 text-warning">
                {payments === null ? <Skeleton className="h-8 w-20" /> : formatCents(totalOutstanding)}
              </p>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardContent className="p-0">
            <div className="px-4 py-3 border-b">
              <h2 className="font-semibold text-sm">{t("accounting.tuition.plans")}</h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                <Rich
                  text={t("accounting.tuition.plansHint")}
                  tags={{ link: (s) => <Link href="/dashboard/admin/courses"><a className="text-primary hover:underline">{s}</a></Link> }}
                />
              </p>
            </div>
            {plans === null ? (
              <div className="p-4 space-y-2">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
              </div>
            ) : plans.length === 0 ? (
              <EmptyState compact icon={DollarSign} title={t("accounting.tuition.noPlansTitle")} description={t("accounting.tuition.noPlansDesc")} className="m-4" />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("accounting.tuition.scope")}</TableHead>
                    <TableHead className="text-right">{t("accounting.tuition.amount")}</TableHead>
                    <TableHead>{t("accounting.tuition.paymentOptions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {plans.map((plan) => (
                    <TableRow key={plan.id}>
                      <TableCell className="text-xs font-mono text-muted-foreground">
                        {plan.courseId
                          ? t("accounting.tuition.coursePrefix", { id: plan.courseId.slice(0, 8) })
                          : t("accounting.tuition.programPrefix", { id: plan.programId?.slice(0, 8) })}
                      </TableCell>
                      <TableCell className="font-medium text-right tabular-nums">{formatCents(plan.amountCents)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {[
                          plan.allowFullPayment && t("accounting.tuition.fullPayment"),
                          plan.allowInstallments && t("accounting.tuition.installments", { count: plan.installmentCount }),
                        ]
                          .filter(Boolean)
                          .join(", ")}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-0">
            <div className="px-4 py-3 border-b">
              <h2 className="font-semibold text-sm">{t("accounting.tuition.payments")}</h2>
            </div>
            {payments === null ? (
              <div className="p-4 space-y-2">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
              </div>
            ) : payments.length === 0 ? (
              <EmptyState compact icon={Receipt} title={t("accounting.tuition.noPaymentsTitle")} description={t("accounting.tuition.noPaymentsDesc")} className="m-4" />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("accounting.tuition.student")}</TableHead>
                    <TableHead className="text-right">{t("accounting.tuition.amount")}</TableHead>
                    <TableHead>{t("accounting.tuition.method")}</TableHead>
                    <TableHead>{t("accounting.tuition.status")}</TableHead>
                    <TableHead>{t("accounting.tuition.started")}</TableHead>
                    <TableHead>{t("accounting.tuition.actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {payments.map((payment) => (
                    <TableRow key={payment.id}>
                      <TableCell className="font-medium">{payment.studentName}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatCents(payment.amountCents)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground capitalize">
                        {payment.paymentMethod === "installments"
                          ? t("accounting.tuition.installments", { count: payment.installmentCount })
                          : t("accounting.tuition.fullPayment")}
                      </TableCell>
                      <TableCell>
                        <Badge className={STATUS_STYLES[payment.status] ?? ""} variant="secondary">
                          {paymentStatusLabel(payment.status)}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDate(payment.createdAt)}
                      </TableCell>
                      <TableCell>
                        {payment.status !== "paid" ? (
                          <Button size="sm" variant="outline" onClick={() => setRecordFor(payment)}>
                            <DollarSign className="h-3.5 w-3.5 mr-1" />
                            {t("accounting.tuition.recordPayment")}
                          </Button>
                        ) : (
                          <span className="text-xs text-success flex items-center gap-1">
                            <CheckCircle2 className="h-3.5 w-3.5" /> {t("accounting.tuition.paid")}
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
      <RecordPaymentDialog
        open={!!recordFor}
        onOpenChange={(o) => !o && setRecordFor(null)}
        studentId={recordFor?.studentId ?? null}
        studentName={recordFor?.studentName}
        initialPaymentId={recordFor?.id ?? null}
        onRecorded={() => fetchAll()}
      />
    </AdminLayout>
  );
}
