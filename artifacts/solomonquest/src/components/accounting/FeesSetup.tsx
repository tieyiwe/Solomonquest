import { useEffect, useState } from "react";
import { installmentProblem, paymentCodeMessage } from "@/lib/paymentErrors";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { BookOpen, GraduationCap, Info, Loader2, Pencil, Ticket } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/common/States";
import { CURRENCIES } from "@/lib/admissions";
import { apiJson, day, money, toCents } from "./shared";
import { InstallmentChoice, installmentFields, MAX_INSTALLMENTS, type InstallmentMode } from "./InstallmentChoice";
import { t } from "@/i18n";

/** Card payments can't be below 0.50 (Stripe): a fee is 0 or at least this (the API refuses less too). */
const MIN_FEE_CENTS = 50;

/**
 * Admin > Tuition: what each program and stand-alone course costs, and the
 * one-time registration fee. Mirrors GET /tuition/pricing
 * (api-server/src/routes/tuition-pricing.ts); plans save through
 * POST /tuition-plans, registration fees through PUT /tuition/registration-fee.
 */

export interface PricePlan {
  id: string;
  amountCents: number;
  currency: string;
  allowFullPayment: boolean;
  allowInstallments: boolean;
  installmentCount: number;
  /** "flexible": any amount, any time (older servers don't send it: fixed). */
  installmentMode?: InstallmentMode;
  balanceDueDate?: string | null;
  pricingNote: string | null;
}
interface Fee {
  amountCents: number;
  currency: string;
}
interface PricedProgram {
  id: string;
  name: string;
  isActive: boolean;
  courseCount: number;
  plan: PricePlan | null;
  registrationFee: Fee | null;
  studentsBilled: number;
}
interface PricedCourse {
  id: string;
  title: string;
  isPublished: boolean;
  plan: PricePlan | null;
  registrationFee: Fee | null;
  studentsBilled: number;
}
export interface PricingResponse {
  currency: string;
  registrationAvailable: boolean;
  registrationDefault: Fee | null;
  applicationFee: { enabled: boolean; amountCents: number; currency: string } | null;
  programs: PricedProgram[];
  courses: PricedCourse[];
  programCoursePrices: { id: string; title: string; programId: string; plan: PricePlan }[];
}

type Row = { kind: "program"; item: PricedProgram } | { kind: "course"; item: PricedCourse };

export const pricingKey = (schoolId: string) => ["tuition-pricing", schoolId];

