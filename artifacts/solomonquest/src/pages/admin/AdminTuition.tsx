import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ArrowRight, DollarSign, FileText, Receipt, Search, Wallet } from "lucide-react";
import { EmptyState } from "@/components/common/States";
import PageHeader from "@/components/layout/PageHeader";
import { AdmissionPaymentSettings } from "@/components/admissions/AdmissionPaymentSettings";
import { HelpLink } from "@/help/components/HelpLink";
import { RecordPaymentDialog } from "@/components/accounting/RecordPaymentDialog";
import { FeesSetup, pricingKey } from "@/components/accounting/FeesSetup";
import { PaymentOptionsSummary } from "@/components/accounting/PaymentOptions";
import { apiJson, day, money } from "@/components/accounting/shared";
import { t } from "@/i18n";

/**
 * Admin > Tuition: set up what students owe (program / stand-alone course
 * tuition, the registration fee) and see every student's charges. Money in
 * and out (balances, recording payments, receipts, Zelle, expenses, payment
 * settings) lives in Accounting; the figures here come from the same tuition
 * ledger, so a charge's status always matches Accounting and the student's
 * own statement.
 */

/** GET /tuition-payments (routes/tuition.ts): one charge, with ledger figures. */
interface Charge {
  id: string;
  studentId: string;
  studentName: string;
  courseId: string | null;
  programId: string | null;
  amountCents: number;
  currency?: string;
  paymentMethod: "full" | "installments" | "flexible";
  installmentCount: number;
  status: "pending" | "partial" | "paid" | "failed";
  createdAt: string;
  chargeKind?: "tuition" | "registration";
  planLabel?: string | null;
  billedCents?: number;
  paidCents?: number;
  remainingCents?: number;
  overdue?: boolean;
  nextDueDate?: string | null;
}

const STATUS_STYLE: Record<string, string> = {
  paid: "bg-success/10 text-success",
  partial: "bg-warning/10 text-warning",
  pending: "bg-muted text-foreground",
  overdue: "bg-destructive/10 text-destructive",
  failed: "bg-muted text-muted-foreground",
};

function statusOf(c: Charge): string {
  if (c.status !== "paid" && c.status !== "failed" && c.overdue) return "overdue";
  return c.status;
}

function chargeName(c: Charge): string {
  if (c.chargeKind === "registration") return t("accounting.registrationFee");
  if (!c.planLabel || c.planLabel === "Tuition") return t("accounting.tuitionCharge");
  return c.planLabel;
}

const STATUSES = ["all", "outstanding", "overdue", "paid"] as const;

