import { useState } from "react";
import { CheckCircle2, ChevronRight, Download, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BulkActionBar } from "@/components/bulk/BulkActionBar";
import { BulkRunDialog, postBulk, type BulkItem, type BulkItemResult } from "@/components/bulk/BulkRunDialog";
import type { BulkSelection } from "@/components/bulk/useBulkSelection";
import { downloadCsv } from "@/lib/authedApi";
import { formatDate } from "@/i18n/format";
import { t } from "@/i18n";

export interface BulkApplication {
  id: string;
  status: string;
  applicantName?: string | null;
  applicantEmail?: string | null;
  programName?: string | null;
  feeStatus?: string | null;
  createdAt?: string | null;
}

const MOVE_TO = ["received", "under_review", "finalizing"] as const;

/**
 * Admissions bulk bar: move to a review stage, approve, decline with one
 * reason, export. Approvals go through the normal approval one by one on the
 * server (fee rule, transfer check, enrolment, tuition, congratulations
 * email for each); the ones that need a decision are skipped with the reason.
 */
export function AdmissionsBulkActions({
  apps,
  selection,
  onFinished,
}: {
  apps: BulkApplication[];
  selection: BulkSelection;
  onFinished: () => void;
}) {
  const [action, setAction] = useState<null | "move" | "approve" | "decline">(null);
  const [items, setItems] = useState<BulkItem[]>([]);
  const [moveTo, setMoveTo] = useState("");
  const [reason, setReason] = useState("");
  const byId = new Map(apps.map((a) => [a.id, a]));
  const label = (a: BulkApplication) => a.applicantName || a.applicantEmail || t("admin.admissions.unknown");

  const open = (a: "move" | "approve" | "decline") => {
    setItems(selection.selectedIds.map((id) => ({ id, label: byId.get(id) ? label(byId.get(id)!) : id })));
    setMoveTo("");
    setReason("");
    setAction(a);
  };
  const exportSelected = () =>
    downloadCsv("applications-selected.csv", [
      [t("bulk.admissions.csvName"), t("bulk.admissions.csvEmail"), t("bulk.admissions.csvProgram"), t("bulk.admissions.csvStatus"), t("bulk.admissions.csvFee"), t("bulk.admissions.csvSubmitted")],
      ...selection.selectedIds
        .map((id) => byId.get(id))
        .filter((a): a is BulkApplication => !!a)
        .map((a) => [
          a.applicantName ?? "",
          a.applicantEmail ?? "",
          a.programName ?? "",
          t(`admin.admissions.status.${a.status === "submitted" ? "received" : a.status}`),
          !a.feeStatus || a.feeStatus === "not_required" ? t("admin.admissions.free") : t(`admin.admissions.fee.${a.feeStatus}`),
          a.createdAt ? formatDate(a.createdAt) : "",
        ]),
    ]);

  const emailNote = (results: BulkItemResult[]) => {
    const sent = results.filter((r) => r.outcome === "done" && r.detail?.email === "sent").length;
    const failed = results.filter((r) => r.outcome === "done" && r.detail?.email === "failed").length;
    if (!sent && !failed) return null;
    return (
      <p className="text-sm text-muted-foreground" data-testid="bulk-email-note">
        {t("bulk.admissions.emailsSent", { count: sent })}
        {failed > 0 ? ` ${t("bulk.admissions.emailsFailed", { count: failed })}` : ""}
      </p>
    );
  };

  const common = {
    open: action !== null,
    onOpenChange: (o: boolean) => !o && setAction(null),
    items,
    onFinished: () => {
      selection.clear();
      onFinished();
    },
  };
  return (
    <>
      <BulkActionBar selection={selection} label={t("bulk.admissions.barLabel")}>
        <Button size="sm" variant="outline" className="rounded-full" onClick={() => open("move")} data-testid="bulk-admissions-move">
          <ChevronRight className="mr-1.5 h-4 w-4" />{t("bulk.admissions.moveTo")}
        </Button>
        <Button size="sm" className="rounded-full" onClick={() => open("approve")} data-testid="bulk-admissions-approve">
          <CheckCircle2 className="mr-1.5 h-4 w-4" />{t("bulk.admissions.approve")}
        </Button>
        <Button size="sm" variant="outline" className="rounded-full text-destructive hover:text-destructive" onClick={() => open("decline")} data-testid="bulk-admissions-decline">
          <XCircle className="mr-1.5 h-4 w-4" />{t("bulk.admissions.decline")}
        </Button>
        <Button size="sm" variant="outline" className="rounded-full" onClick={exportSelected} data-testid="bulk-admissions-export">
          <Download className="mr-1.5 h-4 w-4" />{t("bulk.admissions.export")}
        </Button>
      </BulkActionBar>

      {action === "move" && (
        <BulkRunDialog
          {...common}
          title={t("bulk.admissions.moveTitle", { count: items.length })}
          description={t("bulk.admissions.moveDesc")}
          confirmLabel={t("bulk.admissions.moveConfirm", { count: items.length })}
          canRun={!!moveTo}
          run={postBulk("/bulk/applications/status", { status: moveTo })}
        >
          <div className="space-y-1.5">
            <Label htmlFor="bulk-move-to">{t("bulk.admissions.newStatus")}</Label>
            <Select value={moveTo} onValueChange={setMoveTo}>
              <SelectTrigger id="bulk-move-to" data-testid="bulk-move-select"><SelectValue placeholder={t("bulk.admissions.chooseStatus")} /></SelectTrigger>
              <SelectContent>
                {MOVE_TO.map((s) => <SelectItem key={s} value={s}>{t(`admin.admissions.status.${s}`)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </BulkRunDialog>
      )}
      {action === "approve" && (
        <BulkRunDialog
          {...common}
          title={t("bulk.admissions.approveTitle", { count: items.length })}
          description={
            <ul className="list-disc space-y-1 pl-5">
              <li>{t("bulk.admissions.approveEach")}</li>
              <li>{t("bulk.admissions.approveFee")}</li>
              <li>{t("bulk.admissions.approveTransfer")}</li>
            </ul>
          }
          confirmLabel={t("bulk.admissions.approveConfirm", { count: items.length })}
          doneLabel={t("bulk.admissions.approved")}
          run={postBulk("/bulk/applications/status", { status: "approved" })}
          summaryExtra={emailNote}
        />
      )}
      {action === "decline" && (
        <BulkRunDialog
          {...common}
          destructive
          title={t("bulk.admissions.declineTitle", { count: items.length })}
          description={t("bulk.admissions.declineDesc")}
          confirmLabel={t("bulk.admissions.declineConfirm", { count: items.length })}
          doneLabel={t("bulk.admissions.declined")}
          run={postBulk("/bulk/applications/status", { status: "rejected", ...(reason.trim() ? { rejectionReason: reason.trim() } : {}) })}
        >
          <div className="space-y-1.5">
            <Label htmlFor="bulk-decline-reason">
              {t("bulk.admissions.reason")} <span className="font-normal text-muted-foreground">{t("bulk.admissions.optional")}</span>
            </Label>
            <Textarea id="bulk-decline-reason" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("bulk.admissions.reasonPlaceholder")} data-testid="bulk-decline-reason" />
          </div>
        </BulkRunDialog>
      )}
    </>
  );
}
