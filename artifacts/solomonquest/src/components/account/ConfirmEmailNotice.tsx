import { MailCheck } from "lucide-react";
import { Link } from "wouter";
import { t } from "@/i18n";

/**
 * Shown where an action waits for a confirmed email (api-server
 * lib/emailGate.ts: payout details and school transfers answer 403
 * `email_unverified`). Points to the "Confirm your email" banner at the top
 * of the page and the page with the code step.
 */
export const EMAIL_UNVERIFIED = "email_unverified";

export function isEmailUnverified(err: unknown): boolean {
  const e = err as { code?: unknown; body?: { code?: unknown } } | null;
  return e?.code === EMAIL_UNVERIFIED || e?.body?.code === EMAIL_UNVERIFIED;
}

export function ConfirmEmailNotice({ className = "" }: { className?: string }) {
  return (
    <div role="alert" className={`rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm ${className}`} data-testid="confirm-email-notice">
      <p className="flex items-center gap-2 font-semibold text-foreground">
        <MailCheck className="h-4 w-4 shrink-0" aria-hidden="true" /> {t("ownership.unverified.title")}
      </p>
      <p className="mt-1 text-muted-foreground">{t("ownership.unverified.body")}</p>
      <Link href="/verify-email" className="mt-2 inline-flex min-h-9 items-center font-medium text-primary underline-offset-4 hover:underline" data-testid="confirm-email-link">
        {t("ownership.unverified.action")}
      </Link>
    </div>
  );
}