export default function AdminTuition() {
  const { user } = useAuth();
  const schoolId = (user?.schoolId ?? (user as any)?.school_id) || "";
  const queryClient = useQueryClient();
  const [recordFor, setRecordFor] = useState<Charge | null>(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<(typeof STATUSES)[number]>("all");

  const chargesKey = ["tuition-charges", schoolId];
  const { data: charges, isError } = useQuery<Charge[]>({
    queryKey: chargesKey,
    queryFn: () => apiJson<Charge[]>("/api/tuition-payments"),
    enabled: !!schoolId,
    staleTime: 0,
  });

  const list = (charges ?? []).filter((c) => c.status !== "failed");
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return list.filter((c) => {
      if (needle && !`${c.studentName} ${chargeName(c)}`.toLowerCase().includes(needle)) return false;
      const s = statusOf(c);
      if (filter === "outstanding") return s !== "paid";
      if (filter === "overdue") return s === "overdue";
      if (filter === "paid") return s === "paid";
      return true;
    });
  }, [list, q, filter]); // eslint-disable-line react-hooks/exhaustive-deps

  // Totals per currency, from the ledger figures.
  const totals = useMemo(() => {
    const m = new Map<string, { billed: number; paid: number; remaining: number }>();
    for (const c of list) {
      const cur = (c.currency || "usd").toLowerCase();
      const v = m.get(cur) ?? { billed: 0, paid: 0, remaining: 0 };
      v.billed += c.billedCents ?? c.amountCents;
      v.paid += c.paidCents ?? 0;
      v.remaining += c.remainingCents ?? 0;
      m.set(cur, v);
    }
    return Array.from(m.entries());
  }, [charges]); // eslint-disable-line react-hooks/exhaustive-deps

  const afterRecord = () => {
    queryClient.invalidateQueries({ queryKey: chargesKey });
    queryClient.invalidateQueries({ queryKey: pricingKey(schoolId) });
  };

  const statementHref = (studentId: string) => `/dashboard/admin/accounting?tab=students&student=${encodeURIComponent(studentId)}`;

  return (
    <AdminLayout>
      <div className="space-y-6">
        <PageHeader
          icon={DollarSign}
          title={t("accounting.tuition.title")}
          description={t("accounting.tuition.intro")}
          actions={
            <div className="flex flex-wrap gap-2">
              <HelpLink slug="admin-tuition-plans" label={t("accounting.tuition.help")} />
              <Button size="sm" variant="outline" asChild>
                <Link href="/dashboard/admin/accounting">
                  <Wallet className="h-4 w-4 mr-1.5" />
                  {t("accounting.tuition.openAccounting")}
                </Link>
              </Button>
            </div>
          }
        />

        <PaymentOptionsSummary schoolId={schoolId} />

        <section className="space-y-3" aria-labelledby="fees-heading">
          <div>
            <h2 id="fees-heading" className="text-base font-semibold">{t("accounting.tuition.setupTitle")}</h2>
            <p className="text-sm text-muted-foreground">{t("accounting.tuition.setupHint")}</p>
          </div>
          {schoolId && <FeesSetup schoolId={schoolId} />}
        </section>

        <section className="space-y-3 scroll-mt-24" aria-labelledby="admission-payments">
          <div>
            <h2 id="admission-payments" className="flex items-center gap-1 text-base font-semibold scroll-mt-24">{t("admissionPayments.settings.title")}<HelpLink slug="admin-admission-payments" /></h2>
            <p className="text-sm text-muted-foreground">{t("admissionPayments.settings.desc")}</p>
          </div>
          <AdmissionPaymentSettings />
        </section>

        <section className="space-y-3" aria-labelledby="charges-heading">
          <div>
            <h2 id="charges-heading" className="text-base font-semibold">{t("accounting.tuition.chargesTitle")}</h2>
            <p className="text-sm text-muted-foreground">{t("accounting.tuition.chargesHint")}</p>
          </div>

          {charges === undefined && !isError ? (
            <Skeleton className="h-24 w-full" />
          ) : (
            totals.length > 0 && (
              <div className="space-y-2" data-testid="charge-totals">
                {totals.map(([cur, v]) => (
                  <div key={cur} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <Tile label={t("accounting.tuition.billed")} value={money(v.billed, cur)} />
                    <Tile label={t("accounting.tuition.collected")} value={money(v.paid, cur)} tone="text-success" />
                    <Tile label={t("accounting.tuition.outstanding")} value={money(v.remaining, cur)} tone={v.remaining > 0 ? "text-warning" : undefined} />
                  </div>
                ))}
              </div>
            )
          )}

          <Card>
            <CardContent className="p-0">
              <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b">
                <div className="relative flex-1 min-w-[180px]">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("accounting.tuition.search")} aria-label={t("accounting.tuition.search")} className="pl-8 h-9" />
                </div>
                <div className="flex flex-wrap gap-1" role="tablist" aria-label={t("accounting.tuition.status")}>
                  {STATUSES.map((s) => (
                    <Button key={s} size="sm" variant={filter === s ? "default" : "outline"} className="h-8" role="tab" aria-selected={filter === s} onClick={() => setFilter(s)}>
                      {t(`accounting.tuition.filter.${s}`)}
                    </Button>
                  ))}
                </div>
              </div>

              {isError && !charges ? (
                <p className="p-6 text-center text-sm text-muted-foreground">{t("accounting.tuition.loadFailed")}</p>
              ) : charges === undefined ? (
                <div className="p-4 space-y-2">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : list.length === 0 ? (
                <EmptyState compact icon={Receipt} title={t("accounting.tuition.noPaymentsTitle")} description={t("accounting.tuition.noPaymentsDesc")} className="m-4" />
              ) : shown.length === 0 ? (
                <p className="p-6 text-center text-sm text-muted-foreground">{t("accounting.tuition.noMatches")}</p>
              ) : (
                <>
                  <div className="hidden md:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t("accounting.tuition.student")}</TableHead>
                          <TableHead>{t("accounting.tuition.charge")}</TableHead>
                          <TableHead className="text-right">{t("accounting.tuition.billed")}</TableHead>
                          <TableHead className="text-right">{t("accounting.tuition.paid")}</TableHead>
                          <TableHead className="text-right">{t("accounting.tuition.remaining")}</TableHead>
                          <TableHead>{t("accounting.tuition.status")}</TableHead>
                          <TableHead>{t("accounting.tuition.actions")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {shown.map((c) => {
                          const s = statusOf(c);
                          const cur = c.currency || "usd";
                          return (
                            <TableRow key={c.id} data-testid="charge-row" data-status={s}>
                              <TableCell className="font-medium">{c.studentName}</TableCell>
                              <TableCell className="text-sm">
                                {chargeName(c)}
                                {c.paymentMethod === "installments" && c.installmentCount > 1 && (
                                  <span className="block text-xs text-muted-foreground">{t("accounting.tuition.installments", { count: c.installmentCount })}</span>
                                )}
                                {c.paymentMethod === "flexible" && (
                                  <span className="block text-xs text-muted-foreground" data-testid="charge-flexible">{t("accounting.tuition.flexible")}</span>
                                )}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">{money(c.billedCents ?? c.amountCents, cur)}</TableCell>
                              <TableCell className="text-right tabular-nums">{money(c.paidCents ?? 0, cur)}</TableCell>
                              <TableCell className="text-right tabular-nums font-medium">{money(c.remainingCents ?? 0, cur)}</TableCell>
                              <TableCell>
                                <Badge variant="secondary" className={STATUS_STYLE[s]}>{t(`accounting.tuition.st.${s}`)}</Badge>
                                {c.nextDueDate && s !== "paid" && (
                                  <span className={`block pt-1 text-xs ${s === "overdue" ? "text-destructive" : "text-muted-foreground"}`}>{t("accounting.tuition.nextDueOn", { date: day(c.nextDueDate) })}</span>
                                )}
                              </TableCell>
                              <TableCell>
                                <ChargeActions c={c} onRecord={() => setRecordFor(c)} statementHref={statementHref(c.studentId)} />
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                  <ul className="md:hidden divide-y" data-testid="charge-cards">
                    {shown.map((c) => {
                      const s = statusOf(c);
                      const cur = c.currency || "usd";
                      return (
                        <li key={c.id} className="p-4 space-y-2" data-testid="charge-card">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-[min(100%,8rem)] flex-1">
                              <p className="font-medium break-words">{c.studentName}</p>
                              <p className="text-xs text-muted-foreground break-words">{chargeName(c)}</p>
                            </div>
                            <Badge variant="secondary" className={`${STATUS_STYLE[s]} shrink-0`}>{t(`accounting.tuition.st.${s}`)}</Badge>
                          </div>
                          <dl className="grid grid-cols-[repeat(auto-fit,minmax(5.5rem,1fr))] gap-2 text-xs">
                            <div><dt className="text-muted-foreground">{t("accounting.tuition.billed")}</dt><dd className="tabular-nums">{money(c.billedCents ?? c.amountCents, cur)}</dd></div>
                            <div><dt className="text-muted-foreground">{t("accounting.tuition.paid")}</dt><dd className="tabular-nums">{money(c.paidCents ?? 0, cur)}</dd></div>
                            <div><dt className="text-muted-foreground">{t("accounting.tuition.remaining")}</dt><dd className="tabular-nums font-medium">{money(c.remainingCents ?? 0, cur)}</dd></div>
                          </dl>
                          {c.nextDueDate && s !== "paid" && (
                            <p className={`text-xs ${s === "overdue" ? "text-destructive" : "text-muted-foreground"}`}>{t("accounting.tuition.nextDueOn", { date: day(c.nextDueDate) })}</p>
                          )}
                          <ChargeActions c={c} onRecord={() => setRecordFor(c)} statementHref={statementHref(c.studentId)} />
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </CardContent>
          </Card>
        </section>
      </div>
      <RecordPaymentDialog
        open={!!recordFor}
        onOpenChange={(o) => !o && setRecordFor(null)}
        studentId={recordFor?.studentId ?? null}
        studentName={recordFor?.studentName}
        initialPaymentId={recordFor?.id ?? null}
        onRecorded={afterRecord}
      />
    </AdminLayout>
  );
}

function ChargeActions({ c, onRecord, statementHref }: { c: Charge; onRecord: () => void; statementHref: string }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {(c.remainingCents ?? (c.status === "paid" ? 0 : 1)) > 0 && (
        <Button size="sm" variant="outline" className="h-8" onClick={onRecord} data-testid="charge-record">
          <DollarSign className="h-3.5 w-3.5 mr-1" />
          {t("accounting.tuition.recordPayment")}
        </Button>
      )}
      <Button size="sm" variant="ghost" className="h-8" asChild>
        <Link href={statementHref}>
          <FileText className="h-3.5 w-3.5 mr-1" />
          {t("accounting.tuition.statement")}
          <ArrowRight className="h-3 w-3 ml-1" />
        </Link>
      </Button>
    </div>
  );
}

function Tile({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={`sq-numeral text-[1.8rem] mt-1 tabular-nums ${tone ?? ""}`}>{value}</p>
      </CardContent>
    </Card>
  );
}
