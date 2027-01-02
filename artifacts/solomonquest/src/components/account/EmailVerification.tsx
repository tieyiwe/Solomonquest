import { useEffect, useRef, useState } from "react";
import { Loader2, MailCheck, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { useAuth } from "@/contexts/AuthContext";
import { api, ApiError } from "@/lib/admissions";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { rich } from "@/components/public/RichText";

/**
 * Confirming the account's sign-in email with a 6-digit code
 * (routes/account-email.ts): the code box (type it, resend), the dashboard
 * banner for owners and admins who never confirmed, and the status hook.
 */

export interface EmailVerificationStatus {
  available: boolean;
  email: string | null;
  verified: boolean;
  required: boolean;
}

/** The last answer, for a minute: every page's layout asked again, on each move through the menu. */
let known: { status: EmailVerificationStatus; for: string; at: number } | null = null;

export function useEmailVerification(): { status: EmailVerificationStatus | null; failed: boolean; reload: () => void; setVerified: () => void } {
  const who = useAuth().session?.user?.id ?? "";
  const fresh = known && known.for === who && Date.now() - known.at < 60_000 ? known.status : null;
  const [status, setStatus] = useState<EmailVerificationStatus | null>(fresh);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    if (!tick && fresh) return;
    setFailed(false);
    api<EmailVerificationStatus>("/me/email-verification")
      .then((s) => { known = { status: s, for: who, at: Date.now() }; if (!cancelled) setStatus(s); })
      .catch(() => { if (!cancelled) { setStatus(null); setFailed(true); } });
    return () => { cancelled = true; };
  }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return { status, failed, reload: () => setTick((n) => n + 1), setVerified: () => { known = null; setStatus((s) => (s ? { ...s, verified: true, required: false } : s)); } };
}

export function codeErrorMessage(err: unknown): string {
  const e = err instanceof ApiError ? err : null;
  switch (e?.code) {
    case "wrong_code": return t("auth.setup.code.wrong", { count: Number(e.body.attemptsLeft ?? 0) });
    case "code_expired": return t("auth.setup.code.expired");
    case "too_many_attempts": return t("auth.setup.code.tooMany");
    case "no_code": case "code_used": return t("auth.setup.code.noCode");
    case "email_code_required": return t("auth.setup.code.required");
    case "too_many_codes": return t("auth.setup.code.tooManyCodes");
    case "code_cooldown": return t("auth.setup.code.cooldown", { seconds: Number(e.body.retryAfterSeconds ?? 60) });
    default: return (err as Error)?.message || t("auth.setup.code.sendFailed");
  }
}

