import { useEffect, useState } from "react";
import { SafeImage } from "@/components/common/SafeImage";
import { Link, useLocation, useParams } from "wouter";
import { BadgeCheck, Loader2, Search, ShieldAlert, ShieldX } from "lucide-react";
import { Input } from "@/components/ui/input";
import type { VerifyResult } from "@/components/certificates/certApi";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Container, Eyebrow, PaperBackdrop, PaperCard, goldCta, inlineLink } from "@/components/public/Primitives";
import { authInput } from "@/components/public/AuthShell";
import { rich } from "@/components/public/RichText";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";

/** Certificate dates are calendar dates (stored at UTC midnight). */
const certDate = (d: string) => formatDate(d, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

/**
 * Public certificate verification: /verify/<code> (no login). Reads through
 * GET /api/certificates/verify/:code, which returns only what a verifier
 * needs to see.
 */
export default function VerifyCertificatePage() {
  const params = useParams<{ code?: string }>();
  const [, setLocation] = useLocation();
  const code = (params.code ?? "").trim();
  const [input, setInput] = useState(code);
  // The same number again (after a failure): asked again.
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    loading: boolean;
    result: VerifyResult | null;
    notFound: boolean;
    error: string | null;
  }>({
    loading: !!code,
    result: null,
    notFound: false,
    error: null,
  });

  useEffect(() => {
    setInput(code);
    if (!code) {
      setState({ loading: false, result: null, notFound: false, error: null });
      return;
    }
    let cancelled = false;
    setState({ loading: true, result: null, notFound: false, error: null });
    fetch(`/api/certificates/verify/${encodeURIComponent(code)}`)
      .then(async (r) => {
        if (cancelled) return;
        if (r.status === 404) {
          setState({ loading: false, result: null, notFound: true, error: null });
          return;
        }
        if (!r.ok) throw new Error(t("verify.cert.unavailable"));
        setState({ loading: false, result: (await r.json()) as VerifyResult, notFound: false, error: null });
      })
      .catch(
        () => !cancelled && setState({ loading: false, result: null, notFound: false, error: t("verify.cert.unavailable") }),
      );
    return () => {
      cancelled = true;
    };
  }, [code, attempt]);

  useEffect(() => {
    document.title = t("verify.cert.docTitle");
  }, []);

  const r = state.result;
  const accent = r?.accentColor && /^#[0-9a-fA-F]{6}$/.test(r.accentColor) ? r.accentColor : "#c9a054";

  return (
    <PublicLayout>
      <PaperBackdrop>
        <Container className="max-w-2xl py-14 sm:py-20">
          <div className="text-center">
            <Eyebrow className="justify-center">{t("verify.cert.eyebrow")}</Eyebrow>
            <h1 className="sq-h2 mt-5 text-ink">{t("verify.cert.title")}</h1>
            <p className="sq-lead mx-auto mt-4 max-w-lg text-ink-soft">
              {t("verify.cert.lead")}
            </p>
          </div>

          <form
            className="mt-10 flex flex-col gap-3 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              const c = input.trim().toUpperCase();
              if (c === code) setAttempt((n) => n + 1);
              else if (c) setLocation(`/verify/${encodeURIComponent(c)}`);
            }}
          >
            <label htmlFor="cert-number" className="sr-only">
              {t("verify.cert.number")}
            </label>
            <Input
              id="cert-number"
              required
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={t("verify.cert.placeholder")}
              aria-label={t("verify.cert.number")}
              autoCapitalize="characters"
              spellCheck={false}
              className={`${authInput} h-14 w-full font-mono sm:flex-1 uppercase tracking-wider`}
            />
            <button type="submit" className={`${goldCta} min-h-14 px-7`}>
              <Search className="h-4 w-4" aria-hidden="true" /> {t("verify.cert.submit")}
            </button>
          </form>

          <div className="mt-8" aria-live="polite">
            {state.loading && (
              <PaperCard className="flex items-center justify-center gap-2 p-10 text-ink-soft">
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> {t("verify.cert.checking")}
              </PaperCard>
            )}

            {state.error && (
              <PaperCard className="flex items-start gap-3 p-6">
                <ShieldAlert className="mt-0.5 h-6 w-6 shrink-0 text-warning" aria-hidden="true" />
                <p className="text-sm text-ink">{state.error}</p>
              </PaperCard>
            )}

            {state.notFound && (
              <PaperCard className="p-8 text-center">
                <div data-testid="verify-notfound">
                  <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
                    <ShieldX className="h-6 w-6" aria-hidden="true" />
                  </span>
                  <h2 className="mt-4 font-serif text-2xl font-semibold text-ink">{t("verify.cert.notFoundTitle")}</h2>
                  <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-ink-soft">
                    {rich(t("verify.cert.notFoundBody", { code }), {
                      code: (s) => (
                        <span className="font-mono text-ink" translate="no">
                          {s}
                        </span>
                      ),
                    })}
                  </p>
                </div>
              </PaperCard>
            )}

            {r && (
              <PaperCard className="overflow-hidden">
                <div data-testid="verify-result">
                  <div
                    className={`flex items-center gap-3 border-b border-hairline px-6 py-4 ${r.valid ? "bg-verdant/[0.07] text-verdant" : "bg-destructive/10 text-destructive"}`}
                  >
                    {r.valid ? (
                      <BadgeCheck className="h-7 w-7 shrink-0" aria-hidden="true" />
                    ) : (
                      <ShieldX className="h-7 w-7 shrink-0" aria-hidden="true" />
                    )}
                    <div>
                      <h2 className="text-base font-semibold">
                        {r.valid ? t("verify.cert.valid") : t("verify.cert.revoked")}
                      </h2>
                      <p className="text-xs text-ink-soft">
                        {r.valid
                          ? t("verify.cert.validNote")
                          : r.revokedAt
                            ? t("verify.cert.revokedOn", { date: certDate(r.revokedAt) })
                            : t("verify.cert.noLongerValid")}
                      </p>
                    </div>
                  </div>
                  <div className="relative px-6 py-10 text-center sm:px-10">
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-10 top-0 h-[3px] rounded-b-full"
                      style={{ backgroundColor: accent }}
                    />
                    <SafeImage
                      src={r.logoUrl ?? undefined}
                      alt=""
                      height={64}
                      decoding="async"
                      className="mx-auto mb-4 h-16 w-auto max-w-[180px] object-contain"
                    />
                    <p className="sq-eyebrow text-ink-soft">{r.schoolName}</p>
                    <p className="mt-3 font-serif text-3xl font-semibold leading-tight text-ink">{r.title}</p>
                    <div className="sq-rule mx-auto my-6 w-40" />
                    <p className="sq-eyebrow text-ink-soft">{t("verify.cert.awardedTo")}</p>
                    <p className="mt-2 font-serif text-4xl italic leading-tight text-ink">{r.studentName}</p>
                    <dl className="mx-auto mt-8 grid max-w-md grid-cols-1 gap-4 border-t border-hairline pt-6 text-left text-sm sm:grid-cols-2">
                      <div>
                        <dt className="text-xs text-ink-soft">{r.courseName ? t("verify.cert.course") : t("verify.cert.program")}</dt>
                        <dd className="font-medium text-ink">{r.courseName || r.programName || "—"}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-ink-soft">{t("verify.cert.issued")}</dt>
                        <dd className="font-medium text-ink">{certDate(r.issuedAt)}</dd>
                      </div>
                      <div className="sm:col-span-2">
                        <dt className="text-xs text-ink-soft">{t("verify.cert.number")}</dt>
                        <dd className="break-all font-mono font-medium text-ink" translate="no">
                          {r.verificationCode}
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>
              </PaperCard>
            )}
          </div>

          <p className="mt-10 text-center text-sm text-ink-soft">
            {rich(t("verify.cert.questions"), {
              link: (s) => (
                <Link href="/help" className={inlineLink}>
                  {s}
                </Link>
              ),
            })}
          </p>
        </Container>
      </PaperBackdrop>
    </PublicLayout>
  );
}
