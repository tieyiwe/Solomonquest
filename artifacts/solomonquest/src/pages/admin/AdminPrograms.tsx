import { LoadFailed } from "@/components/common/States";
import { okJson } from "@/lib/okJson";
import { useState, useEffect } from "react";
import { installmentProblem, paymentCodeMessage } from "@/lib/paymentErrors";
import { Link } from "wouter";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { supabase } from "@/lib/supabase";
import { apiJson } from "@/lib/apiClient";
import { StudentDetailDialog } from "@/components/StudentDetailDialog";
import { MessagePersonButton } from "@/components/chat/MessagePerson";
import {
  useListPrograms,
  useCreateProgram,
  useUpdateProgram,
  useListCourses,
  getListProgramsQueryKey,
  getListCoursesQueryKey,
} from "@workspace/api-client-react";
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
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { ArrowLeft, Layers, Plus, Search, Pencil, Trash2, Loader2, BookOpen } from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import type { Program } from "@workspace/api-client-react";
import { LoadingRows } from "@/components/common/States";
import { api, CURRENCIES, formatMoney } from "@/lib/admissions";
import { InstallmentChoice, installmentFields, MAX_INSTALLMENTS, type InstallmentMode } from "@/components/accounting/InstallmentChoice";
import { day } from "@/components/accounting/shared";
import { useQuery } from "@tanstack/react-query";
import { t } from "@/i18n";
import { openingProblem, OpeningTimeField } from "@/components/waitlist/OpeningTime";
import { fromLocalInput, openingShort, toLocalInput, WAITLIST_KEY, type WaitlistResponse } from "@/lib/waitlist";
import { BackLink } from "@/components/layout/BackLink";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ownFeeCents, RegistrationFeeFields, registrationFeeProblem, type RegistrationFeeValue } from "@/components/accounting/RegistrationFeeFields";
import type { PricingResponse } from "@/components/accounting/FeesSetup";
import { FinishedProgramsPrompt, hasFinished, ProgramSeasonDialog, type SeasonTask } from "@/components/admin/ProgramSeason";
import { PrerequisiteFields, prerequisiteProblem, readPrerequisite, type PrerequisiteValue } from "@/components/admin/PrerequisiteFields";
import { DeleteProgramDialog, DeletedProgramsList, useDeletedPrograms, type DeletedProgram } from "@/components/admin/DeleteProgramDialog";

interface ProgramFormData {
  name: string;
  code: string;
  level: string;
  description: string;
  isActive: boolean;
  startDate: string;
  endDate: string;
  prerequisite: PrerequisiteValue;
  /** A closed program opens by itself then ("" = not planned), on this device's clock. */
  opensAt: string;
}

const opensAtOf = (p: Program | null | undefined) => (p as { opensAt?: string | null } | null | undefined)?.opensAt ?? null;

const defaultForm: ProgramFormData = {
  name: "",
  code: "",
  level: "",
  description: "",
  isActive: true,
  startDate: "",
  endDate: "",
  prerequisite: readPrerequisite(null, true),
  opensAt: "",
};

interface ProgramRosterStudent {
  id: string;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
  courses: { id: string; title: string; code: string | null }[];
}