function planSummary(plan: PricePlan | null): { price: string; terms: string } {
  if (!plan || plan.amountCents <= 0) return { price: t("accounting.fees.free"), terms: "" };
  if (plan.allowInstallments && plan.installmentMode === "flexible") {
    return {
      price: money(plan.amountCents, plan.currency),
      terms: plan.balanceDueDate ? t("accounting.fees.flexibleTermsDue", { date: day(plan.balanceDueDate) }) : t("accounting.fees.flexibleTerms"),
    };
  }
  const terms = [
    plan.allowFullPayment ? t("accounting.fees.fullPayment") : null,
    plan.allowInstallments ? t("accounting.fees.installmentsN", { count: plan.installmentCount }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return { price: money(plan.amountCents, plan.currency), terms };
}

function feeText(fee: Fee | null, def: Fee | null): { text: string; isDefault: boolean } {
  if (fee) return { text: fee.amountCents > 0 ? money(fee.amountCents, fee.currency) : t("accounting.fees.none"), isDefault: false };
  if (def && def.amountCents > 0) return { text: t("accounting.fees.schoolDefaultAmount", { amount: money(def.amountCents, def.currency) }), isDefault: true };
  return { text: t("accounting.fees.none"), isDefault: true };
}

export function FeesSetup({ schoolId }: { schoolId: string }) {
  const queryClient = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery<PricingResponse>({
    queryKey: pricingKey(schoolId),
    queryFn: () => apiJson<PricingResponse>("/api/tuition/pricing"),
    staleTime: 0,
  });
  const [editing, setEditing] = useState<Row | null>(null);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: pricingKey(schoolId) });
  };

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }
  if (isError || !data) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-sm text-muted-foreground space-y-3">
          <p>{t("accounting.fees.loadFailed")}</p>
          <Button size="sm" variant="outline" onClick={() => refetch()}>{t("accounting.fees.retry")}</Button>
        </CardContent>
      </Card>
    );
  }

  const rows: Row[] = [
    ...data.programs.map((p) => ({ kind: "program" as const, item: p })),
    ...data.courses.map((c) => ({ kind: "course" as const, item: c })),
  ];

  return (
    <div className="space-y-4" data-testid="fees-setup">
      <RegistrationDefaultCard data={data} onSaved={refresh} />

      <Card>
        <CardContent className="p-0">
          <div className="px-4 py-3 border-b">
            <h2 className="font-semibold text-sm">{t("accounting.fees.tableTitle")}</h2>
            <p className="text-xs text-muted-foreground mt-0.5">{t("accounting.fees.tableHint")}</p>
          </div>
          {rows.length === 0 ? (
            <EmptyState
              compact
              icon={GraduationCap}
              title={t("accounting.fees.emptyTitle")}
              description={t("accounting.fees.emptyDesc")}
              className="m-4"
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button size="sm" variant="outline" asChild><Link href="/dashboard/admin/programs">{t("accounting.fees.goPrograms")}</Link></Button>
                  <Button size="sm" variant="outline" asChild><Link href="/dashboard/admin/courses">{t("accounting.fees.goCourses")}</Link></Button>
                </div>
              }
            />
          ) : (
            <>
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("accounting.fees.colName")}</TableHead>
                      <TableHead>{t("accounting.fees.colTuition")}</TableHead>
                      <TableHead>{t("accounting.fees.colRegistration")}</TableHead>
                      <TableHead className="text-right">{t("accounting.fees.colBilled")}</TableHead>
                      <TableHead className="w-[1%]"><span className="sr-only">{t("accounting.fees.edit")}</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((r) => {
                      const plan = planSummary(r.item.plan);
                      const fee = feeText(r.item.registrationFee, data.registrationDefault);
                      return (
                        <TableRow key={`${r.kind}-${r.item.id}`} data-testid="price-row" data-kind={r.kind}>
                          <TableCell>
                            <NameCell row={r} />
                          </TableCell>
                          <TableCell>
                            <p className="font-medium tabular-nums">{plan.price}</p>
                            {plan.terms && <p className="text-xs text-muted-foreground">{plan.terms}</p>}
                          </TableCell>
                          <TableCell className={fee.isDefault ? "text-muted-foreground text-sm" : "text-sm"}>{data.registrationAvailable ? fee.text : "—"}</TableCell>
                          <TableCell className="text-right tabular-nums text-sm">{r.item.studentsBilled}</TableCell>
                          <TableCell>
                            <Button size="sm" variant="outline" onClick={() => setEditing(r)} data-testid="price-edit">
                              <Pencil className="h-3.5 w-3.5 mr-1" />
                              {r.item.plan && r.item.plan.amountCents > 0 ? t("accounting.fees.edit") : t("accounting.fees.setPrice")}
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              <ul className="md:hidden divide-y" data-testid="price-cards">
                {rows.map((r) => {
                  const plan = planSummary(r.item.plan);
                  const fee = feeText(r.item.registrationFee, data.registrationDefault);
                  return (
                    <li key={`${r.kind}-${r.item.id}`} className="p-4 space-y-2" data-testid="price-card">
                      <div className="flex items-start justify-between gap-3">
                        <NameCell row={r} />
                        <Button size="sm" variant="outline" className="shrink-0" onClick={() => setEditing(r)}>
                          <Pencil className="h-3.5 w-3.5 mr-1" />
                          {r.item.plan && r.item.plan.amountCents > 0 ? t("accounting.fees.edit") : t("accounting.fees.setPrice")}
                        </Button>
                      </div>
                      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                        <dt className="text-muted-foreground">{t("accounting.fees.colTuition")}</dt>
                        <dd className="text-right min-w-0">
                          <span className="font-medium tabular-nums">{plan.price}</span>
                          {plan.terms && <span className="block text-xs text-muted-foreground">{plan.terms}</span>}
                        </dd>
                        {data.registrationAvailable && (
                          <>
                            <dt className="text-muted-foreground">{t("accounting.fees.colRegistration")}</dt>
                            <dd className="text-right min-w-0 break-words">{fee.text}</dd>
                          </>
                        )}
                        <dt className="text-muted-foreground">{t("accounting.fees.colBilled")}</dt>
                        <dd className="text-right tabular-nums">{r.item.studentsBilled}</dd>
                      </dl>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {data.programCoursePrices.length > 0 && (
            <div className="border-t px-4 py-3 text-xs text-muted-foreground flex gap-2" data-testid="program-course-prices">
              <Info className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <p>
                {t("accounting.fees.programCoursePrices", { count: data.programCoursePrices.length })}{" "}
                <span className="text-foreground">{data.programCoursePrices.map((c) => c.title).join(", ")}</span>
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {editing && (
        <PriceDialog
          row={editing}
          data={data}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function NameCell({ row }: { row: Row }) {
  const isProgram = row.kind === "program";
  const name = isProgram ? (row.item as PricedProgram).name : (row.item as PricedCourse).title;
  const inactive = isProgram ? !(row.item as PricedProgram).isActive : !(row.item as PricedCourse).isPublished;
  return (
    <div className="min-w-0">
      <p className="font-medium break-words flex items-center gap-1.5">
        {isProgram ? <GraduationCap className="h-4 w-4 text-primary shrink-0" aria-hidden="true" /> : <BookOpen className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />}
        <span className="min-w-0">{name}</span>
      </p>
      <p className="text-xs text-muted-foreground flex flex-wrap items-center gap-1.5 mt-0.5">
        <span>
          {isProgram
            ? t("accounting.fees.programWithCourses", { count: (row.item as PricedProgram).courseCount })
            : t("accounting.fees.standaloneCourse")}
        </span>
        {inactive && <Badge variant="outline" className="text-[10px] py-0">{isProgram ? t("accounting.fees.inactive") : t("accounting.fees.unpublished")}</Badge>}
      </p>
    </div>
  );
}

function CurrencySelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <select id={id} className="h-10 w-full rounded-md border border-input bg-background px-2 text-sm" value={value} onChange={(e) => onChange(e.target.value)}>
      {CURRENCIES.map((c) => (
        <option key={c} value={c}>{c.toUpperCase()}</option>
      ))}
    </select>
  );
}

function RegistrationDefaultCard({ data, onSaved }: { data: PricingResponse; onSaved: () => void }) {
  const def = data.registrationDefault;
  const [amount, setAmount] = useState(def && def.amountCents > 0 ? (def.amountCents / 100).toFixed(2) : "");
  const [currency, setCurrency] = useState(def?.currency ?? data.currency);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setAmount(def && def.amountCents > 0 ? (def.amountCents / 100).toFixed(2) : "");
    setCurrency(def?.currency ?? data.currency);
  }, [def?.amountCents, def?.currency, data.currency]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    const cents = amount.trim() === "" ? 0 : toCents(amount);
    if (cents === null) {
      toast.error(t("accounting.fees.badAmount"));
      return;
    }
    // A card payment can't be less than 0.50 (Stripe): 0 (no fee) or at least 0.50.
    if (cents > 0 && cents < MIN_FEE_CENTS) {
      toast.error(t("accounting.fees.feeMinimum"));
      return;
    }
    setSaving(true);
    try {
      await apiJson("/api/tuition/registration-fee", { method: "PUT", body: JSON.stringify({ scope: "school", amountCents: cents, currency }) });
      toast.success(cents > 0 ? t("accounting.fees.registrationSaved") : t("accounting.fees.registrationOff"));
      onSaved();
    } catch (e: any) {
      toast.error(paymentCodeMessage((e?.body as { code?: string } | undefined)?.code, currency) ?? (e.message || t("accounting.fees.saveFailed")));
    } finally {
      setSaving(false);
    }
  };

  const app = data.applicationFee;
  return (
    <Card data-testid="registration-fee-card">
      <CardContent className="p-4 space-y-3">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
            <Ticket className="h-5 w-5 text-primary" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">{t("accounting.fees.registrationTitle")}</h2>
            <p className="text-xs text-muted-foreground mt-0.5">{t("accounting.fees.registrationExplain")}</p>
            <p className="text-xs text-muted-foreground mt-1">
              {app?.enabled
                ? t("accounting.fees.applicationFeeOn", { amount: money(app.amountCents, app.currency) })
                : t("accounting.fees.applicationFeeOff")}{" "}
              <Link href="/dashboard/admin/admissions/settings" className="text-primary hover:underline">{t("accounting.fees.applicationFeeLink")}</Link>
            </p>
          </div>
        </div>
        {!data.registrationAvailable ? (
          <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs" data-testid="registration-unavailable">{t("accounting.fees.registrationMigration")}</p>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1.5 w-[160px] max-w-full">
              <Label htmlFor="fees-reg-amount">{t("accounting.fees.amount")}</Label>
              <Input id="fees-reg-amount" type="number" inputMode="decimal" min="0" step="0.01" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
            <div className="space-y-1.5 w-[100px]">
              <Label htmlFor="fees-reg-currency">{t("accounting.fees.currency")}</Label>
              <CurrencySelect id="fees-reg-currency" value={currency} onChange={setCurrency} />
            </div>
            <Button onClick={save} disabled={saving} data-testid="registration-save">
              {saving && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
              {t("accounting.fees.save")}
            </Button>
            <p className="basis-full text-xs text-muted-foreground">{t("accounting.fees.registrationZero")}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function PriceDialog({ row, data, onClose, onSaved }: { row: Row; data: PricingResponse; onClose: () => void; onSaved: () => void }) {
  const plan = row.item.plan;
  const name = row.kind === "program" ? (row.item as PricedProgram).name : (row.item as PricedCourse).title;
  const [paid, setPaid] = useState(!!plan && plan.amountCents > 0);
  const [amount, setAmount] = useState(plan && plan.amountCents > 0 ? (plan.amountCents / 100).toFixed(2) : "");
  const [currency, setCurrency] = useState(plan?.currency ?? data.currency);
  const [allowFull, setAllowFull] = useState(plan ? plan.allowFullPayment : true);
  const [allowInst, setAllowInst] = useState(plan ? plan.allowInstallments : false);
  const [instCount, setInstCount] = useState(String(Math.max(2, plan?.installmentCount ?? 2)));
  const [instMode, setInstMode] = useState<InstallmentMode>(plan?.installmentMode === "flexible" ? "flexible" : "fixed");
  const [dueDate, setDueDate] = useState(plan?.balanceDueDate ?? "");
  // Flexible includes paying it all at once.
  const flexible = allowInst && instMode === "flexible";
  const [note, setNote] = useState(plan?.pricingNote ?? "");
  const own = row.item.registrationFee;
  const [regMode, setRegMode] = useState<"default" | "custom">(own ? "custom" : "default");
  const [regAmount, setRegAmount] = useState(own ? (own.amountCents / 100).toFixed(2) : "");
  const [regCurrency, setRegCurrency] = useState(own?.currency ?? data.registrationDefault?.currency ?? data.currency);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    let cents = 0;
    if (paid) {
      const c = toCents(amount);
      if (c === null || c <= 0) {
        toast.error(t("accounting.fees.priceAboveZero"));
        return;
      }
      if (!allowFull && !allowInst) {
        toast.error(t("accounting.fees.enableOption"));
        return;
      }
      if (!flexible && allowInst && parseInt(instCount, 10) > MAX_INSTALLMENTS) {
        toast.error(t("accounting.fees.badInstallmentCount", { max: MAX_INSTALLMENTS }));
        return;
      }
      const small = installmentProblem(c, { flexible, allowInstallments: allowInst, count: instCount, currency });
      if (small) {
        toast.error(small);
        return;
      }
      cents = c;
    }
    let regCents: number | null = null;
    if (data.registrationAvailable && regMode === "custom") {
      regCents = regAmount.trim() === "" ? 0 : toCents(regAmount);
      if (regCents === null) {
        toast.error(t("accounting.fees.badAmount"));
        return;
      }
      if (regCents > 0 && regCents < MIN_FEE_CENTS) {
        toast.error(t("accounting.fees.feeMinimum"));
        return;
      }
    }
    setSaving(true);
    try {
      const scope = row.kind === "program" ? { programId: row.item.id } : { courseId: row.item.id };
      // Free = amount 0 on an existing plan (never a delete), nothing if there is no plan.
      if (paid || plan) {
        await apiJson("/api/tuition-plans", {
          method: "POST",
          body: JSON.stringify(
            paid
              ? { ...scope, amountCents: cents, currency, pricingNote: note.trim() || null, allowFullPayment: allowFull || flexible, allowInstallments: allowInst, ...installmentFields(allowInst, instMode, instCount, dueDate) }
              : { ...scope, amountCents: 0, currency, pricingNote: null, allowFullPayment: true, allowInstallments: false, installmentCount: 1, installmentMode: "fixed", balanceDueDate: null }
          ),
        });
      }
      if (data.registrationAvailable && (regMode === "custom" || own)) {
        await apiJson("/api/tuition/registration-fee", {
          method: "PUT",
          body: JSON.stringify({ scope: row.kind, id: row.item.id, amountCents: regMode === "custom" ? regCents : null, currency: regCurrency }),
        });
      }
      toast.success(t("accounting.fees.priceSaved", { name }));
      onSaved();
    } catch (e: any) {
      toast.error(e.message || t("accounting.fees.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const def = data.registrationDefault;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="price-dialog">
        <DialogHeader>
          <DialogTitle className="break-words">{t("accounting.fees.dialogTitle", { name })}</DialogTitle>
          <DialogDescription>
            {row.kind === "program" ? t("accounting.fees.dialogProgramHint") : t("accounting.fees.dialogCourseHint")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">{t("accounting.fees.colTuition")}</h3>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("accounting.fees.colTuition")}>
              {[
                { v: false, label: t("accounting.fees.free"), hint: t("accounting.fees.freeHint") },
                { v: true, label: t("accounting.fees.paid"), hint: t("accounting.fees.paidHint") },
              ].map((o) => (
                <button
                  key={String(o.v)}
                  type="button"
                  role="radio"
                  aria-checked={paid === o.v}
                  onClick={() => setPaid(o.v)}
                  className={`rounded-lg border p-3 text-left transition-colors ${paid === o.v ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:border-primary/40"}`}
                >
                  <p className="text-sm font-medium">{o.label}</p>
                  <p className="text-xs text-muted-foreground">{o.hint}</p>
                </button>
              ))}
            </div>
            {paid && (
              <>
                <div className="grid grid-cols-[1fr_100px] gap-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="fees-price-amount">{t("accounting.fees.amount")}</Label>
                    <Input id="fees-price-amount" type="number" inputMode="decimal" min="0" step="0.01" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="fees-price-currency">{t("accounting.fees.currency")}</Label>
                    <CurrencySelect id="fees-price-currency" value={currency} onChange={setCurrency} />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{t("accounting.fees.allowFull")}</p>
                    <p className="text-xs text-muted-foreground">{t("accounting.fees.allowFullHint")}</p>
                  </div>
                  <Switch checked={allowFull || flexible} disabled={flexible} onCheckedChange={setAllowFull} aria-label={t("accounting.fees.allowFull")} />
                </div>
                <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{t("accounting.fees.allowInstallments")}</p>
                    <p className="text-xs text-muted-foreground">{t("accounting.fees.allowInstallmentsHint")}</p>
                  </div>
                  <Switch checked={allowInst} onCheckedChange={setAllowInst} aria-label={t("accounting.fees.allowInstallments")} />
                </div>
                {allowInst && (
                  <InstallmentChoice
                    idPrefix="fees-price"
                    mode={instMode}
                    onModeChange={setInstMode}
                    count={instCount}
                    onCountChange={setInstCount}
                    dueDate={dueDate}
                    onDueDateChange={setDueDate}
                    amountCents={toCents(amount)}
                    currency={currency}
                  />
                )}
                <div className="space-y-1.5">
                  <Label htmlFor="fees-price-note">{t("accounting.fees.note")}</Label>
                  <Input id="fees-price-note" maxLength={200} placeholder={t("accounting.fees.notePlaceholder")} value={note} onChange={(e) => setNote(e.target.value)} />
                </div>
              </>
            )}
          </section>

          {data.registrationAvailable && (
            <section className="space-y-3 border-t pt-4">
              <h3 className="text-sm font-semibold">{t("accounting.fees.colRegistration")}</h3>
              <div className="grid gap-2" role="radiogroup" aria-label={t("accounting.fees.colRegistration")}>
                {[
                  { v: "default" as const, label: t("accounting.fees.useDefault"), hint: def && def.amountCents > 0 ? money(def.amountCents, def.currency) : t("accounting.fees.none") },
                  { v: "custom" as const, label: t("accounting.fees.customFee"), hint: t("accounting.fees.customFeeHint") },
                ].map((o) => (
                  <button
                    key={o.v}
                    type="button"
                    role="radio"
                    aria-checked={regMode === o.v}
                    onClick={() => setRegMode(o.v)}
                    className={`rounded-lg border p-3 text-left transition-colors ${regMode === o.v ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:border-primary/40"}`}
                  >
                    <p className="text-sm font-medium">{o.label}</p>
                    <p className="text-xs text-muted-foreground">{o.hint}</p>
                  </button>
                ))}
              </div>
              {regMode === "custom" && (
                <div className="grid grid-cols-[1fr_100px] gap-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="fees-reg-own">{t("accounting.fees.amount")}</Label>
                    <Input id="fees-reg-own" type="number" inputMode="decimal" min="0" step="0.01" placeholder="0.00" value={regAmount} onChange={(e) => setRegAmount(e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="fees-reg-own-currency">{t("accounting.fees.currency")}</Label>
                    <CurrencySelect id="fees-reg-own-currency" value={regCurrency} onChange={setRegCurrency} />
                  </div>
                </div>
              )}
            </section>
          )}

          <p className="text-xs text-muted-foreground">{t("accounting.fees.appliesToNew")}</p>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>{t("accounting.fees.cancel")}</Button>
          <Button onClick={save} disabled={saving} data-testid="price-save">
            {saving && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
            {t("accounting.fees.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
