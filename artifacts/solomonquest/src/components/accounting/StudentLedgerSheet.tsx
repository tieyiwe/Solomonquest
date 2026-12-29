import { SponsorshipNote } from "@/components/giving/SponsorshipNote";
import { useCallback, useEffect, useState } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { Ban, Bell, FileText, Gift, Plus } from "lucide-react";
import {
  apiJson,
  day,
  entryEffect,
  entryTitle,
  itemLabel,
  money,
  statusLabel,
  STATUS_STYLE,
  type LedgerEntry,
  type StatementPayload,
} from "./shared";
import { RecordPaymentDialog, type EntryMode } from "./RecordPaymentDialog";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";
import { LoadFailed } from "@/components/common/States";
import { useLatest } from "@/lib/latest";

function itemStatus(status: string): string {
  if (status === "paid") return t("accounting.ledger.itemPaid");
  if (status === "partial") return t("accounting.ledger.itemPartial");
  if (status === "pending") return t("accounting.ledger.itemPending");
  return status;
}

function channelLabel(c: string, parentsNotified: number): string {
  if (c === "in_app") return t("accounting.ledger.inApp");
  if (c === "email") return t("accounting.ledger.email");
  if (c === "parents") return t("accounting.ledger.parents", { count: parentsNotified });
  return c;
}

