import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Bell, CheckCircle2, Loader2, Mail, AlertTriangle } from "lucide-react";
import { apiJson } from "./shared";
import { Rich } from "./Rich";
import { t } from "@/i18n";

const NOTE_MAX = 500;

interface Preview {
  eligible: number;
  skippedRecent: number;
  skippedNoBalance: number;
  emailEnabled: boolean;
  onlinePayments: boolean;
  sample: { studentName: string; subject: string; text: string } | null;
}

export interface SendSummary {
  requested: number;
  sent: number;
  emailed: number;
  inApp: number;
  parentsNotified: number;
  failed: number;
  skippedRecent: number;
  skippedNoBalance: number;
  emailEnabled: boolean;
  results: { studentId: string; studentName: string; outcome: string; error?: string }[];
}

/**
 * Confirm-then-send for balance reminders. Shows how many will go out and a
 * sample of the real message, lets the admin add a short note and choose to
 * copy parents, then sends everything in one request and shows the result.
 */
export function BulkRemindDialog({
  studentIds,
  title,
  onOpenChange,
  onSent,
}: {
  studentIds: string[] | null;
  title?: string;
  onOpenChange: (open: boolean) => void;
  onSent?: (s: SendSummary) => void;
}) {
  const open = !!studentIds && studentIds.length > 0;
  const [note, setNote] = useState("");
  const [notifyParents, setNotifyParents] = useState(false);
  const [override, setOverride] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [summary, setSummary] = useState<SendSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSummary(null);
    setError(null);
  }, [open, studentIds]);

  useEffect(() => {
    if (!open) return;
    let wanted = true; // a slower answer for other students or another note is not this message
    const timer = setTimeout(() => {
      setLoading(true);
      apiJson<Preview>("/api/accounting/reminders/preview", {
        method: "POST",
        body: JSON.stringify({ studentIds, note, override }),
      })
        .then((p) => { if (wanted) { setPreview(p); setError(null); } })
        .catch((e) => { if (wanted) setError(e.message); })
        .finally(() => { if (wanted) setLoading(false); });
    }, note ? 350 : 0);
    return () => { wanted = false; clearTimeout(timer); };
  }, [open, studentIds, note, override]);

  const send = async () => {
    setSending(true);
    setError(null);
    try {
      const s = await apiJson<SendSummary>("/api/accounting/reminders/send", {
        method: "POST",
        body: JSON.stringify({ studentIds, note, notifyParents, override }),
      });
      setSummary(s);
      onSent?.(s);
    } catch (e: any) {
      setError(e.message || t("accounting.remind.sendFailed"));
    } finally {
      setSending(false);
    }
  };

  const close = () => {
    onOpenChange(false);
    setNote("");
    setNotifyParents(false);
    setOverride(false);
    setPreview(null);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" data-testid="bulk-remind-dialog">
        <DialogHeader>
          <DialogTitle>{summary ? t("accounting.remind.sentTitle") : title ?? t("accounting.remind.defaultTitle")}</DialogTitle>
          {!summary && (
            <DialogDescription>
              {t("accounting.remind.description")}
            </DialogDescription>
          )}
        </DialogHeader>

        {summary ? (
          <div className="space-y-3" data-testid="remind-summary">
            <div className="grid grid-cols-3 gap-2 text-center">
              <SummaryStat icon={<CheckCircle2 className="h-4 w-4 text-success" />} label={t("accounting.remind.reminded")} value={summary.sent} />
              <SummaryStat icon={<Mail className="h-4 w-4 text-primary" />} label={t("accounting.remind.emailsSent")} value={summary.emailed} />
              <SummaryStat icon={<AlertTriangle className="h-4 w-4 text-destructive" />} label={t("accounting.remind.failed")} value={summary.failed} />
            </div>
            <ul className="text-sm text-muted-foreground list-disc pl-5 space-y-1">
              {summary.parentsNotified > 0 && <li>{t("accounting.remind.parentNotifications", { count: summary.parentsNotified })}</li>}
              {summary.skippedRecent > 0 && <li>{t("accounting.remind.skippedRecent", { count: summary.skippedRecent })}</li>}
              {summary.skippedNoBalance > 0 && <li>{t("accounting.remind.skippedNoBalance", { count: summary.skippedNoBalance })}</li>}
              {!summary.emailEnabled && <li>{t("accounting.remind.inAppOnlySent")}</li>}
            </ul>
            {summary.results.filter((r) => r.outcome === "failed").length > 0 && (
              <div className="rounded-md border border-destructive/30 p-2 text-sm">
                {summary.results.filter((r) => r.outcome === "failed").map((r) => (
                  <p key={r.studentId}>{r.studentName}: {r.error}</p>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {loading && !preview ? (
              <Skeleton className="h-32" />
            ) : preview ? (
              <>
                <p className="text-sm" data-testid="remind-count">
                  <Rich text={t("accounting.remind.willRemind", { count: preview.eligible })} tags={{ b: (s) => <strong>{s}</strong> }} />
                  {preview.skippedRecent > 0 && <> {t("accounting.remind.willSkipRecent", { count: preview.skippedRecent })}</>}
                  {preview.skippedNoBalance > 0 && <> {t("accounting.remind.willSkipNoBalance", { count: preview.skippedNoBalance })}</>}
                </p>
                {preview.sample && (
                  <div className="rounded-md border bg-muted/40 p-3 text-sm" data-testid="remind-sample">
                    <p className="text-xs text-muted-foreground mb-1">{t("accounting.remind.sampleFor", { name: preview.sample.studentName })}</p>
                    <p className="font-medium mb-1">{preview.sample.subject}</p>
                    <p className="whitespace-pre-wrap break-words">{preview.sample.text}</p>
                  </div>
                )}
                {!preview.emailEnabled && (
                  <p className="text-xs text-warning">{t("accounting.remind.inAppOnlyWill")}</p>
                )}
              </>
            ) : null}
            <div>
              <Label htmlFor="remind-note">{t("accounting.remind.addNote")} <span className="text-muted-foreground font-normal">{t("accounting.remind.optionalParen")}</span></Label>
              <Textarea id="remind-note" rows={3} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("accounting.remind.notePlaceholder")} />
              <p className="text-xs text-muted-foreground text-right">{note.length}/{NOTE_MAX}</p>
            </div>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox checked={notifyParents} onCheckedChange={(v) => setNotifyParents(v === true)} aria-label={t("accounting.remind.notifyParents")} />
              {t("accounting.remind.notifyParents")}
            </label>
            {(preview?.skippedRecent ?? 0) > 0 || override ? (
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={override} onCheckedChange={(v) => setOverride(v === true)} aria-label={t("accounting.remind.includeRecent")} />
                {t("accounting.remind.includeRecent")}
              </label>
            ) : null}
            {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          </div>
        )}

        <DialogFooter className="gap-2">
          {summary ? (
            <Button onClick={close}>{t("common.done")}</Button>
          ) : (
            <>
              <Button variant="outline" onClick={close}>{t("common.cancel")}</Button>
              <Button onClick={send} disabled={sending || loading || !preview || preview.eligible === 0}>
                {sending ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Bell className="h-4 w-4 mr-1.5" />}
                {preview ? t("accounting.remind.sendN", { count: preview.eligible }) : t("accounting.remind.sendAll")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SummaryStat({ icon, label, value }: { icon: React.ReactNode; label: string; value: number }) {
  return (
    <div className="rounded-md border p-2">
      <div className="flex items-center justify-center gap-1 text-xs text-muted-foreground">{icon}{label}</div>
      <p className="text-xl font-semibold tabular-nums">{value}</p>
    </div>
  );
}
