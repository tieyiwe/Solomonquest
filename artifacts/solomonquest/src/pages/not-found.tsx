import { useEffect } from "react";
import { Link } from "wouter";
import { ArrowRight } from "lucide-react";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Container, Eyebrow, PaperBackdrop, goldCta, quietCta } from "@/components/public/Primitives";

export default function NotFound() {
  useEffect(() => {
    document.title = "Page not found | SolomonQuest";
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
          <Eyebrow className="mt-6 justify-center">Page not found</Eyebrow>
          <h1 className="sq-h2 mt-5 text-ink">This page isn't here.</h1>
          <p className="sq-lead mt-4 max-w-md text-ink-soft">
            The link may be old or mistyped. If you were looking for a school, check its address with the school.
          </p>
          <div className="mt-10 flex flex-col gap-3 sm:flex-row">
            <Link href="/" className={goldCta}>
              Back to home <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <Link href="/auth/login" className={quietCta}>
              Sign in
            </Link>
          </div>
        </Container>
      </PaperBackdrop>
    </PublicLayout>
  );
}