function ProgramRosterTab({ programId }: { programId: string }) {
  const [students, setStudents] = useState<ProgramRosterStudent[]>([]);
  const [loading, setLoading] = useState(true);
  const [viewStudentId, setViewStudentId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setLoading(true);
    setFailed(false);
    apiFetch(`/api/programs/${programId}/students`)
      .then(okJson)
      .then((data) => setStudents(Array.isArray(data) ? data : []))
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [programId, attempt]);

  if (loading) return <LoadingRows rows={3} />;
  if (failed) return <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />;

  return (
    <div>
      {students.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("admin.programs.noRoster")}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {students.map((s) => (
            <li key={s.id} className="flex items-center gap-2 pr-2">
              <button
                className="min-w-0 flex-1 flex items-center gap-2.5 px-3 py-2 text-left hover:bg-muted/50"
                onClick={() => setViewStudentId(s.id)}
              >
                <div className="h-7 w-7 rounded-full bg-primary/10 text-primary text-xs font-semibold flex items-center justify-center shrink-0">
                  {`${s.firstName?.[0] ?? ""}${s.lastName?.[0] ?? ""}`.toUpperCase() || "S"}
                </div>
                <div>
                  <p className="text-sm font-medium text-foreground">
                    {s.firstName} {s.lastName}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {s.courses.map((c) => c.title).join(", ")}
                  </p>
                </div>
              </button>
              <MessagePersonButton
                labelFromSm
                target={{ id: s.id, name: `${s.firstName ?? ""} ${s.lastName ?? ""}`.trim() || null, role: "student" }}
              />
            </li>
          ))}
        </ul>
      )}
      <StudentDetailDialog
        studentId={viewStudentId}
        open={!!viewStudentId}
        onOpenChange={(v) => { if (!v) setViewStudentId(null); }}
      />
    </div>
  );
}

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
  programId?: string | null;
  amountCents: number;
  currency?: string | null;
  allowFullPayment: boolean;
  allowInstallments: boolean;
  installmentCount: number;
  installmentMode?: InstallmentMode;
  balanceDueDate?: string | null;
  pricingNote?: string | null;
}

/**
 * The one place a program's price is set: Free, or an amount + currency with
 * full payment and/or installments, plus an optional short note. Saved as
 * the program's tuition plan (POST /tuition-plans); "Free" removes the plan.
 */
