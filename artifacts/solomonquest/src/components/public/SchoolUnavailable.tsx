import { Link } from "wouter";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Container, Eyebrow, PaperBackdrop, quietCta } from "@/components/public/Primitives";
import { t } from "@/i18n";

/** A suspended school's public page, apply and enroll pages (the API answers 403 school_unavailable). */
export function SchoolUnavailable() {
  return (
    <PublicLayout>
      <PaperBackdrop>
        <div data-testid="school-unavailable">
        <Container className="flex max-w-xl flex-col items-center py-28 text-center">
          <Eyebrow className="justify-center">{t("schoolSite.unavailable.eyebrow")}</Eyebrow>
          <h1 className="sq-h2 mt-5 text-ink">{t("schoolSite.unavailable.title")}</h1>
          <p className="sq-lead mt-4 text-ink-soft">{t("schoolSite.unavailable.body")}</p>
          <div className="mt-10">
            <Link href="/" className={quietCta}>
              {t("public.cta.backToHome")}
            </Link>
          </div>
        </Container>
        </div>
      </PaperBackdrop>
    </PublicLayout>
  );
}

/** Shown to platform staff previewing a suspended school's page. */
export function SuspendedPreviewBanner() {
  return (
    <div role="status" data-testid="suspended-preview" className="bg-warning/15 px-4 py-2 text-center text-sm font-medium text-ink">
      {t("schoolSite.unavailable.preview")}
    </div>
  );
}
