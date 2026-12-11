import { useEffect, useState } from "react";
import { SafeImage } from "@/components/common/SafeImage";
import { Link, useLocation, useParams } from "wouter";
import { BadgeCheck, Loader2, Search, ShieldAlert, ShieldX } from "lucide-react";
import { Input } from "@/components/ui/input";
import { formatCertDate } from "@/components/certificates/CertificateView";
import type { VerifyResult } from "@/components/certificates/certApi";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Container, Eyebrow, PaperBackdrop, PaperCard, goldCta, inlineLink } from "@/components/public/Primitives";
import { authInput } from "@/components/public/AuthShell";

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
        if (!r.ok) throw new Error("Verification is unavailable right now. Try again shortly.");
        setState({ loading: false, result: (await r.json()) as VerifyResult, notFound: false, error: null });
      })
      .catch(
        (e) => !cancelled && setState({ loading: false, result: null, notFound: false, error: (e as Error).message }),
      );
    return () => {
      cancelled = true;
    };
  }, [code]);

  useEffect(() => {
    document.title = "Verify a certificate · SolomonQuest";
  }, []);

  const r = state.result;
  const accent = r?.accentColor && /^#[0-9a-fA-F]{6}$/.test(r.accentColor) ? r.accentColor : "#c9a054";

  return (
    <PublicLayout>
      <PaperBackdrop>
        <Container className="max-w-2xl py-14 sm:py-20">
          <div className="text-center">
            <Eyebrow className="justify-center">Certificate check</Eyebrow>
            <h1 className="sq-h2 mt-5 text-ink">Verify a certificate</h1>
            <p className="sq-lead mx-auto mt-4 max-w-lg text-ink-soft">
              Every certificate issued through SolomonQuest carries a unique number. Enter it to see who it was awarded
              to, by which school, and whether it is still valid.
            </p>
          </div>

          <form
            className="mt-10 flex flex-col gap-3 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              const c = input.trim().toUpperCase();
              if (c) setLocation(`/verify/${encodeURIComponent(c)}`);
            }}
          >
            <label htmlFor="cert-number" className="sr-only">
              Certificate number
            </label>
            <Input
              id="cert-number"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="e.g. SQ-AB12-CD34-EF56"
              aria-label="Certificate number"
              autoCapitalize="characters"
              spellCheck={false}
              className={`${authInput} h-14 w-full font-mono sm:flex-1 uppercase tracking-wider`}
            />
            <button type="submit" className={`${goldCta} h-14 px-7`}>
              <Search className="h-4 w-4" aria-hidden="true" /> Verify
            </button>
          </form>

          <div className="mt-8" aria-live="polite">
            {state.loading && (
              <PaperCard className="flex items-center justify-center gap-2 p-10 text-ink-soft">
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> Checking…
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
                  <h2 className="mt-4 font-serif text-2xl font-semibold text-ink">No certificate found</h2>
                  <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-ink-soft">
                    We couldn't find a certificate numbered <span className="font-mono text-ink">{code}</span>. Check it
                    was typed exactly as printed, including the dashes.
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
                        {r.valid ? "Valid certificate" : "This certificate has been revoked"}
                      </h2>
                      <p className="text-xs text-ink-soft">
                        {r.valid
                          ? "Issued by the school named below through SolomonQuest."
                          : r.revokedAt
                            ? `Revoked on ${formatCertDate(r.revokedAt)}`
                            : "It is no longer valid."}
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
                    <p className="sq-eyebrow text-ink-soft">Awarded to</p>
                    <p className="mt-2 font-serif text-4xl italic leading-tight text-ink">{r.studentName}</p>
                    <dl className="mx-auto mt-8 grid max-w-md grid-cols-1 gap-4 border-t border-hairline pt-6 text-left text-sm sm:grid-cols-2">
                      <div>
                        <dt className="text-xs text-ink-soft">{r.courseName ? "Course" : "Program"}</dt>
                        <dd className="font-medium text-ink">{r.courseName || r.programName || "—"}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-ink-soft">Issued</dt>
                        <dd className="font-medium text-ink">{formatCertDate(r.issuedAt)}</dd>
                      </div>
                      <div className="sm:col-span-2">
                        <dt className="text-xs text-ink-soft">Certificate number</dt>
                        <dd className="break-all font-mono font-medium text-ink">{r.verificationCode}</dd>
                      </div>
                    </dl>
                  </div>
                </div>
              </PaperCard>
            )}
          </div>

          <p className="mt-10 text-center text-sm text-ink-soft">
            Questions about a certificate? Contact the school that issued it.{" "}
            <Link href="/help" className={inlineLink}>
              Help center
            </Link>
          </p>
        </Container>
      </PaperBackdrop>
    </PublicLayout>
  );
}
