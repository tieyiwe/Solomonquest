import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  CreditCard,
  Eye,
  KeyRound,
  Link2,
  Loader2,
  Mail,
  RefreshCw,
  UserRound,
} from "lucide-react";
import { api } from "@/lib/admissions";
import { bcp47, getLocale, SUPPORTED_LANGUAGES, t } from "@/i18n";
import { formatMoneyCents } from "@/i18n/format";

/** GET /applications/:id/admission and the approval response's `admission`. */
export interface AdmissionSummary {
  applicationId: string;
  status: string;
  student: { id: string; name: string; email: string | null; role: string | null };
  school: { id: string; name: string };
  program: { id: string; name: string } | null;
  enrolment: { courseCount: number; courses: { id: string; title: string }[] };
  tuition: { amountCents: number; currency: string; installmentCount: number | null; flexible?: boolean } | null;
  email: {
    status: "sent" | "failed" | null;
    sentAt: string | null;
    error: string | null;
    to: string | null;
    locale: string | null;
    accountKind: "sign_in" | "set_up" | null;
  };
}

export interface CongratsEmailResult {
  status: "sent" | "failed";
  error?: string;
  to?: string | null;
  locale?: string;
  accountKind?: "sign_in" | "set_up";
  warning?: string;
}

/** What the dialog shows: the summary plus what this particular approval did. */
export interface AdmissionResult {
  admission: AdmissionSummary;
  congratsEmail?: CongratsEmailResult | null;
  profile?: { action: "make_student" | "keep_role" | "add_student"; role: string | null; movedFromOtherSchool: boolean } | null;
  tuitionOutcome?: string | null;
  alreadyApproved?: boolean;
}

interface AccountLinkResponse {
  kind: "sign_in" | "set_up";
  url: string;
  expiresInHours: number | null;
  email: string;
  warning?: string;
}

function languageName(code: string | null | undefined): string {
  if (!code) return "";
  try {
    const name = new Intl.DisplayNames([bcp47(getLocale())], { type: "language" }).of(code);
    if (name) return name.charAt(0).toLocaleUpperCase(bcp47(getLocale())) + name.slice(1);
  } catch {
    // older browsers: fall through
  }
  return SUPPORTED_LANGUAGES.find((l) => l.code === code)?.nativeLabel ?? code;
}

