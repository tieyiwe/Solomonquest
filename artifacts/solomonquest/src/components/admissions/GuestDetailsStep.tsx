import { useEffect, useRef, useState } from "react";
import { useKeptState, useOnChange } from "@/lib/keptState";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "sonner";
import { ArrowRight, CheckCircle2, Loader2, Mail, ShieldCheck } from "lucide-react";
import { rich } from "@/components/public/RichText";
import { getLocale, hasKey, t } from "@/i18n";

/**
 * The first step of applying without an account: name and email, then the
 * 6-digit code we email to prove the address is theirs. Nothing creates an
 * account here: the school's approval does, and its email sets the password.
 * Server: POST /guest-applications/send-code and /verify-code.
 */

export interface GuestIdentity {
  firstName: string;
  lastName: string;
  email: string;
  /** Set once the email is confirmed: the single-use ticket that submits the application. */
  verification: { email: string; token: string } | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STATUS_KEY = "sq_application_status";

/** Keeps a guest application's status token in this tab (for the trip to Stripe and back). */
export function rememberStatusToken(token: string): void {
  try {
    sessionStorage.setItem(STATUS_KEY, token);
  } catch {
    /* private mode: the link in the email still works */
  }
}

export function recalledStatusToken(): string | null {
  try {
    return sessionStorage.getItem(STATUS_KEY);
  } catch {
    return null;
  }
}

interface ServerError {
  code?: string;
  error?: string;
  attemptsLeft?: number;
  retryAfterSeconds?: number;
}

/** The server's answer in the reader's language. */
export function guestErrorText(status: number, body: ServerError): string {
  const code = body.code ?? (status === 429 ? "rate_limited" : "");
  if (code === "wrong_code") return t("schoolSite.guest.errors.wrong_code", { count: body.attemptsLeft ?? 0 });
  if (code === "code_cooldown") return t("schoolSite.guest.errors.code_cooldown", { seconds: body.retryAfterSeconds ?? 60 });
  if (code && hasKey(`schoolSite.guest.errors.${code}`)) return t(`schoolSite.guest.errors.${code}`);
  return t("schoolSite.guest.errors.generic");
}

async function post(path: string, body: unknown): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const res = await fetch(`/api${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, body: json };
}

export function GuestDetailsStep({
  schoolId,
  schoolName,
  value,
  onChange,
  onContinue,
  signInHref,
  enrollCourseId,
  sponsoring = false,
  onClosed,
}: {
  schoolId: string;
  schoolName: string;
  value: GuestIdentity;
  onChange: (v: GuestIdentity) => void;
  onContinue: () => void;
  signInHref: string;
  /** Enrolling in this stand-alone course (no application): the code says so, and the account is made on enrolling. */
  enrollCourseId?: string;
  /** Applying for someone they sponsor: these are the sponsor's details. */
  sponsoring?: boolean;
  /** Applications closed since the page was opened. */
  onClosed?: () => void;
}) {
  const enrolling = !!enrollCourseId;
  // The code box stays open through a change of language (lib/keptState.ts).
  const keep = `guest-code:${schoolId}:${enrollCourseId ?? ""}:`;
  const [sentTo, setSentTo] = useKeptState<string | null>(keep + "sent", null);
  const [expiresIn, setExpiresIn] = useKeptState(keep + "expires", 15);
  const [code, setCode] = useKeptState(keep + "code", "");
  const [busy, setBusy] = useState<null | "send" | "verify">(null);
  const [error, setError] = useState<string | null>(null);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (resendAt <= Date.now()) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [resendAt]);

  const email = value.email.trim().toLowerCase();
  const namesOk = value.firstName.trim().length > 0 && value.lastName.trim().length > 0 && value.firstName.length <= 100 && value.lastName.length <= 100;
  const emailOk = EMAIL_RE.test(email) && email.length <= 254;
  const verified = !!value.verification && value.verification.email === email;
  const waitSeconds = Math.max(0, Math.ceil((resendAt - now) / 1000));

  const set = (patch: Partial<GuestIdentity>) => {
    const next = { ...value, ...patch };
    // A different email address isn't the one that was confirmed.
    if (patch.email !== undefined && value.verification && patch.email.trim().toLowerCase() !== value.verification.email) next.verification = null;
    onChange(next);
  };

  const sendCode = async () => {
    if (!namesOk || !emailOk) return;
    setBusy("send");
    setError(null);
    try {
      const r = await post("/guest-applications/send-code", enrolling ? { email, schoolId, locale: getLocale(), purpose: "enroll", courseId: enrollCourseId } : { email, schoolId, locale: getLocale() });
      if (!r.ok) {
        if (r.body.code === "applications_closed" && onClosed) return onClosed();
        setError(guestErrorText(r.status, r.body as ServerError));
        if (r.body.code === "code_cooldown" && sentTo === email) setResendAt(Date.now() + Number(r.body.retryAfterSeconds ?? 60) * 1000);
        return;
      }
      setSentTo(email);
      setCode("");
      setExpiresIn(Number(r.body.expiresInMinutes ?? 15));
      setResendAt(Date.now() + Number(r.body.resendAfterSeconds ?? 60) * 1000);
      setNow(Date.now());
      toast.success(t("schoolSite.guest.codeSentToast"));
    } catch {
      setError(t("schoolSite.guest.errors.generic"));
    } finally {
      setBusy(null);
    }
  };

  const verify = async () => {
    if (!sentTo || !/^\d{6}$/.test(code)) return;
    setBusy("verify");
    setError(null);
    try {
      const r = await post("/guest-applications/verify-code", { email: sentTo, code });
      if (!r.ok || typeof r.body.verificationToken !== "string") {
        setError(guestErrorText(r.status, r.body as ServerError));
        return;
      }
      onChange({ ...value, email: sentTo, verification: { email: sentTo, token: r.body.verificationToken } });
      setSentTo(null);
      setCode("");
    } catch {
      setError(t("schoolSite.guest.errors.generic"));
    } finally {
      setBusy(null);
    }
  };

  const codeStage = !!sentTo && sentTo === email && !verified;

  // The button that was pressed is gone: the keyboard goes on where the next thing is done.
  const codeBox = useRef<HTMLInputElement>(null), confirmed = useRef<HTMLDivElement>(null);
  useOnChange(() => {
    if (codeStage) codeBox.current?.focus();
    else if (verified) confirmed.current?.focus();
  }, [codeStage, verified]);
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || busy !== null) return;
    if (codeStage) void verify();
    else if (verified) { if (namesOk) onContinue(); }
    else void sendCode();
  };

  return (
    <div className="space-y-6" data-testid="guest-details">
      <div>
        <h2 className="font-serif text-2xl sm:text-[1.75rem] font-semibold text-foreground mb-1">{t(sponsoring ? "giving.sponsor.detailsTitle" : "schoolSite.guest.title")}</h2>
        <p className="text-muted-foreground text-sm">{t(enrolling ? "schoolSite.enroll.detailsLead" : sponsoring ? "giving.sponsor.detailsLead" : "schoolSite.guest.lead", { school: schoolName })}</p>
      </div>

      <Card>
        <CardContent className="p-4 sm:p-6 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="guest-first-name">{t("schoolSite.guest.firstName")}</Label>
              <Input id="guest-first-name" autoComplete="given-name" maxLength={100} required onKeyDown={onEnter} value={value.firstName} onChange={(e) => set({ firstName: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="guest-last-name">{t("schoolSite.guest.lastName")}</Label>
              <Input id="guest-last-name" autoComplete="family-name" maxLength={100} required onKeyDown={onEnter} value={value.lastName} onChange={(e) => set({ lastName: e.target.value })} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="guest-email">{t("schoolSite.guest.email")}</Label>
            <Input
              id="guest-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder={t("schoolSite.guest.emailPlaceholder")}
              required
              onKeyDown={onEnter}
              value={value.email}
              onChange={(e) => set({ email: e.target.value })}
              readOnly={codeStage}
            />
          </div>

          {verified ? (
            <div className="flex items-start gap-3 rounded-xl border border-success/30 bg-success/10 p-3 focus:outline-none" role="status" ref={confirmed} tabIndex={-1} data-testid="guest-verified">
              <ShieldCheck className="h-5 w-5 shrink-0 text-success" aria-hidden="true" />
              <div className="min-w-0 text-sm">
                <p className="font-semibold text-success">{t("schoolSite.guest.verified")}</p>
                <p className="text-foreground [overflow-wrap:anywhere]">{t(enrolling ? "schoolSite.enroll.verifiedBody" : "schoolSite.guest.verifiedBody", { email: value.verification!.email })}</p>
              </div>
            </div>
          ) : codeStage ? (
            <div className="space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-3 sm:p-4" data-testid="guest-code">
              <p className="flex items-start gap-2 text-sm text-foreground">
                <Mail className="h-4 w-4 shrink-0 mt-0.5 text-primary" aria-hidden="true" />
                <span className="[overflow-wrap:anywhere]">{t("schoolSite.guest.codeSent", { email: sentTo!, minutes: expiresIn })}</span>
              </p>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="space-y-1.5 sm:w-44">
                  <Label htmlFor="guest-code">{t("schoolSite.guest.codeLabel")}</Label>
                  <Input
                    id="guest-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]*"
                    maxLength={6}
                    className="text-center font-mono text-lg tracking-[0.4em]"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    ref={codeBox}
                    aria-invalid={!!error}
                    aria-describedby={error ? "guest-error" : undefined}
                    onKeyDown={onEnter}
                  />
                </div>
                <Button onClick={verify} disabled={busy !== null || code.length !== 6} className="sm:mb-0">
                  {busy === "verify" && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                  {busy === "verify" ? t("schoolSite.guest.verifying") : t("schoolSite.guest.verify")}
                </Button>
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                <button type="button" className="text-primary underline-offset-4 hover:underline disabled:text-muted-foreground disabled:no-underline" onClick={sendCode} disabled={busy !== null || waitSeconds > 0}>
                  {waitSeconds > 0 ? t("schoolSite.guest.resendIn", { seconds: waitSeconds }) : t("schoolSite.guest.resend")}
                </button>
                <button
                  type="button"
                  className="text-muted-foreground underline-offset-4 hover:underline"
                  onClick={() => {
                    setSentTo(null);
                    setCode("");
                    setError(null);
                  }}
                >
                  {t("schoolSite.guest.changeEmail")}
                </button>
              </div>
              <p className="text-xs text-muted-foreground">{t("schoolSite.guest.spamHint")}</p>
            </div>
          ) : (
            <Button onClick={sendCode} disabled={busy !== null || !namesOk || !emailOk} className="w-full sm:w-auto" data-testid="guest-send-code">
              {busy === "send" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Mail className="mr-2 h-4 w-4" aria-hidden="true" />}
              {busy === "send" ? t("schoolSite.guest.sending") : t("schoolSite.guest.sendCode")}
            </Button>
          )}

          {error && (
            <p id="guest-error" className="text-sm text-destructive" role="alert" data-testid="guest-error">
              {error}
            </p>
          )}
          <p className="text-xs text-muted-foreground">{t(enrolling ? "schoolSite.enroll.noAccount" : sponsoring ? "giving.sponsor.noAccount" : "schoolSite.guest.noAccount", { school: schoolName })}</p>
        </CardContent>
      </Card>

      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between pt-2">
        <p className="text-sm text-muted-foreground">
          {rich(t(enrolling ? "schoolSite.enroll.haveAccount" : "schoolSite.guest.haveAccount"), {
            link: (s) => (
              <Link href={signInHref} className="font-medium text-primary underline-offset-4 hover:underline">
                {s}
              </Link>
            ),
          })}
        </p>
        <Button onClick={onContinue} disabled={!verified || !namesOk} data-testid="guest-continue">
          {verified && <CheckCircle2 className="mr-2 h-4 w-4" aria-hidden="true" />}
          {t("common.continue")}
          <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