/** The code input with Confirm and Resend. `sent`: a code is already on its way (no "Send" button first). */
export function EmailCodeBox({ email, sent: initiallySent = true, onVerified, testId = "email-code-box" }: { email: string; sent?: boolean; onVerified: () => void; testId?: string }) {
  const [sent, setSent] = useState(initiallySent);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"send" | "verify" | null>(null);
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const send = async () => {
    setBusy("send");
    setError("");
    try {
      const r = await api<{ sent: boolean; verified?: boolean; resendAfterSeconds?: number }>("/me/email-verification/send-code", { method: "POST", body: JSON.stringify({}) });
      if (r.verified) { onVerified(); return; }
      setSent(true);
      setWait(r.resendAfterSeconds ?? 60);
      toast.success(t("auth.setup.code.resent", { email }));
    } catch (err) {
      if (err instanceof ApiError && err.code === "code_cooldown") { setSent(true); setWait(Number(err.body.retryAfterSeconds ?? 60)); }
      setError(codeErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  const verify = async () => {
    if (!/^\d{6}$/.test(code)) { setError(t("auth.setup.code.required")); return; }
    setBusy("verify");
    setError("");
    try {
      await api("/me/email-verification/verify", { method: "POST", body: JSON.stringify({ code }) });
      toast.success(t("auth.emailVerify.done"));
      onVerified();
    } catch (err) {
      setError(codeErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3" data-testid={testId}>
      <p className="text-sm text-muted-foreground">
        {rich(t(sent ? "auth.emailVerify.sentTo" : "auth.emailVerify.willSend", { email }), { b: (s) => <strong className="break-all text-foreground">{s}</strong> })}
      </p>
      {sent ? (
        <>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
            <div className="flex-1 space-y-1">
              <label htmlFor={`${testId}-input`} className="sr-only">{t("auth.setup.code.label")}</label>
              <Input
                id={`${testId}-input`}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                className="font-mono tracking-[0.4em] h-11"
                value={code}
                onChange={(e) => { setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); setError(""); }}
                onKeyDown={(e) => { if (e.key === "Enter") void verify(); }}
                aria-invalid={!!error}
              />
            </div>
            <Button onClick={() => void verify()} disabled={busy !== null || code.length !== 6} className="h-11" data-testid={`${testId}-confirm`}>
              {busy === "verify" && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {t("auth.emailVerify.confirm")}
            </Button>
          </div>
          <button type="button" className="text-sm text-primary underline-offset-4 hover:underline disabled:text-muted-foreground disabled:no-underline" onClick={() => void send()} disabled={busy !== null || wait > 0} data-testid={`${testId}-resend`}>
            {wait > 0 ? t("auth.setup.code.resendIn", { seconds: wait }) : t("auth.setup.code.resend")}
          </button>
        </>
      ) : (
        <Button onClick={() => void send()} disabled={busy !== null} variant="outline" data-testid={`${testId}-send`}>
          {busy === "send" && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {t("auth.emailVerify.sendCode")}
        </Button>
      )}
      {error && <p role="alert" className="text-sm text-destructive" data-testid={`${testId}-error`}>{error}</p>}
    </div>
  );
}

let autoAsked = false;

/**
 * "Confirm your email" for owners and admins (and requesters of a pending
 * request) who never confirmed. The first time it shows after sign-in it
 * asks for the automatic code (the server sends it once). Nobody is locked
 * out: it stays until they confirm.
 */
export function EmailVerifyBanner() {
  const { status, setVerified } = useEmailVerification();
  const [autoSent, setAutoSent] = useState(false);
  const asked = useRef(false);
  useEffect(() => {
    if (!status?.required || status.verified || asked.current || autoAsked) return;
    asked.current = true;
    autoAsked = true;
    api<{ sent?: boolean }>("/me/email-verification/send-code", { method: "POST", body: JSON.stringify({ auto: true }) })
      .then(() => setAutoSent(true))
      .catch(() => setAutoSent(true));
  }, [status?.required, status?.verified]);
  if (!status?.available || !status.required || status.verified || !status.email) return null;
  return (
    <section className="mb-5 rounded-xl border border-warning/40 bg-warning/10 p-4 sm:p-5 print:hidden" aria-labelledby="email-verify-title" data-testid="email-verify-banner">
      <h2 id="email-verify-title" className="flex items-center gap-2 font-semibold text-foreground">
        <MailCheck className="h-4 w-4 shrink-0" aria-hidden="true" /> {t("auth.emailVerify.title")}
      </h2>
      <p className="mt-1 mb-3 text-sm text-muted-foreground">{t("auth.emailVerify.why")}</p>
      <EmailCodeBox key={autoSent ? "sent" : "wait"} email={status.email} sent onVerified={setVerified} testId="email-verify" />
    </section>
  );
}

/** A small "verified" line, for pages that show the result. */
export function EmailVerifiedNote({ email }: { email: string }) {
  return (
    <p className="inline-flex items-center gap-1.5 text-sm font-medium text-success" data-testid="email-verified">
      <ShieldCheck className="h-4 w-4" aria-hidden="true" /> {t("auth.emailVerify.verified", { email })}
    </p>
  );
}
