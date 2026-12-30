import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Loader2, MinusCircle, XCircle } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { downloadCsv } from "@/lib/csv";
import { apiJson } from "@/lib/apiClient";
import { t } from "@/i18n";

export type BulkOutcome = "done" | "skipped" | "failed";
export interface BulkItemResult {
  id: string;
  outcome: BulkOutcome;
  code?: string;
  error?: string;
  params?: Record<string, string | number>;
  detail?: Record<string, unknown>;
}
export interface BulkResponse {
  total: number;
  succeeded: number;
  skipped: number;
  failed: number;
  results: BulkItemResult[];
}
export interface BulkItem {
  id: string;
  label: string;
}

/** Server codes with a translated reason; anything else shows the server's own message. */
const KNOWN_REASONS = new Set([
  "not_found",
  "several_roles",
  "already",
  "self",
  "is_admin",
  "is_parent",
  "not_student",
  "forbidden",
  "fee_unpaid",
  "payment_unpaid",
  "payment_returned",
  "payment_refund_open",
  "sponsor_unconfirmed",
  "sponsored_account_exists",
  "account_other_name",
  "applicant_in_other_school",
  "applicant_is_staff_elsewhere",
  "application_rejected",
  "platform_account",
  "applicant_missing",
  "already_approved",
  "program_deleted",
  "program_gone",
  "program_closed",
  "prerequisite_missing",
  "owns_school",
  "has_payment_records",
  "setup_missing",
  "blocked_by_database",
  "grade_range",
  "grade_invalid",
  "no_rubric",
  "rubric_scores_erased",
  "not_enrolled",
  "changed",
  "busy",
  "rate_limited",
  "invitation_limit",
  "not_attempted",
  "answer_lost",
  "stopped",
  "error",
]);

/** The translated reason for a skipped/failed item; the server's text only for a code we don't know. */
export function bulkReason(r: BulkItemResult): string {
  if (r.code && KNOWN_REASONS.has(r.code)) return t(`bulk.reason.${r.code}`, r.params);
  return r.error || t("bulk.reason.error");
}

/** POSTs one chunk of ids to a bulk endpoint. */
export function postBulk(path: string, payload: Record<string, unknown>, idsField = "ids") {
  return (ids: string[]) => apiJson<BulkResponse>(`/api${path}`, { method: "POST", json: { ...payload, [idsField]: ids } });
}

const CHUNK = 50;

/**
 * Confirm → progress → summary for one bulk action.
 *
 * The selection is sent in chunks of 50 so the progress bar is real and a
 * long run can't hit a request timeout. Each chunk answers per item; if a
 * chunk request itself fails, its items and the rest are reported as not
 * attempted and nothing more is sent.
 */