/** One student's account: what's billed, every ledger entry, reminders. */
export function StudentLedgerSheet({
  studentId,
  onOpenChange,
  onChanged,
  onRemind,
}: {
  studentId: string | null;
  onOpenChange: (open: boolean) => void;
  onChanged?: () => void;
  onRemind?: (studentId: string) => void;
}) {
  const [data, setData] = useState<StatementPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [recordMode, setRecordMode] = useState<EntryMode | null>(null);
  const [voiding, setVoiding] = useState<LedgerEntry | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const latest = useLatest();
  const load = useCallback(async () => {
    const stillWanted = latest();
    if (!studentId) return;
    setLoading(true);
    setFailed(false);
    try {
      const answer = await apiJson<StatementPayload>(`/api/accounting/students/${studentId}/statement`);
      if (stillWanted()) setData(answer);
    } catch (e: any) {
      if (!stillWanted()) return;
      setFailed(true);
      toast.error(e.message || t("accounting.ledger.loadFailed"));
    } finally {
      if (stillWanted()) setLoading(false);
    }
  }, [studentId, latest]);

  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  const doVoid = async () => {
    if (!voiding) return;
    if (reason.trim().length < 3) {
      toast.error(t("accounting.ledger.giveReason"));
      return;
    }
    setBusy(true);
    try {
      await apiJson(`/api/accounting/ledger/${voiding.id}/void`, { method: "POST", body: JSON.stringify({ reason: reason.trim() }) });
      toast.success(t("accounting.ledger.voided"));
      setVoiding(null);
      setReason("");
      await load();
      onChanged?.();
    } catch (e: any) {
      toast.error(e?.body?.code === "card_entry" ? t("accounting.ledger.voidCardEntry") : e.message || t("accounting.ledger.voidFailed"));
    } finally {
      setBusy(false);
    }
  };

  const st = data?.statement;
  const firstTotals = st?.totals[0];

  return (
    <>
      <Sheet open={!!studentId} onOpenChange={onOpenChange}>
        <SheetContent side="right" className="w-full sm:max-w-xl overflow-y-auto" data-testid="student-ledger">
          <SheetHeader>
            <SheetTitle>{data?.student?.name ?? t("accounting.ledger.studentAccount")}</SheetTitle>
            <SheetDescription>{data?.student?.email ?? ""}</SheetDescription>
          </SheetHeader>
          {loading && !data ? (
            <div className="space-y-3 mt-4"><Skeleton className="h-24" /><Skeleton className="h-40" /></div>
          ) : st && firstTotals ? (
            <div className="space-y-5 mt-4">
              <SponsorshipNote sponsorships={data?.sponsorships} />
              <div className="flex items-center gap-2 flex-wrap">
                <Badge variant="outline" className={STATUS_STYLE[st.status]}>{statusLabel(st.status)}</Badge>
                {st.nextDue && (
                  <span className="text-sm text-muted-foreground">
                    {st.nextDue.dueDate
                      ? t("accounting.ledger.nextDue", { amount: money(st.nextDue.amountCents, st.nextDue.currency), date: day(st.nextDue.dueDate) })
                      : t("accounting.ledger.next", { amount: money(st.nextDue.amountCents, st.nextDue.currency) })}
                  </span>
                )}
              </div>
              {st.totals.map((x) => (
                <div key={x.currency} className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
                  <Stat label={t("accounting.ledger.billed")} value={money(x.billedCents, x.currency)} />
                  <Stat label={t("accounting.statement.paid")} value={money(x.paidCents, x.currency)} tone="text-success" />
                  <Stat label={t("accounting.statement.discounts")} value={money(x.discountCents, x.currency)} />
                  <Stat label={x.creditCents > 0 ? t("accounting.statement.credit") : t("accounting.statement.outstanding")} value={money(x.creditCents > 0 ? x.creditCents : x.outstandingCents, x.currency)} tone={x.outstandingCents > 0 ? "text-destructive" : "text-success"} testId="ledger-outstanding" />
                </div>
              ))}

              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setRecordMode("payment")}><Plus className="h-4 w-4 mr-1" />{t("accounting.ledger.recordPayment")}</Button>
                <Button size="sm" variant="outline" onClick={() => setRecordMode("discount")}><Gift className="h-4 w-4 mr-1" />{t("accounting.ledger.discountWaiver")}</Button>
                <Button size="sm" variant="outline" onClick={() => setRecordMode("refund")}>{t("accounting.kind.refund")}</Button>
                {onRemind && firstTotals.outstandingCents > 0 && studentId && (
                  <Button size="sm" variant="outline" onClick={() => onRemind(studentId)}><Bell className="h-4 w-4 mr-1" />{t("accounting.ledger.remind")}</Button>
                )}
              </div>

              <section>
                <h3 className="text-sm font-semibold mb-2">{t("accounting.ledger.billed")}</h3>
                <div className="divide-y rounded-md border text-sm">
                  {st.items.length === 0 && <p className="p-3 text-muted-foreground">{t("accounting.ledger.nothingBilled")}</p>}
                  {st.items.map((i) => (
                    <div key={i.id} className="flex items-start justify-between gap-3 p-3">
                      <div className="min-w-0">
                        <p className="font-medium truncate">{itemLabel(i)}</p>
                        {i.flexible && <p className="text-xs text-primary" data-testid="ledger-flexible">{t("accounting.ledger.flexible")}</p>}
                        <p className={`text-xs ${i.overdue ? "text-destructive" : "text-muted-foreground"}`}>
                          {i.dueDate ? t(i.flexible ? "accounting.ledger.flexibleDueBy" : "accounting.ledger.dueOn", { date: day(i.dueDate) }) : t("accounting.ledger.noDueDate")}{i.overdue ? t("accounting.ledger.overdueSuffix") : ""}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="tabular-nums">{money(i.amountCents, i.currency)}</p>
                        <p className="text-xs text-muted-foreground">
                          {itemStatus(i.status)}{i.status === "partial" ? ` · ${t("accounting.ledger.left", { amount: money(i.remainingCents, i.currency) })}` : ""}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <section>
                <h3 className="text-sm font-semibold mb-2">{t("accounting.ledger.ledger")}</h3>
                <div className="divide-y rounded-md border text-sm" data-testid="ledger-entries">
                  {data.entries.length === 0 && <p className="p-3 text-muted-foreground">{t("accounting.ledger.noEntries")}</p>}
                  {data.entries.map((e) => (
                    <div key={e.id} className={`p-3 space-y-1 ${e.voidedAt ? "opacity-60" : ""}`} data-testid="ledger-entry">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className={`font-medium ${e.voidedAt ? "line-through" : ""}`}>{entryTitle(e)}</p>
                          <p className="text-xs text-muted-foreground">
                            {day(e.paidOn)}{e.receiptNumber ? ` · ${e.receiptNumber}` : ""}{e.reference ? ` · ${t("accounting.ledger.ref", { ref: e.reference })}` : ""}
                            {e.recordedByName ? ` · ${t("accounting.ledger.by", { name: e.recordedByName })}` : e.source === "stripe" ? " · Stripe" : e.source === "backfill" ? ` · ${t("accounting.ledger.imported")}` : ""}
                          </p>
                        </div>
                        <p className={`tabular-nums shrink-0 font-medium ${entryEffect(e) < 0 ? "text-success" : "text-destructive"} ${e.voidedAt ? "line-through" : ""}`}>
                          {entryEffect(e) < 0 ? "−" : "+"}{money(Math.abs(e.amountCents), e.currency)}
                        </p>
                      </div>
                      {e.note && <p className="text-xs text-muted-foreground">{e.note}</p>}
                      {e.voidedAt ? (
                        <p className="text-xs text-destructive">
                          {e.voidedByName
                            ? t("accounting.ledger.voidLineBy", { name: e.voidedByName, date: day(e.voidedAt), reason: e.voidReason })
                            : t("accounting.ledger.voidLine", { date: day(e.voidedAt), reason: e.voidReason })}
                        </p>
                      ) : (
                        <div className="flex gap-1 -ml-2">
                          {e.receiptNumber && (
                            <Button size="sm" variant="ghost" asChild>
                              <a href={`/receipts/${e.id}`} target="_blank" rel="noreferrer"><FileText className="h-3.5 w-3.5 mr-1" />{t("accounting.statement.receipt")}</a>
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" className="text-destructive" onClick={() => { setVoiding(e); setReason(""); }}>
                            <Ban className="h-3.5 w-3.5 mr-1" />{t("accounting.ledger.void")}
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>

              <section>
                <h3 className="text-sm font-semibold mb-2">{t("accounting.ledger.remindersSent")}</h3>
                <div className="divide-y rounded-md border text-sm">
                  {data.reminders.length === 0 && <p className="p-3 text-muted-foreground">{t("accounting.ledger.noReminders")}</p>}
                  {data.reminders.map((r) => (
                    <div key={r.id} className="p-3 flex items-start justify-between gap-3">
                      <div>
                        <p>{day(r.sentAt)} {formatDate(r.sentAt, { hour: "2-digit", minute: "2-digit" })}{r.sentByName ? ` · ${r.sentByName}` : ""}</p>
                        <p className="text-xs text-muted-foreground">
                          {r.channels.map((c) => channelLabel(c, r.parentsNotified)).join(", ") || "—"}
                          {r.emailStatus && r.emailStatus !== "sent" ? ` · ${t("accounting.ledger.emailStatus", { status: r.emailStatus.replace("_", " ") })}` : ""}
                        </p>
                      </div>
                      <p className="tabular-nums shrink-0">{money(r.balanceCents, r.currency)}</p>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          ) : failed && !data ? (
            <div className="mt-4"><LoadFailed onRetry={() => void load()} /></div>
          ) : null}
        </SheetContent>
      </Sheet>

      <RecordPaymentDialog
        open={recordMode !== null}
        onOpenChange={(o) => !o && setRecordMode(null)}
        studentId={studentId}
        studentName={data?.student?.name}
        initialMode={recordMode ?? "payment"}
        onRecorded={() => {
          load();
          onChanged?.();
        }}
      />

      <Dialog open={!!voiding} onOpenChange={(o) => !o && setVoiding(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("accounting.ledger.voidTitle")}</DialogTitle>
            <DialogDescription>
              {voiding ? t("accounting.ledger.voidWhat", { entry: entryTitle(voiding), amount: money(Math.abs(voiding.amountCents), voiding.currency), date: day(voiding.paidOn) }) : ""}{" "}
              {t("accounting.ledger.voidExplain")}
            </DialogDescription>
          </DialogHeader>
          <div>
            <Label htmlFor="void-reason">{t("accounting.ledger.reason")}</Label>
            <Textarea id="void-reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("accounting.ledger.reasonPlaceholder")} />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setVoiding(null)}>{t("common.cancel")}</Button>
            <Button variant="destructive" onClick={doVoid} disabled={busy}>{t("accounting.ledger.voidEntry")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Stat({ label, value, tone, testId }: { label: string; value: string; tone?: string; testId?: string }) {
  return (
    <div className="rounded-md border p-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`font-semibold tabular-nums ${tone ?? ""}`} data-testid={testId}>{value}</p>
    </div>
  );
}
