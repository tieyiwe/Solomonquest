import { useEffect } from "react";
import { Link } from "wouter";
import { ArrowRight } from "lucide-react";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Container, Eyebrow, PaperBackdrop, goldCta, quietCta } from "@/components/public/Primitives";
import { t } from "@/i18n";

export default function NotFound() {
  useEffect(() => {
    document.title = t("system.notFound.docTitle");
  }, []);
  return (
    <PublicLayout>
      <PaperBackdrop>
        <Container className="flex max-w-2xl flex-col items-center py-24 text-center sm:py-32">
          <p
            aria-hidden="true"
            className="font-serif text-[clamp(6rem,4rem+10vw,10rem)] font-medium leading-none text-gold-ink/90 [font-variant-numeric:lining-nums]"
          >
            404
          </p>
          <Eyebrow className="mt-6 justify-center">{t("system.notFound.eyebrow")}</Eyebrow>
          <h1 className="sq-h2 mt-5 text-ink">{t("system.notFound.title")}</h1>
          <p className="sq-lead mt-4 max-w-md text-ink-soft">
            {t("system.notFound.body")}
          </p>
          <div className="mt-10 flex flex-col gap-3 sm:flex-row">
            <Link href="/" className={goldCta}>
              {t("public.cta.backToHome")} <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <Link href="/auth/login" className={quietCta}>
              {t("public.cta.signIn")}
            </Link>
          </div>
        </Container>
      </PaperBackdrop>
    </PublicLayout>
  );
}