export function BulkRunDialog({
  open,
  onOpenChange,
  title,
  description,
  items,
  confirmLabel,
  destructive,
  typeToConfirm,
  canRun = true,
  children,
  run,
  chunkSize = CHUNK,
  onFinished,
  doneLabel,
  summaryExtra,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  items: BulkItem[];
  confirmLabel: string;
  destructive?: boolean;
  /** Ask the person to type the number of items before a permanent action. */
  typeToConfirm?: boolean;
  canRun?: boolean;
  children?: ReactNode;
  run: (ids: string[]) => Promise<BulkResponse>;
  chunkSize?: number;
  /** Called once with every result (refresh lists here). */
  onFinished?: (results: BulkItemResult[]) => void;
  /** Label for the "done" count, e.g. "Deleted". */
  doneLabel?: string;
  /** Extra lines under the counts (e.g. how many emails went out). */
  summaryExtra?: (results: BulkItemResult[]) => ReactNode;
}) {
  const [phase, setPhase] = useState<"confirm" | "running" | "summary">("confirm");
  const [typed, setTyped] = useState("");
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<BulkItemResult[]>([]);
  const cancelled = useRef(false);

  useEffect(() => {
    if (open) {
      setPhase("confirm");
      setTyped("");
      setProgress(0);
      setResults([]);
      cancelled.current = false;
    }
  }, [open]);

  const labelOf = new Map(items.map((i) => [i.id, i.label]));
  const count = items.length;
  const typedOk = !typeToConfirm || typed.trim() === String(count);

  const start = async () => {
    setPhase("running");
    const ids = items.map((i) => i.id);
    const all: BulkItemResult[] = [];
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize);
      try {
        const r = await run(chunk);
        all.push(...r.results);
      } catch (err) {
        // The whole request was refused: say why in the person's language.
        const status = (err as { status?: number })?.status;
        const refusal = (err as { body?: { code?: string } })?.body?.code;
        const code = refusal && KNOWN_REASONS.has(refusal) ? refusal : status === 429 ? "rate_limited" : status === 409 ? "busy" : "not_attempted";
        // No answer, or one from in between: these may well be done, only what comes after was never sent.
        const lost = code === "not_attempted" && (status === undefined || status >= 502);
        for (const id of ids.slice(i)) all.push({ id, outcome: "failed", code: lost && chunk.includes(id) ? "answer_lost" : code, error: (err as Error)?.message });
        setResults([...all]);
        break;
      }
      setProgress(Math.min(ids.length, i + chunk.length));
      setResults([...all]);
      if (cancelled.current) {
        for (const id of ids.slice(i + chunk.length)) all.push({ id, outcome: "skipped", code: "stopped" });
        break;
      }
    }
    setResults(all);
    setPhase("summary");
    onFinished?.(all);
  };

  const done = results.filter((r) => r.outcome === "done").length;
  const skipped = results.filter((r) => r.outcome === "skipped").length;
  const failed = results.filter((r) => r.outcome === "failed").length;
  const notDone = results.filter((r) => r.outcome !== "done");

  const sample = items.slice(0, 5).map((i) => i.label);

  const exportReport = () =>
    downloadCsv(t("bulk.run.reportFile"), [
      [t("bulk.run.colItem"), t("bulk.run.colResult"), t("bulk.run.colReason")],
      ...results.map((r) => [
        labelOf.get(r.id) ?? r.id,
        r.outcome === "done" ? t("bulk.run.done") : r.outcome === "skipped" ? t("bulk.run.skipped") : t("bulk.run.failed"),
        r.outcome === "done" ? "" : bulkReason(r),
      ]),
    ]);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        // Closing mid-run stops after the chunk in flight; nothing is undone.
        if (!o && phase === "running") {
          cancelled.current = true;
          return;
        }
        onOpenChange(o);
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="bulk-dialog">
        <DialogHeader>
          <DialogTitle>{phase === "summary" ? t("bulk.run.summaryTitle") : title}</DialogTitle>
          {phase === "confirm" && description ? <DialogDescription asChild><div>{description}</div></DialogDescription> : null}
        </DialogHeader>

        {phase === "confirm" && (
          <div className="space-y-4">
            <div className="rounded-lg border bg-muted/40 p-3 text-sm" data-testid="bulk-sample">
              <p className="font-medium text-foreground">{t("bulk.run.count", { count })}</p>
              <p className="mt-1 break-words text-muted-foreground">
                {sample.join(", ")}
                {count > sample.length ? ` ${t("bulk.run.andMore", { count: count - sample.length })}` : ""}
              </p>
            </div>
            {children}
            {typeToConfirm && (
              <div className="space-y-1.5">
                <Label htmlFor="bulk-type-confirm" className="text-destructive">{t("bulk.run.typeCount", { count })}</Label>
                <Input
                  id="bulk-type-confirm"
                  inputMode="numeric"
                  autoComplete="off"
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  data-testid="bulk-type-confirm"
                />
              </div>
            )}
          </div>
        )}

        {phase === "running" && (
          <div className="space-y-3 py-2" role="status" aria-live="polite" data-testid="bulk-progress">
            <p className="flex items-center gap-2 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              {t("bulk.run.working", { done: progress, total: count })}
            </p>
            <Progress value={count ? (progress / count) * 100 : 0} aria-label={t("bulk.run.progress")} />
            <p className="text-xs text-muted-foreground">{t("bulk.run.keepOpen")}</p>
          </div>
        )}

        {phase === "summary" && (
          <div className="space-y-3" data-testid="bulk-summary">
            <p className="text-sm font-medium" data-testid="bulk-summary-line">
              {t("bulk.run.summaryLine", { done, skipped, failed })}
            </p>
            <div className="grid grid-cols-3 gap-2 text-center">
              <Stat icon={<CheckCircle2 className="h-4 w-4 text-success" />} label={doneLabel ?? t("bulk.run.done")} value={done} />
              <Stat icon={<MinusCircle className="h-4 w-4 text-warning" />} label={t("bulk.run.skipped")} value={skipped} />
              <Stat icon={<XCircle className="h-4 w-4 text-destructive" />} label={t("bulk.run.failed")} value={failed} />
            </div>
            {summaryExtra?.(results)}
            {notDone.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("bulk.run.notChanged")}</p>
                <ul className="max-h-56 divide-y overflow-y-auto rounded-md border text-sm" data-testid="bulk-not-done">
                  {notDone.map((r) => (
                    <li key={r.id} className="flex gap-2 px-3 py-2">
                      {r.outcome === "failed" ? (
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
                      ) : (
                        <MinusCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                      )}
                      <span className="min-w-0 break-words">
                        <span className="font-medium">{labelOf.get(r.id) ?? r.id}</span>
                        <span className="text-muted-foreground"> — {bulkReason(r)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          {phase === "confirm" && (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
              <Button
                variant={destructive ? "destructive" : "default"}
                onClick={start}
                disabled={!canRun || !typedOk || count === 0}
                data-testid="bulk-run"
              >
                {confirmLabel}
              </Button>
            </>
          )}
          {phase === "running" && (
            <Button variant="outline" onClick={() => (cancelled.current = true)}>
              {t("bulk.run.stop")}
            </Button>
          )}
          {phase === "summary" && (
            <>
              {results.length > 0 && (
                <Button variant="outline" onClick={exportReport}>{t("bulk.run.downloadReport")}</Button>
              )}
              <Button onClick={() => onOpenChange(false)} data-testid="bulk-close">{t("common.done")}</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ icon, label, value }: { icon: ReactNode; label: string; value: number }) {
  return (
    <div className="rounded-md border p-2">
      <div className="flex items-center justify-center gap-1 text-xs text-muted-foreground">{icon}<span className="truncate">{label}</span></div>
      <p className="text-xl font-semibold tabular-nums">{value}</p>
    </div>
  );
}
