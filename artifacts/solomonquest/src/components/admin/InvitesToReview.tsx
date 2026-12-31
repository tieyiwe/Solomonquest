import { useState } from "react";
import { AlertTriangle, Loader2, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiJson } from "@/lib/apiClient";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";
import { roleText } from "@/pages/admin/i18nHelpers";

/** An open invitation whose sender can't invite anyone here any more (GET /invitations, lib/inviteSenders.ts). */
export interface InviteToReview {
  id: string;
  email: string;
  role: string;
  created_at: string;
  held?: boolean;
  sender: string | null;
  why: "deleted" | "removed" | "not_admin" | "suspended";
}

/** "Ada Second, no longer an admin" */
export const senderGone = (i: InviteToReview): string => t(`admin.inviteReview.why.${i.why}`, { name: i.sender ?? t("admin.inviteReview.someone") });

const KEEP_AT_ONCE = 500;

/**
 * Above the invitations: those a former admin left open. Every admin sees
 * them and may cancel them, as any invitation; only the owner keeps them, and
 * is then the one who sent them.
 */
export function InvitesToReview({ review, canKeep, onCancel, onChanged }: {
  /** null: it couldn't be looked up. */
  review: InviteToReview[] | null;
  canKeep: boolean;
  onCancel: (invites: InviteToReview[]) => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  if (review === null) return <p role="alert" className="border-b px-4 py-3 text-sm text-destructive" data-testid="invites-review-failed">{t("admin.inviteReview.failed")}</p>;
  if (!review.length) return null;
  const admins = review.filter((i) => i.role === "admin").length;

  const keep = async (key: string, ids: string[]) => {
    setBusy(key);
    let kept = 0;
    try {
      for (let i = 0; i < ids.length; i += KEEP_AT_ONCE) {
        kept += (await apiJson<{ kept: string[] }>("/api/invitations/keep", { method: "POST", json: { ids: ids.slice(i, i + KEEP_AT_ONCE) } })).kept.length;
      }
      // Fewer: somebody cancelled or accepted one meanwhile. The list says what is left.
      if (kept) toast.success(t("admin.inviteReview.kept", { count: kept }));
      else toast.info(t("admin.inviteReview.keptNone"));
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  return (
    <section
      aria-labelledby="invites-review-title"
      className={`m-4 rounded-lg border p-4 ${admins ? "border-destructive/50 bg-destructive/5" : "border-warning/40 bg-warning/5"}`}
      data-testid="invites-review"
    >
      <h3 id="invites-review-title" className="flex items-start gap-2 text-sm font-semibold">
        <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${admins ? "text-destructive" : "text-warning"}`} aria-hidden="true" />
        {t("admin.inviteReview.title", { count: review.length })}
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">{canKeep ? t("admin.inviteReview.desc") : t("admin.inviteReview.descAdmin")}</p>
      {admins > 0 && (
        <p role="alert" className="mt-2 flex items-start gap-2 text-sm font-semibold text-destructive" data-testid="invites-review-admin">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {t("admin.inviteReview.adminRole", { count: admins })}
        </p>
      )}
      <ul className="mt-3 max-h-80 divide-y overflow-y-auto rounded-md border bg-card">
        {review.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2" data-testid={`invite-review-${i.email}`}>
            <div className="min-w-0 text-sm">
              <p className="flex flex-wrap items-center gap-2">
                <span className="break-all font-medium">{i.email}</span>
                <Badge variant="outline" className={i.role === "admin" ? "border-destructive/50 bg-destructive/10 text-destructive" : ""}>{roleText(i.role)}</Badge>
              </p>
              <p className="text-xs text-muted-foreground">
                {senderGone(i)} · {i.held ? t("onboard.invites.notSent") : t("admin.inviteReview.sentOn", { date: formatDate(i.created_at) })}
              </p>
            </div>
            <div className="flex gap-2">
              {canKeep && (
                <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void keep(i.id, [i.id])} aria-label={t("admin.inviteReview.keepFor", { email: i.email })}>
                  {busy === i.id && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
                  {t("admin.inviteReview.keep")}
                </Button>
              )}
              <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" disabled={busy !== null} onClick={() => onCancel([i])} aria-label={t("admin.inviteReview.cancelFor", { email: i.email })}>
                {t("admin.inviteReview.cancel")}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {review.length > 1 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {canKeep && (
            <Button size="sm" disabled={busy !== null} onClick={() => void keep("all", review.map((i) => i.id))} data-testid="invites-review-keep-all">
              {busy === "all" && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
              {t("admin.inviteReview.keepAll", { count: review.length })}
            </Button>
          )}
          <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" disabled={busy !== null} onClick={() => onCancel(review)} data-testid="invites-review-cancel-all">
            {t("admin.inviteReview.cancelAll", { count: review.length })}
          </Button>
        </div>
      )}
    </section>
  );
}
