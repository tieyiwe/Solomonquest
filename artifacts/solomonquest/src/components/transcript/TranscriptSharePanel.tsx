import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Link2, Share2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { authedApi } from "@/lib/authedApi";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { t } from "@/i18n";
import { formatDate, formatRelative } from "@/i18n/format";

export interface TranscriptShare {
  id: string;
  label: string | null;
  createdAt: string | null;
  expiresAt: string | null;
  viewCount: number;
  lastViewedAt: string | null;
}

const EXPIRY_CHOICES = [7, 30, 90, 365] as const;
const shortDate = { year: "numeric", month: "short", day: "numeric" } as const;

function shareLink(code: string): string {
  return `${window.location.origin}/transcript?code=${encodeURIComponent(code)}`;
}

async function copyText(text: string, okKey: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(t(okKey));
  } catch {
    toast.error(t("student.transcript.share.copyFailed"));
  }
}

/**
 * "Share my transcript": create share codes (shown once), list live ones
 * with their views and expiry, revoke. `studentId` lets an admin page
 * manage a student's codes (the API checks the admin's school).
 */
export function TranscriptSharePanel({
  studentId,
  title,
  description,
}: {
  studentId?: string;
  /** Override the student-facing wording ("Share my transcript"), e.g. on the admin page. */
  title?: string;
  description?: string;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["transcript-shares", studentId ?? "me"];
  const qs = studentId ? `?studentId=${encodeURIComponent(studentId)}` : "";

  const [label, setLabel] = useState("");
  const [days, setDays] = useState<string>("30");
  const [created, setCreated] = useState<{ code: string; label: string | null } | null>(null);
  const [revoking, setRevoking] = useState<TranscriptShare | null>(null);

  const { data, isLoading, isError } = useQuery<{ shares: TranscriptShare[] }>({
    queryKey,
    queryFn: () => authedApi(`/transcripts/shares${qs}`),
  });

  const create = useMutation({
    mutationFn: () =>
      authedApi<{ code: string; share: TranscriptShare }>("/transcripts/shares", {
        method: "POST",
        body: JSON.stringify({
          label: label.trim() || undefined,
          expiresInDays: Number(days),
          ...(studentId ? { studentId } : {}),
        }),
      }),
    onSuccess: (res) => {
      setCreated({ code: res.code, label: res.share.label });
      setLabel("");
      queryClient.invalidateQueries({ queryKey });
    },
    onError: () => toast.error(t("student.transcript.share.createFailed")),
  });

  const revoke = useMutation({
    mutationFn: (id: string) => authedApi(`/transcripts/shares/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => {
      toast.success(t("student.transcript.share.revoked"));
      queryClient.invalidateQueries({ queryKey });
    },
    onError: () => toast.error(t("student.transcript.share.revokeFailed")),
  });

  const shares = data?.shares ?? [];

  return (
    <Card className="print:hidden">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Share2 className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
          {title ?? t("student.transcript.share.title")}
        </CardTitle>
        <CardDescription>{description ?? t("student.transcript.share.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {created ? (
          <div className="rounded-lg border-2 border-primary/30 bg-primary/5 p-4 space-y-3" role="status">
            <div>
              <p className="text-sm font-medium">
                {created.label
                  ? t("student.transcript.share.newCodeFor", { label: created.label })
                  : t("student.transcript.share.newCode")}
              </p>
              <p className="mt-1 font-mono text-2xl sm:text-3xl font-bold tracking-[0.15em] break-all select-all">{created.code}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t("student.transcript.share.onlyOnce")}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => copyText(created.code, "student.transcript.share.codeCopied")}>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                {t("student.transcript.share.copyCode")}
              </Button>
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => copyText(shareLink(created.code), "student.transcript.share.linkCopied")}>
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                {t("student.transcript.share.copyLink")}
              </Button>
              <Button size="sm" className="gap-1.5 sm:ml-auto" onClick={() => setCreated(null)}>
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                {t("common.done")}
              </Button>
            </div>
          </div>
        ) : (
          <form
            className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
          >
            <div className="space-y-1.5 min-w-0">
              <Label htmlFor="share-label">
                {t("student.transcript.share.label")}{" "}
                <span className="font-normal text-muted-foreground text-xs">{t("common.optional")}</span>
              </Label>
              <Input
                id="share-label"
                value={label}
                maxLength={120}
                placeholder={t("student.transcript.share.labelPlaceholder")}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="share-expiry">{t("student.transcript.share.expiresIn")}</Label>
              <Select value={days} onValueChange={setDays}>
                <SelectTrigger id="share-expiry" className="sm:w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EXPIRY_CHOICES.map((d) => (
                    <SelectItem key={d} value={String(d)}>
                      {t("student.transcript.share.days", { count: d })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button type="submit" disabled={create.isPending} className="gap-1.5">
              <Share2 className="h-4 w-4" aria-hidden="true" />
              {create.isPending ? t("student.transcript.share.creating") : t("student.transcript.share.create")}
            </Button>
          </form>
        )}

        <div>
          <h3 className="text-sm font-semibold mb-2">{t("student.transcript.share.activeTitle")}</h3>
          {isLoading ? (
            <Skeleton className="h-14 w-full" />
          ) : isError && !data ? (
            <p role="alert" className="text-sm text-destructive">{t("student.transcript.share.loadFailed")}</p>
          ) : shares.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("student.transcript.share.none")}</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {shares.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{s.label || t("student.transcript.share.untitled")}</p>
                    <p className="text-xs text-muted-foreground">
                      {[
                        t("student.transcript.share.expires", { date: formatDate(s.expiresAt, shortDate) }),
                        t("student.transcript.share.views", { count: s.viewCount }),
                        s.lastViewedAt ? t("student.transcript.share.lastViewed", { when: formatRelative(s.lastViewedAt) }) : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="shrink-0 gap-1.5 text-destructive hover:text-destructive"
                    onClick={() => setRevoking(s)}
                    disabled={revoke.isPending}
                    aria-label={t("student.transcript.share.revoke")}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">{t("student.transcript.share.revoke")}</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>

      <AlertDialog open={!!revoking} onOpenChange={(open) => !open && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("student.transcript.share.revokeTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("student.transcript.share.revokeBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (revoking) revoke.mutate(revoking.id);
                setRevoking(null);
              }}
            >
              {t("student.transcript.share.revoke")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
