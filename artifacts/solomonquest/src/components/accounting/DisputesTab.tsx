import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Scale } from "lucide-react";
import { toast } from "sonner";
import { getListUsersQueryKey } from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, LoadingRows } from "@/components/common/States";
import { apiJson, money } from "@/components/accounting/shared";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";

interface Dispute {
  id: string;
  kind: "tuition" | "admission_payment" | "application_fee" | "donation";
  personName: string;
  studentId: string | null;
  amountCents: number;
  currency: string;
  reason: string;
  status: string;
  moneyTaken: boolean;
  respondBy: string | null;
  openedAt: string;
  closedAt: string | null;
  reference: string;
  suspended: boolean;
  canSuspend: boolean;
}

/** Card payments disputed with the bank (also the count on the tab). */
export function useDisputes() {
  return useQuery<{ disputes: Dispute[]; openCount: number }>({
    queryKey: ["payment-disputes"],
    queryFn: () => apiJson("/api/accounting/disputes"),
  });
}

type State = "answer" | "waiting" | "question" | "won" | "lost" | "closed";
function stateOf(d: Dispute): State {
  if (d.status === "won" || d.status === "lost") return d.status;
  if (d.closedAt) return "closed";
  if (d.status === "needs_response") return "answer";
  if (d.status === "under_review" || d.status === "warning_under_review") return "waiting";
  return "question";
}

/** Their own dispute, or their child's: the server says why (another admin does it). */
export function whyNotTheirs(e: unknown): string | null {
  const code = (e as { body?: { code?: string } }).body?.code;
  return code === "own_record" || code === "family_record" ? (e as Error).message : null;
}

/** Suspends a person in this school, or lets them back in. */
export async function liftSuspension(userId: string): Promise<void> {
  await apiJson(`/api/users/${userId}/lift-suspension`, { method: "POST", body: "{}" });
}

/**
 * Accounting > Disputes: what a payer's bank is contesting, why, until when
 * the school can answer (in Stripe), and closing the student out of the
 * school until it is settled.
 */
export function DisputesTab() {
  const queryClient = useQueryClient();
  const { data, isLoading, refetch } = useDisputes();
  const [suspending, setSuspending] = useState<Dispute | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  // Those the school still has to answer first, the soonest date on top.
  const waits = (d: Dispute) => (["answer", "question"].includes(stateOf(d)) ? 0 : d.closedAt ? 2 : 1);
  const disputes = [...(data?.disputes ?? [])].sort((a, b) => waits(a) - waits(b) || (waits(a) === 0 ? (a.respondBy ?? "9").localeCompare(b.respondBy ?? "9") : 0));

  const run = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try {
      await work();
      toast.success(done);
      setSuspending(null);
      setNote("");
      await Promise.all([refetch(), queryClient.invalidateQueries({ queryKey: getListUsersQueryKey() })]);
    } catch (e) {
      toast.error(whyNotTheirs(e) ?? t("accounting.disputes.failed"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-4" data-testid="disputes">
      <div>
        <h2 className="sq-section-title text-foreground">{t("accounting.disputes.title")}</h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t("accounting.disputes.lead")}</p>
      </div>
      {isLoading ? (
        <LoadingRows rows={3} />
      ) : !data ? (
        <EmptyState icon={Scale} title={t("accounting.disputes.loadFailed")} action={<Button variant="outline" onClick={() => refetch()}>{t("common.retry")}</Button>} />
      ) : data.disputes.length === 0 ? (
        <EmptyState icon={Scale} title={t("accounting.disputes.none")} description={t("accounting.disputes.noneDesc")} />
      ) : (
        <ul className="space-y-3">
          {disputes.map((d) => {
            const state = stateOf(d);
            const name = d.personName || t("accounting.disputes.someone");
            return (
              <li key={d.id} className="space-y-3 rounded-xl border border-border bg-card p-4" data-testid="dispute">
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0">
                    <p className="break-words font-medium text-foreground">{name}</p>
                    <p className="text-sm text-muted-foreground">{t(`accounting.disputes.kind.${d.kind}`)} · {formatDate(d.openedAt)}</p>
                  </div>
                  <p className="text-lg font-semibold tabular-nums text-foreground">{money(d.amountCents, d.currency)}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Badge variant={state === "answer" || state === "lost" ? "destructive" : "secondary"}>{t(`accounting.disputes.state.${state}`)}</Badge>
                  {d.suspended && <Badge variant="outline">{t("accounting.disputes.suspended")}</Badge>}
                </div>
                <dl className="space-y-1 text-sm">
                  <div><dt className="inline font-medium text-foreground">{t("accounting.disputes.reasonLabel")} </dt><dd className="inline text-muted-foreground" data-testid="dispute-reason">{t(`accounting.disputes.reason.${d.reason}`)}</dd></div>
                  <div className="text-muted-foreground">{t(d.moneyTaken ? "accounting.disputes.moneyOut" : "accounting.disputes.moneyIn")}</div>
                  {(state === "answer" || state === "question") && d.respondBy && (
                    <div className="font-medium text-foreground">{t("accounting.disputes.respondBy", { date: formatDate(d.respondBy) })}</div>
                  )}
                  <div className="break-all text-xs text-muted-foreground">{t("accounting.disputes.reference", { reference: d.reference })}</div>
                </dl>
                {(d.suspended || (d.canSuspend && !d.closedAt)) && (
                  <div>
                    {d.suspended ? (
                      <Button variant="outline" disabled={busy === d.id} onClick={() => run(d.id, () => liftSuspension(d.studentId!), t("accounting.disputes.lifted", { name }))} data-testid="dispute-lift">
                        {busy === d.id && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                        {t("accounting.disputes.lift")}
                      </Button>
                    ) : (
                      <Button variant="outline" onClick={() => setSuspending(d)} data-testid="dispute-suspend">{t("accounting.disputes.suspend")}</Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={!!suspending} onOpenChange={(o) => { if (!o && !busy) { setSuspending(null); setNote(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("accounting.disputes.suspendTitle", { name: suspending?.personName || t("accounting.disputes.someone") })}</DialogTitle>
            <DialogDescription>{t("accounting.disputes.suspendDesc")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="suspend-note">{t("accounting.disputes.noteLabel")}</Label>
            <Textarea id="suspend-note" value={note} maxLength={1000} rows={3} onChange={(e) => setNote(e.target.value)} />
            <p className="text-xs text-muted-foreground">{t("accounting.disputes.noteHint")}</p>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={!!busy} onClick={() => setSuspending(null)}>{t("common.cancel")}</Button>
            <Button
              variant="destructive"
              disabled={!!busy}
              data-testid="dispute-suspend-confirm"
              onClick={() => suspending && run(suspending.id, () => apiJson(`/api/accounting/disputes/${suspending.id}/suspend`, { method: "POST", body: JSON.stringify({ note }) }), t("accounting.disputes.done", { name: suspending.personName }))}
            >
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t("accounting.disputes.suspendConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
