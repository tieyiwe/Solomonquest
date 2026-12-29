import { Link } from "wouter";
import { Loader2 } from "lucide-react";
import { t } from "@/i18n";
import { LoadFailed } from "@/components/common/States";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Container, PaperBackdrop, PaperCard } from "@/components/public/Primitives";
import { EmailCodeBox, EmailVerifiedNote, useEmailVerification } from "@/components/account/EmailVerification";

/**
 * /verify-email: where a signed-in person types the code they were emailed
 * (the platform team's "Send code" for an older school request, or the
 * code every unverified owner and admin gets). Routes: routes/account-email.ts.
 */
export default function VerifyEmail() {
  const { status, failed, reload, setVerified } = useEmailVerification();
  return (
    <PublicLayout>
      <PaperBackdrop>
        <Container className="py-12 sm:py-20">
          <PaperCard className="mx-auto max-w-lg p-6 sm:p-10">
            <div data-testid="verify-email-page">
            <h1 className="font-serif text-[2rem] leading-tight text-ink">{t("auth.emailVerify.title")}</h1>
            <p className="mt-2 mb-6 text-ink-soft">{t("auth.emailVerify.pageBody")}</p>
            {failed ? (
              <LoadFailed onRetry={reload} />
            ) : !status ? (
              <div className="flex justify-center py-6" role="status" aria-label={t("auth.setup.loading")}>
                <Loader2 className="h-5 w-5 animate-spin text-ink-soft" />
              </div>
            ) : !status.email ? (
              <p className="text-sm text-destructive">{t("auth.emailVerify.noEmail")}</p>
            ) : status.verified ? (
              <div className="space-y-5">
                <EmailVerifiedNote email={status.email} />
                <div>
                  <Link href="/" className="text-sm text-primary underline-offset-4 hover:underline">{t("auth.emailVerify.continue")}</Link>
                </div>
              </div>
            ) : (
              <EmailCodeBox email={status.email} sent onVerified={setVerified} testId="verify-email" />
            )}
            </div>
          </PaperCard>
        </Container>
      </PaperBackdrop>
    </PublicLayout>
  );
}