function Row({
  icon: Icon,
  tone = "default",
  title,
  children,
  testId,
}: {
  icon: React.ElementType;
  tone?: "default" | "warn";
  title: React.ReactNode;
  children?: React.ReactNode;
  testId?: string;
}) {
  return (
    <li className="flex gap-3 px-4 py-3.5 sm:px-5" data-testid={testId}>
      <span
        aria-hidden="true"
        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
          tone === "warn" ? "bg-destructive/10 text-destructive" : "bg-muted text-foreground/70"
        }`}
      >
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className={`text-sm font-medium leading-snug break-words ${tone === "warn" ? "text-destructive" : "text-foreground"}`}>{title}</p>
        {children && <div className="mt-1 text-[13px] leading-relaxed text-muted-foreground break-words">{children}</div>}
      </div>
    </li>
  );
}

/**
 * Shown right after an admin approves an application (and from the panel of
 * an approved one): who was admitted, what happened (courses, tuition, the
 * congratulations email and the account step it carried), and the follow-ups
 * (copy a fresh account link, resend, preview the email, view the student).
 */
export function AdmissionConfirmedDialog({
  result,
  open,
  onOpenChange,
  onUpdated,
  onViewStudent,
}: {
  result: AdmissionResult | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated?: (result: AdmissionResult) => void;
  onViewStudent?: (studentId: string) => void;
}) {
  const [view, setView] = useState<"summary" | "preview">("summary");
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [busy, setBusy] = useState<null | "resend" | "copy" | "preview">(null);
  const [copied, setCopied] = useState<AccountLinkResponse | null>(null);
  const [manualCopy, setManualCopy] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setView("summary");
      setPreview(null);
      setCopied(null);
      setManualCopy(null);
    }
  }, [open]);

  if (!result) return null;
  const a = result.admission;
  const email = a.email;
  const live = result.congratsEmail ?? null;
  const emailStatus = live?.status ?? email.status;
  const emailError = live?.error ?? email.error;
  const emailTo = live?.to ?? email.to ?? a.student.email;
  const emailLocale = live?.locale ?? email.locale;
  const accountKind = live?.accountKind ?? email.accountKind;
  const studentName = a.student.name || a.student.email || t("admin.admissions.confirm.theStudent");
  const tuitionCreated = !!a.tuition && a.tuition.amountCents > 0;

  const resend = async () => {
    setBusy("resend");
    try {
      const r = await api<{ congratsEmail: CongratsEmailResult; admission: AdmissionSummary }>(
        `/applications/${a.applicationId}/resend-congratulations`,
        { method: "POST" },
      );
      toast.success(t("admin.admissions.congratsSent"));
      setPreview(null);
      onUpdated?.({ ...result, admission: r.admission, congratsEmail: r.congratsEmail });
    } catch (err) {
      const body = (err as { body?: { congratsEmail?: CongratsEmailResult; admission?: AdmissionSummary } }).body;
      toast.error(t("admin.admissions.emailFailed", { error: (err as Error).message }));
      if (body?.admission) onUpdated?.({ ...result, admission: body.admission, congratsEmail: body.congratsEmail ?? null });
    } finally {
      setBusy(null);
    }
  };

  const copyLink = async () => {
    setBusy("copy");
    setManualCopy(null);
    try {
      const link = await api<AccountLinkResponse>(`/applications/${a.applicationId}/account-link`, { method: "POST" });
      setCopied(link);
      try {
        await navigator.clipboard.writeText(link.url);
        toast.success(t("admin.admissions.confirm.linkCopied"));
      } catch {
        // No clipboard permission (or an insecure context): show it to copy by hand.
        setManualCopy(link.url);
      }
    } catch (err) {
      toast.error((err as Error).message || t("admin.admissions.confirm.linkFailed"));
    } finally {
      setBusy(null);
    }
  };

  const openPreview = async () => {
    if (preview) {
      setView("preview");
      return;
    }
    setBusy("preview");
    try {
      const p = await api<{ subject: string; html: string }>(`/applications/${a.applicationId}/congratulations-email`);
      setPreview(p);
      setView("preview");
    } catch (err) {
      toast.error((err as Error).message || t("admin.admissions.confirm.previewFailed"));
    } finally {
      setBusy(null);
    }
  };

  const action = "h-auto min-h-11 whitespace-normal py-2 min-w-0 w-full justify-start text-left gap-2 rounded-xl px-3.5 text-[13px] sm:text-sm font-medium";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-xl gap-0 overflow-x-hidden p-0 sm:rounded-2xl"
        data-testid="admission-confirmed"
        // Opened from the application panel, whose Approve button is gone by
        // now: handing focus back would land outside the panel and close it.
        onCloseAutoFocus={(e) => e.preventDefault()}
        {...(view === "preview" ? { "aria-describedby": undefined } : {})}
      >
        {view === "preview" && preview ? (
          <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
            <div className="flex items-center gap-2 border-b px-3 py-2.5 pr-12">
              <Button variant="ghost" size="sm" className="h-10 gap-1.5 rounded-full" onClick={() => setView("summary")}>
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                {t("admin.admissions.confirm.backToSummary")}
              </Button>
            </div>
            <div className="border-b px-4 py-3 sm:px-5">
              <DialogTitle className="text-sm font-semibold leading-snug break-words">{preview.subject}</DialogTitle>
              {emailTo && (
                <p className="mt-0.5 text-xs text-muted-foreground break-all">{t("admin.admissions.confirm.toLine", { email: emailTo })}</p>
              )}
            </div>
            {/* The exact HTML the student got, fully sandboxed: no scripts, no same-origin access. */}
            <iframe
              title={t("admin.admissions.confirm.previewTitle")}
              sandbox=""
              srcDoc={preview.html}
              className="h-[65dvh] w-full bg-white"
              data-testid="admission-email-preview"
            />
          </div>
        ) : (
          <div>
            {/* Header */}
            <div className="border-b bg-muted/30 px-5 pb-5 pt-6 pr-12 sm:px-7 sm:pt-7">
              <span
                aria-hidden="true"
                className="flex h-11 w-11 items-center justify-center rounded-full bg-gold text-gold-foreground shadow-sm"
              >
                <Check className="h-5 w-5" strokeWidth={2.5} />
              </span>
              <p className="sq-label mt-4 text-muted-foreground">
                {result.alreadyApproved ? t("admin.admissions.confirm.eyebrowAlready") : t("admin.admissions.confirm.eyebrow")}
              </p>
              <DialogTitle className="mt-1.5 font-serif text-[1.55rem] font-medium leading-tight tracking-tight text-foreground sm:text-[1.85rem] break-words">
                {t("admin.admissions.confirm.title", { name: studentName, school: a.school.name || t("admin.admissions.confirm.yourSchool") })}
              </DialogTitle>
              <DialogDescription className="mt-1.5 text-sm text-muted-foreground">
                {a.program ? a.program.name : t("admin.admissions.generalAdmission")}
                {result.alreadyApproved ? ` · ${t("admin.admissions.confirm.nothingRepeated")}` : ""}
              </DialogDescription>
            </div>

            {/* What happened */}
            <ul className="divide-y divide-border/70" data-testid="admission-outcome">
              <Row
                icon={BookOpen}
                testId="outcome-enrolment"
                title={
                  a.enrolment.courseCount > 0
                    ? a.program
                      ? t("admin.admissions.confirm.enrolledIn", { count: a.enrolment.courseCount, program: a.program.name })
                      : t("admin.admissions.confirm.enrolledCourses", { count: a.enrolment.courseCount })
                    : t("admin.admissions.confirm.noCourses")
                }
              >
                {a.enrolment.courseCount > 0
                  ? a.enrolment.courses.map((c) => c.title).join(" · ")
                  : t("admin.admissions.confirm.noCoursesHint")}
              </Row>
              <Row
                icon={CreditCard}
                testId="outcome-tuition"
                tone={result.tuitionOutcome === "error" ? "warn" : "default"}
                title={
                  tuitionCreated
                    ? t("admin.admissions.confirm.tuitionCreated", { amount: formatMoneyCents(a.tuition!.amountCents, a.tuition!.currency) })
                    : result.tuitionOutcome === "error"
                    ? t("admin.admissions.confirm.tuitionError")
                    : t("admin.admissions.confirm.noTuition")
                }
              >
                {tuitionCreated && a.tuition!.flexible
                  ? t("admin.admissions.confirm.flexible")
                  : tuitionCreated && a.tuition!.installmentCount && a.tuition!.installmentCount > 1
                  ? t("admin.admissions.confirm.installments", { count: a.tuition!.installmentCount })
                  : tuitionCreated
                  ? t("admin.admissions.confirm.paidInFull")
                  : result.tuitionOutcome === "error"
                  ? t("admin.admissions.confirm.tuitionErrorHint")
                  : t("admin.admissions.confirm.noTuitionHint")}
              </Row>
              <Row
                icon={Mail}
                testId="outcome-email"
                tone={emailStatus === "failed" ? "warn" : "default"}
                title={
                  emailStatus === "sent"
                    ? emailLocale
                      ? t("admin.admissions.confirm.emailSentIn", { email: emailTo ?? "", language: languageName(emailLocale) })
                      : t("admin.admissions.confirm.emailSent", { email: emailTo ?? "" })
                    : emailStatus === "failed"
                    ? t("admin.admissions.confirm.emailFailed")
                    : t("admin.admissions.confirm.emailNone")
                }
              >
                {emailStatus === "failed" && (
                  <div className="space-y-2">
                    {emailError && <p role="alert" className="text-destructive/90">{emailError}</p>}
                    <p>{t("admin.admissions.confirm.emailFailedHint")}</p>
                    <Button size="sm" variant="outline" className="h-9 rounded-full" onClick={resend} disabled={busy !== null}>
                      {busy === "resend" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
                      {t("admin.admissions.confirm.retry")}
                    </Button>
                  </div>
                )}
                {emailStatus === "sent" && t("admin.admissions.confirm.emailSentHint")}
                {live?.warning && <p className="mt-1.5 text-warning">{t("admin.admissions.confirm.setUpLinkFailed")}</p>}
              </Row>
              <Row
                icon={KeyRound}
                testId="outcome-account"
                title={
                  accountKind === "set_up"
                    ? t("admin.admissions.confirm.accountSetUp")
                    : t("admin.admissions.confirm.accountSignIn")
                }
              >
                {accountKind === "set_up" ? t("admin.admissions.confirm.accountSetUpHint") : t("admin.admissions.confirm.accountSignInHint")}
              </Row>
              {result.profile?.movedFromOtherSchool && (
                <Row icon={UserRound} title={t("admin.admissions.confirm.moved")}>
                  {t("admin.admissions.confirm.movedHint")}
                </Row>
              )}
              {result.profile?.action === "keep_role" && result.profile.role && result.profile.role !== "student" && (
                <Row icon={UserRound} title={t("admin.admissions.confirm.keptRole")}>
                  {t("admin.admissions.confirm.keptRoleHint")}
                </Row>
              )}
            </ul>

            {/* Follow-ups */}
            <div className="border-t bg-muted/20 px-4 pb-5 pt-4 sm:px-6">
              <div className="grid grid-cols-2 gap-2">
                <Button variant="outline" className={action} onClick={copyLink} disabled={busy !== null || !a.student.email}>
                  {busy === "copy" ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Link2 className="h-4 w-4 shrink-0" aria-hidden="true" />}
                  <span className="min-w-0 break-words">{t("admin.admissions.confirm.copyLink")}</span>
                </Button>
                <Button variant="outline" className={action} onClick={resend} disabled={busy !== null}>
                  {busy === "resend" ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />}
                  <span className="min-w-0 break-words">{t("admin.admissions.confirm.resend")}</span>
                </Button>
                <Button variant="outline" className={action} onClick={openPreview} disabled={busy !== null || !emailStatus}>
                  {busy === "preview" ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />}
                  <span className="min-w-0 break-words">{t("admin.admissions.confirm.preview")}</span>
                </Button>
                <Button variant="outline" className={action} onClick={() => onViewStudent?.(a.student.id)} disabled={!onViewStudent}>
                  <UserRound className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words">{t("admin.admissions.confirm.viewStudent")}</span>
                </Button>
              </div>

              {copied && (
                <div className="mt-3 rounded-xl border bg-background px-3.5 py-3 text-[13px] leading-relaxed" role="status" data-testid="copied-link">
                  <p className="font-medium text-foreground">
                    {copied.kind === "set_up" ? t("admin.admissions.confirm.copiedSetUp") : t("admin.admissions.confirm.copiedSignIn")}
                  </p>
                  <p className="mt-0.5 text-muted-foreground">
                    {copied.kind === "set_up"
                      ? t("admin.admissions.confirm.copiedSetUpHint", { count: copied.expiresInHours ?? 1 })
                      : t("admin.admissions.confirm.copiedSignInHint", { email: copied.email })}
                  </p>
                  {manualCopy && (
                    <input
                      readOnly
                      value={manualCopy}
                      aria-label={t("admin.admissions.confirm.copyManually")}
                      onFocus={(e) => e.currentTarget.select()}
                      className="mt-2 h-10 w-full rounded-lg border bg-muted/40 px-2.5 font-mono text-xs"
                    />
                  )}
                </div>
              )}

              {emailStatus === "failed" && !copied && (
                <p className="mt-3 flex items-start gap-1.5 text-xs text-muted-foreground">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
                  {t("admin.admissions.confirm.shareInstead")}
                </p>
              )}

              <Button className="mt-4 min-h-11 w-full rounded-full" onClick={() => onOpenChange(false)}>
                {t("admin.admissions.confirm.done")}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