function ProgramTuitionTab({ programId, onSaved }: { programId: string; onSaved?: () => void }) {
  const [paid, setPaid] = useState(false);
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("usd");
  const [note, setNote] = useState("");
  const [allowFull, setAllowFull] = useState(true);
  const [allowInstallments, setAllowInstallments] = useState(false);
  const [installmentCount, setInstallmentCount] = useState("2");
  const [installmentMode, setInstallmentMode] = useState<InstallmentMode>("fixed");
  const [dueDate, setDueDate] = useState("");
  const [existingPlanId, setExistingPlanId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const flexible = allowInstallments && installmentMode === "flexible";
  // The registration fee, right under the price (null: not switched on, or it couldn't be read, so it isn't shown or sent).
  const [regSchoolFee, setRegSchoolFee] = useState<PricingResponse["registrationDefault"]>(null);
  const [regHasOwn, setRegHasOwn] = useState(false);
  const [reg, setReg] = useState<RegistrationFeeValue | null>(null);

  // A price that couldn't be read is not "Free": Save would tell the admin so, or replace the real price.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setLoading(true);
    setFailed(false);
    const plansLoaded = apiFetch(`/api/tuition-plans?programId=${programId}`)
      .then(okJson)
      .then((plans: TuitionPlan[]) => {
        const plan = Array.isArray(plans) ? plans[0] : undefined;
        if (plan) {
          setExistingPlanId(plan.id);
          setPaid(plan.amountCents > 0);
          setAmount(plan.amountCents > 0 ? (plan.amountCents / 100).toFixed(2) : "");
          setCurrency((plan.currency || "usd").toLowerCase());
          setNote(plan.pricingNote ?? "");
          setAllowFull(plan.allowFullPayment);
          setAllowInstallments(plan.allowInstallments);
          setInstallmentCount(String(Math.max(2, plan.installmentCount)));
          setInstallmentMode(plan.installmentMode === "flexible" ? "flexible" : "fixed");
          setDueDate(plan.balanceDueDate ?? "");
        }
      })
      .catch(() => setFailed(true));
    const feesLoaded = apiJson<PricingResponse>("/api/tuition/pricing")
      .then((d) => {
        const p = d.programs.find((x) => x.id === programId);
        if (!d.registrationAvailable || !p) return;
        const own = p.registrationFee;
        setRegSchoolFee(d.registrationDefault);
        setRegHasOwn(!!own);
        setReg({
          mode: own ? "custom" : "default",
          amount: own ? (own.amountCents / 100).toFixed(2) : "",
          currency: own?.currency ?? d.registrationDefault?.currency ?? d.currency,
          included: p.plan?.registrationIncluded === true,
        });
      })
      .catch(() => {});
    Promise.all([plansLoaded, feesLoaded]).finally(() => setLoading(false));
  }, [programId, attempt]);

  const typedCents = Number.isFinite(parseFloat(amount)) ? Math.round(parseFloat(amount) * 100) : 0;

  const handleSave = async () => {
    const regProblem = reg ? registrationFeeProblem(reg, regSchoolFee, paid ? { amountCents: typedCents, currency } : null) : null;
    if (regProblem) {
      toast.error(regProblem);
      return;
    }
    const regFee = reg && (reg.mode === "custom" || regHasOwn) ? { amountCents: ownFeeCents(reg) ?? null, currency: reg.currency } : null;
    setSaving(true);
    try {
      if (!paid) {
        // Free = amount 0 on the existing plan, never a delete: deleting a
        // plan cascades to students' past tuition records.
        if (existingPlanId) {
          const res = await apiFetch("/api/tuition-plans", {
            method: "POST",
            body: JSON.stringify({ programId, ...(regFee ? { registrationFee: regFee } : {}), amountCents: 0, currency, pricingNote: null, allowFullPayment: true, allowInstallments: false, installmentCount: 1, installmentMode: "fixed", balanceDueDate: null }),
          });
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || t("admin.programs.updatePriceFailed"));
          }
        } else if (regFee) {
          await apiJson("/api/tuition/registration-fee", { method: "PUT", body: JSON.stringify({ scope: "program", id: programId, ...regFee }) });
        }
        toast.success(t("admin.programs.isFree"));
        onSaved?.();
        return;
      }
      const value = parseFloat(amount);
      if (!amount.trim() || !Number.isFinite(value) || value <= 0) {
        toast.error(t("admin.programs.priceAboveZero"));
        return;
      }
      if (!allowFull && !allowInstallments) {
        toast.error(t("admin.programs.enableOption"));
        return;
      }
      if (!flexible && allowInstallments && parseInt(installmentCount, 10) > MAX_INSTALLMENTS) {
        toast.error(t("accounting.fees.badInstallmentCount", { max: MAX_INSTALLMENTS }));
        return;
      }
      const small = installmentProblem(Math.round(value * 100), { flexible, allowInstallments, count: installmentCount, currency });
      if (small) {
        toast.error(small);
        return;
      }
      const res = await apiFetch("/api/tuition-plans", {
        method: "POST",
        body: JSON.stringify({
          programId,
          amountCents: Math.round(value * 100),
          currency,
          pricingNote: note.trim() || null,
          allowFullPayment: allowFull || flexible,
          allowInstallments,
          ...installmentFields(allowInstallments, installmentMode, installmentCount, dueDate),
          ...(reg ? { registrationIncluded: reg.included } : {}),
          ...(regFee ? { registrationFee: regFee } : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(paymentCodeMessage(err.code, currency) ?? (err.error || t("admin.programs.savePriceFailed")));
      }
      const data = await res.json();
      setExistingPlanId(data.id);
      toast.success(t("admin.programs.priceSaved"));
      onSaved?.();
    } catch (err: any) {
      toast.error(err.message || t("admin.programs.savePriceFailed"));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <LoadingRows rows={3} />;
  if (failed) return <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />;

  return (
    <div className="space-y-4" data-testid="program-price-form">
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("admin.programs.programPrice")}>
        {[
          { v: false, label: t("admin.programs.free"), hint: t("admin.programs.noTuition") },
          { v: true, label: t("admin.programs.paid"), hint: t("admin.programs.setPrice") },
        ].map((o) => (
          <button
            key={o.label}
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
          <div className="grid grid-cols-[1fr_110px] gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="adminprograms-tuition-amount">{t("admin.programs.price")}</Label>
              <Input id="adminprograms-tuition-amount" type="number" inputMode="decimal" min="0" step="0.01" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="adminprograms-tuition-currency">{t("admin.programs.currency")}</Label>
              <select
                id="adminprograms-tuition-currency"
                className="h-10 w-full rounded-md border border-input bg-background px-2 text-sm"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>{c.toUpperCase()}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="adminprograms-pricing-note">{t("admin.programs.pricingNote")}</Label>
            <Input id="adminprograms-pricing-note" maxLength={200} placeholder={t("admin.programs.pricingNotePlaceholder")} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium">{t("admin.programs.allowFull")}</p>
              <p className="text-xs text-muted-foreground">{t("admin.programs.allowFullHint")}</p>
            </div>
            <Switch checked={allowFull || flexible} disabled={flexible} onCheckedChange={setAllowFull} aria-label={t("admin.programs.allowFull")} />
          </div>
          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium">{t("admin.programs.allowInstallments")}</p>
              <p className="text-xs text-muted-foreground">{t("admin.programs.allowInstallmentsHint")}</p>
            </div>
            <Switch checked={allowInstallments} onCheckedChange={setAllowInstallments} aria-label={t("admin.programs.allowInstallments")} />
          </div>
          {allowInstallments && (
            <InstallmentChoice
              idPrefix="adminprograms-installments"
              mode={installmentMode}
              onModeChange={setInstallmentMode}
              count={installmentCount}
              onCountChange={setInstallmentCount}
              dueDate={dueDate}
              onDueDateChange={setDueDate}
              amountCents={Number.isFinite(parseFloat(amount)) ? Math.round(parseFloat(amount) * 100) : null}
              currency={currency}
            />
          )}
        </>
      )}
      {reg && (
        <RegistrationFeeFields idPrefix="adminprograms-reg" value={reg} onChange={setReg} schoolFee={regSchoolFee} price={paid ? { amountCents: typedCents, currency } : null} />
      )}
      <p className="text-xs text-muted-foreground">
        {t("admin.programs.priceShownNote")}
      </p>
      <Button onClick={handleSave} disabled={saving} size="sm">
        {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {t("admin.programs.savePrice")}
      </Button>
    </div>
  );
}

/** Price shown in the Programs list; opens the price editor. */
function ProgramPriceCell({ plan, unknown, onClick }: { plan: TuitionPlan | undefined; unknown?: boolean; onClick: () => void }) {
  // Prices that could not be read are not "Free".
  const label = unknown ? "—" : plan && plan.amountCents > 0 ? formatMoney(plan.amountCents, plan.currency) : t("admin.programs.free");
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex flex-col items-start rounded-md px-2 py-1 -mx-2 text-left hover:bg-muted"
      aria-label={t("admin.programs.priceAria", { label })}
    >
      <span className={`text-sm font-medium ${plan && plan.amountCents > 0 ? "text-foreground" : unknown ? "text-muted-foreground" : "text-success"}`}>{label}</span>
      {plan && plan.amountCents > 0 && plan.allowInstallments && (
        <span className="text-[11px] text-muted-foreground">
          {plan.installmentMode === "flexible"
            ? plan.balanceDueDate ? t("accounting.fees.flexibleTermsDue", { date: day(plan.balanceDueDate) }) : t("accounting.fees.flexibleTerms")
            : plan.allowFullPayment ? t("admin.programs.orInstallments", { count: plan.installmentCount }) : t("admin.programs.installments", { count: plan.installmentCount })}
        </span>
      )}
      {plan?.pricingNote && <span className="text-[11px] text-muted-foreground line-clamp-1 max-w-[160px]">{plan.pricingNote}</span>}
    </button>
  );
}

function ProgramFormDialog({
  mode,
  program,
  open,
  onOpenChange,
  onPriceSaved,
  onClosed,
}: {
  mode: "create" | "edit";
  program?: Program;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onPriceSaved?: () => void;
  /** Active was switched off here: ask for the next season's dates. */
  onClosed?: (program: Program) => void;
}) {
  const queryClient = useQueryClient();
  const createProgram = useCreateProgram();
  const updateProgram = useUpdateProgram();

  const [form, setForm] = useState<ProgramFormData>(() =>
    program
      ? {
          name: program.name || "",
          code: program.code || "",
          level: program.level || "",
          description: program.description || "",
          isActive: program.isActive ?? true,
          startDate: program.startDate ?? "",
          endDate: program.endDate ?? "",
          prerequisite: readPrerequisite(program.prerequisiteProgramId, program.prerequisiteApproval),
          opensAt: toLocalInput(opensAtOf(program)),
        }
      : defaultForm
  );
  const { data: allPrograms, isError: programsFailed, refetch: refetchPrograms } = useListPrograms();

  const { data: waitlist } = useQuery<WaitlistResponse>({ queryKey: WAITLIST_KEY, queryFn: () => api<WaitlistResponse>("/admissions/waitlist"), enabled: open && mode === "edit" });
  const waiting = program ? (waitlist?.people ?? []).filter((p) => p.programId === program.id && !p.informedAt && !p.failed).length : 0;

  const set = (key: keyof ProgramFormData, value: string | boolean | PrerequisiteValue) =>
    setForm((f) => ({ ...f, [key]: value }));

  const handleSubmit = () => {
    if (!form.name.trim()) {
      toast.error(t("admin.programs.nameRequired"));
      return;
    }

    // A program made before the dates existed can still be edited without
    // them; every other one needs both.
    const undated = mode === "edit" && !program?.startDate && !program?.endDate && !form.startDate && !form.endDate;
    if (!undated && (!form.startDate || !form.endDate)) {
      toast.error(t("admin.programs.datesRequired"));
      return;
    }
    if (!undated && form.endDate < form.startDate) {
      toast.error(t("admin.programs.datesOrder"));
      return;
    }
    const needed = prerequisiteProblem(form.prerequisite);
    if (needed) {
      toast.error(needed);
      return;
    }

    // Only what was changed here: a program that opened by itself while this
    // window stood open isn't closed again by an old switch.
    const activeChanged = mode === "create" || form.isActive !== (program?.isActive ?? true);
    const openingChanged = form.opensAt !== toLocalInput(opensAtOf(program));
    if (!form.isActive && openingChanged) {
      const wrong = openingProblem(form.opensAt);
      if (wrong) {
        toast.error(wrong);
        return;
      }
    }

    // A box emptied while editing is saved as empty: undefined was left out of
    // the request, and the old code, level or description came back.
    const text = (v: string) => v.trim() || (mode === "edit" ? (null as unknown as undefined) : undefined);
    const payload = {
      prerequisiteProgramId: form.prerequisite.on ? form.prerequisite.id : null,
      prerequisiteApproval: form.prerequisite.approval,
      startDate: form.startDate,
      endDate: form.endDate,
      name: form.name,
      code: text(form.code),
      level: text(form.level),
      description: text(form.description),
      ...(activeChanged ? { isActive: form.isActive } : {}),
      ...(!form.isActive && openingChanged ? { opensAt: fromLocalInput(form.opensAt) } : {}),
    };

    if (mode === "create") {
      createProgram.mutate(
        { data: payload },
        {
          onSuccess: () => {
            toast.success(t("admin.programs.created"));
            queryClient.invalidateQueries({ queryKey: getListProgramsQueryKey() });
            onOpenChange(false);
            setForm(defaultForm);
          },
          onError: (err: any) => toast.error(err.message || t("admin.programs.createFailed")),
        }
      );
    } else if (program) {
      updateProgram.mutate(
        { id: program.id, data: undated ? { ...payload, startDate: undefined, endDate: undefined } : payload },
        {
          onSuccess: () => {
            toast.success(t("admin.programs.updated"));
            queryClient.invalidateQueries({ queryKey: getListProgramsQueryKey() });
            onOpenChange(false);
            const now = { ...program, ...(undated ? {} : { startDate: form.startDate, endDate: form.endDate }), isActive: form.isActive };
            if (program.isActive && !form.isActive && hasFinished(now)) onClosed?.(now);
          },
          onError: (err: any) => toast.error(err.message || t("admin.programs.updateFailed")),
        }
      );
    }
  };

  const isPending = createProgram.isPending || updateProgram.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? t("admin.programs.createTitle") : t("admin.programs.editTitle")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="adminprograms-program-name">{t("admin.programs.programName")}</Label>
            <Input id="adminprograms-program-name"
              placeholder={t("admin.programs.namePlaceholder")}
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-3">
              <div className="space-y-1.5 min-w-0">
                <Label htmlFor="adminprograms-start">{t("admin.programs.startDate")}</Label>
                <Input id="adminprograms-start" type="date" value={form.startDate} onChange={(e) => set("startDate", e.target.value)} />
              </div>
              <div className="space-y-1.5 min-w-0">
                <Label htmlFor="adminprograms-end">{t("admin.programs.endDate")}</Label>
                <Input id="adminprograms-end" type="date" min={form.startDate || undefined} value={form.endDate} onChange={(e) => set("endDate", e.target.value)} />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">{t("admin.programs.datesHint")}</p>
          </div>
          <PrerequisiteFields
            kind="program"
            value={form.prerequisite}
            onChange={(v) => set("prerequisite", v)}
            options={allPrograms?.filter((p) => p.id !== program?.id).map((p) => ({ id: p.id, label: p.name }))}
            onRetry={programsFailed ? () => void refetchPrograms() : undefined}
          />
          <div className="space-y-1.5">
            <Label htmlFor="adminprograms-description">{t("admin.programs.description")}</Label>
            <Textarea id="adminprograms-description"
              placeholder={t("admin.programs.descriptionPlaceholder")}
              rows={3}
              value={form.description}
              onChange={(e) => set("description", e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="adminprograms-program-code">{t("admin.programs.code")}</Label>
            <Input id="adminprograms-program-code"
              placeholder="BSN"
              value={form.code}
              onChange={(e) => set("code", e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="adminprograms-level">{t("admin.programs.level")}</Label>
            <Input id="adminprograms-level"
              placeholder={t("admin.programs.levelPlaceholder")}
              value={form.level}
              onChange={(e) => set("level", e.target.value)}
            />
          </div>
          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium">{t("admin.programs.active")}</p>
              <p className="text-xs text-muted-foreground">
                {t("admin.programs.activeHint")}
              </p>
            </div>
            <Switch aria-label={t("admin.programs.active")} checked={form.isActive} onCheckedChange={(v) => set("isActive", v)} />
          </div>
          {!form.isActive && (
            <div className="rounded-lg border p-3" data-testid="program-opening">
              <OpeningTimeField value={form.opensAt} onChange={(v) => set("opensAt", v)} label={t("waitlist.schedule.programLabel")} hint={t("waitlist.schedule.programHint")} />
            </div>
          )}
          {waiting > 0 && <p className="rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground" data-testid="program-waiting">{t("waitlist.admin.programWaiting", { count: waiting })}</p>}

          {mode === "edit" && program && (
            <>
              <div className="space-y-2 pt-2 border-t">
                <Label className="text-sm font-semibold">{t("admin.programs.enrolledStudents")}</Label>
                <ProgramRosterTab programId={program.id} />
              </div>
              <div className="space-y-2 pt-2 border-t">
                <Label className="text-sm font-semibold">{t("admin.programs.price")}</Label>
                <ProgramTuitionTab programId={program.id} onSaved={onPriceSaved} />
              </div>
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleSubmit} disabled={isPending}>
            {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {mode === "create" ? t("admin.programs.createProgram") : t("admin.programs.saveChanges")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminPrograms() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [editProgram, setEditProgram] = useState<Program | null>(null);
  const [priceProgram, setPriceProgram] = useState<Program | null>(null);

  // Every program plan for the school, to show each program's price in the list.
  const { data: plans, isError: plansFailed, refetch: refetchPlans } = useQuery<TuitionPlan[]>({
    queryKey: ["program-tuition-plans"],
    queryFn: async () => {
      const res = await apiFetch("/api/tuition-plans");
      const rows = await okJson(res);
      return Array.isArray(rows) ? rows : [];
    },
  });
  const planByProgram = new Map((plans ?? []).filter((p) => p.programId).map((p) => [p.programId as string, p]));

  const { data: programs, isLoading, isError: listFailed, refetch: refetchList } = useListPrograms();
  const { data: courses } = useListCourses();
  const updateArchive = useUpdateProgram();

  const courseCountByProgram = (courses ?? []).reduce<Record<string, number>>((acc, c) => {
    const pid = (c as any).programId as string | null;
    if (pid) acc[pid] = (acc[pid] ?? 0) + 1;
    return acc;
  }, {});

  const filtered = (programs ?? []).filter((p) =>
    `${p.name} ${p.code}`.toLowerCase().includes(search.toLowerCase())
  );

  // Deleting: DeleteProgramDialog asks the API what deleting would do (empty
  // -> at once; people/records -> password, then 10 days in Deleted programs).
  const [season, setSeason] = useState<SeasonTask | null>(null);
  const [toDelete, setToDelete] = useState<{ id: string; name: string } | null>(null);
  const [tab, setTab] = useState<"programs" | "deleted">("programs");
  const { data: bin, refetch: refetchBin } = useDeletedPrograms();
  const binCount = bin?.programs.length ?? 0;
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const refreshAll = () => {
    queryClient.invalidateQueries({ queryKey: getListProgramsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListCoursesQueryKey() });
    void refetchBin();
  };

  const onDeleted = (result: "deleted" | "scheduled") => {
    const name = toDelete?.name ?? "";
    setToDelete(null);
    if (result === "scheduled") toast.success(t("admin.programs.del.scheduled", { name }));
    else toast.success(t("admin.programs.deleted", { name }));
    refreshAll();
  };

  const restore = async (p: DeletedProgram) => {
    setRestoringId(p.id);
    try {
      await apiJson(`/api/programs/${p.id}/restore`, { method: "POST" });
      toast.success(t("admin.programs.bin.restored", { name: p.name }));
      refreshAll();
    } catch (err: any) {
      toast.error(err?.message || t("admin.programs.bin.restoreFailed"));
    } finally {
      setRestoringId(null);
    }
  };

  const archiveProgram = (id: string, name: string) => {
    updateArchive.mutate(
      { id, data: { isActive: false } as any },
      {
        onSuccess: () => {
          toast.success(t("admin.programs.archived", { name }));
          setToDelete(null);
          queryClient.invalidateQueries({ queryKey: getListProgramsQueryKey() });
        },
        onError: (err: any) => toast.error(err?.message || t("admin.programs.updateFailed")),
      }
    );
  };

  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin" label={t("admin.programs.backToDashboard")} />
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1>{t("admin.programs.title")}</h1>
            <p className="text-muted-foreground mt-0.5">
              {t("admin.programs.subtitle")}
            </p>
          </div>
          <Button onClick={() => setCreateOpen(true)} data-sq-action="new-program">
            <Plus className="mr-2 h-4 w-4" />
            {t("admin.programs.createProgram")}
          </Button>
        </div>

        <FinishedProgramsPrompt />

        <Tabs value={tab} onValueChange={(v) => setTab(v as "programs" | "deleted")}>
          <TabsList className="max-w-full overflow-x-auto justify-start">
            <TabsTrigger value="programs">{t("admin.programs.tabPrograms")}</TabsTrigger>
            <TabsTrigger value="deleted" data-testid="deleted-programs-tab">
              {t("admin.programs.tabDeleted")}
              {binCount > 0 && (
                <span className="ml-1.5 rounded-full bg-destructive/10 text-destructive text-xs px-1.5 tabular-nums">{binCount}</span>
              )}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="deleted" className="mt-4">
            <DeletedProgramsList onRestore={restore} restoringId={restoringId} />
          </TabsContent>

          <TabsContent value="programs" className="mt-4 space-y-6">
        <div className="relative max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            className="pl-9"
            placeholder={t("admin.programs.search")}
            aria-label={t("admin.programs.search")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <Card className="border-0 shadow-sm">
          <CardContent className="p-0">
            {isLoading ? (
              <div className="space-y-0 divide-y">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-4 p-4">
                    <Skeleton className="h-10 w-10 rounded-xl" />
                    <div className="flex-1">
                      <Skeleton className="h-4 w-40 mb-1.5" />
                      <Skeleton className="h-3 w-24" />
                    </div>
                    <Skeleton className="h-8 w-16" />
                  </div>
                ))}
              </div>
            ) : listFailed && !programs ? (
              <LoadFailed onRetry={() => void refetchList()} />
            ) : filtered.length === 0 ? (
              <div className="text-center py-20 text-muted-foreground">
                <Layers className="h-10 w-10 mx-auto mb-3 opacity-30" />
                <p className="font-medium">{t("admin.programs.noneFound")}</p>
                <p className="text-sm mt-1">
                  {search ? t("admin.programs.tryDifferent") : t("admin.programs.createFirst")}
                </p>
                {!search && (
                  <Button className="mt-4" size="sm" onClick={() => setCreateOpen(true)}>
                    <Plus className="mr-2 h-4 w-4" /> {t("admin.programs.createProgram")}
                  </Button>
                )}
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/30">
                    <TableHead className="font-semibold">{t("admin.programs.colProgram")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.programs.colCodeLevel")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.programs.colCourses")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.programs.price")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.programs.colStatus")}</TableHead>
                    <TableHead className="font-semibold text-right">{t("admin.programs.colActions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((program) => (
                    <TableRow key={program.id} className="hover:bg-muted/30">
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <div className="h-9 w-9 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
                            <Layers className="h-4 w-4 text-primary" />
                          </div>
                          <div>
                            <p className="font-medium text-foreground text-sm">{program.name}</p>
                            {program.description && (
                              <p className="text-xs text-muted-foreground line-clamp-1 max-w-xs">
                                {program.description}
                              </p>
                            )}
                            {program.startDate && program.endDate ? (
                              <p className="text-xs text-muted-foreground" data-testid={`program-dates-${program.id}`}>
                                {t("admin.programs.dateRange", { start: day(program.startDate), end: day(program.endDate) })}
                              </p>
                            ) : (
                              <button
                                type="button"
                                className="text-xs font-medium text-primary underline-offset-2 hover:underline min-h-6"
                                data-testid={`program-add-dates-${program.id}`}
                                onClick={() => setEditProgram(program)}
                              >
                                {t("admin.programs.addDates")}
                              </button>
                            )}
                            {!program.isActive && hasFinished(program) && (
                              <button
                                type="button"
                                className="block text-xs font-medium text-primary underline-offset-2 hover:underline min-h-6"
                                data-testid={`program-next-dates-${program.id}`}
                                onClick={() => setSeason({ program, step: "next" })}
                              >
                                {t("admin.programs.season.setNext")}
                              </button>
                            )}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {program.code && (
                            <Badge variant="outline" className="text-xs font-mono">
                              {program.code}
                            </Badge>
                          )}
                          {program.level && (
                            <span className="text-xs text-muted-foreground">{program.level}</span>
                          )}
                          {!program.code && !program.level && (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
                          <BookOpen className="h-3.5 w-3.5" />
                          <span>{courseCountByProgram[program.id] ?? 0}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <ProgramPriceCell plan={planByProgram.get(program.id)} unknown={plansFailed && !plans} onClick={() => setPriceProgram(program)} />
                      </TableCell>
                      <TableCell>
                        <Badge
                          className={
                            program.isActive
                              ? "bg-success/10 text-success border-success/30 border"
                              : "bg-muted text-muted-foreground border-border border"
                          }
                        >
                          {program.isActive ? t("admin.programs.active") : t("admin.programs.inactive")}
                        </Badge>
                        {opensAtOf(program) && <p className="mt-1 text-xs text-muted-foreground" data-testid={`program-opens-${program.id}`}>{t("waitlist.schedule.programOpens", { when: openingShort(opensAtOf(program)) })}</p>}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 w-8 p-0"
                            aria-label={t("admin.programs.editLabel", { name: program.name })}
                            onClick={() => setEditProgram(program)}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 w-8 p-0 text-destructive hover:text-destructive hover:bg-destructive/20"
                            aria-label={t("admin.programs.deleteLabel", { name: program.name })}
                            data-testid={`program-delete-${program.id}`}
                            onClick={() => setToDelete({ id: program.id, name: program.name })}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
          </TabsContent>
        </Tabs>
      </div>

      <ProgramFormDialog mode="create" open={createOpen} onOpenChange={setCreateOpen} />

      {editProgram && (
        <ProgramFormDialog
          mode="edit"
          program={editProgram}
          open={!!editProgram}
          onOpenChange={(v) => {
            if (!v) setEditProgram(null);
          }}
          onPriceSaved={() => refetchPlans()}
          onClosed={(p) => setSeason({ program: p, step: "next" })}
        />
      )}

      <Dialog open={!!priceProgram} onOpenChange={(v) => { if (!v) setPriceProgram(null); }}>
        <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("admin.programs.priceTitle", { name: priceProgram?.name })}</DialogTitle>
          </DialogHeader>
          {priceProgram && (
            <ProgramTuitionTab
              programId={priceProgram.id}
              onSaved={() => {
                refetchPlans();
                setPriceProgram(null);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      <ProgramSeasonDialog task={season} onChange={setSeason} />
      <DeleteProgramDialog
        program={toDelete}
        onClose={() => setToDelete(null)}
        onDone={onDeleted}
        onArchive={archiveProgram}
      />
    </AdminLayout>
  );
}
