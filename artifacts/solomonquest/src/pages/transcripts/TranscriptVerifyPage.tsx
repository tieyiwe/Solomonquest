import { useState } from "react";
import { Link } from "wouter";
import { Input } from "@/components/ui/input";
import { GraduationCap } from "lucide-react";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Container, Eyebrow, PaperBackdrop, PaperCard, inlineLink } from "@/components/public/Primitives";
import { authInput, authLabel, authSubmit } from "@/components/public/AuthShell";
import { rich } from "@/components/public/RichText";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";

export default function TranscriptVerifyPage() {
  const [email, setEmail] = useState("");
  const [uid, setUid] = useState("");
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    setResult(null);
    try {
      const r = await fetch("/api/transcripts/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ internal_email: email, unique_student_id: uid }),
      });
      const data = await r.json();
      if (!r.ok) {
        setError(data.error || t("verify.transcript.notFound"));
      } else setResult(data);
    } catch {
      setError(t("verify.transcript.requestFailed"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <PublicLayout>
      <PaperBackdrop>
        <Container className="max-w-xl py-14 sm:py-20">
          <div className="text-center">
            <Eyebrow className="justify-center">{t("verify.transcript.eyebrow")}</Eyebrow>
            <h1 className="sq-h2 mt-5 text-ink">{t("public.footer.viewTranscript")}</h1>
            <p className="sq-lead mx-auto mt-4 max-w-md text-ink-soft">
              {t("verify.transcript.lead")}
            </p>
          </div>

          <PaperCard className="mt-10 p-6 sm:p-8">
            {!result ? (
              <form onSubmit={handleSubmit} className="space-y-5">
                <div className="space-y-2">
                  <label htmlFor="transcript-email" className={authLabel}>
                    {t("verify.transcript.email")}
                  </label>
                  <Input
                    id="transcript-email"
                    placeholder={t("verify.transcript.emailPlaceholder")}
                    inputMode="email"
                    autoComplete="email"
                    autoCapitalize="none"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    className={authInput}
                  />
                </div>
                <div className="space-y-2">
                  <label htmlFor="transcript-id" className={authLabel}>
                    {t("verify.transcript.studentId")}
                  </label>
                  <Input
                    id="transcript-id"
                    placeholder={t("verify.transcript.studentIdPlaceholder")}
                    value={uid}
                    onChange={(e) => setUid(e.target.value)}
                    required
                    autoCapitalize="characters"
                    spellCheck={false}
                    className={`${authInput} font-mono`}
                  />
                </div>
                {error && (
                  <p role="alert" className="text-sm text-destructive">
                    {error}
                  </p>
                )}
                <button type="submit" className={authSubmit} disabled={loading}>
                  {loading ? t("verify.cert.checking") : t("verify.transcript.submit")}
                </button>
              </form>
            ) : (
              <div className="space-y-5">
                <div className="flex items-center gap-4 border-b border-hairline pb-5">
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-gold-fill/15 text-gold-ink">
                    <GraduationCap className="h-6 w-6" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="truncate font-serif text-2xl font-semibold text-ink">{result.student.name}</h2>
                    <p className="truncate text-sm text-ink-soft">{result.student.internalEmail}</p>
                    <p className="font-mono text-xs text-ink-soft">{t("verify.transcript.id", { id: result.student.uniqueId })}</p>
                  </div>
                </div>
                {result.transcript.length === 0 ? (
                  <p className="py-6 text-center text-ink-soft">{t("verify.transcript.empty")}</p>
                ) : (
                  <ul className="divide-y divide-hairline">
                    {result.transcript.map((row: any, i: number) => (
                      <li key={i} className="py-4 text-sm">
                        <div className="flex items-baseline justify-between gap-4">
                          <span className="font-medium text-ink">{row.courses?.title ?? t("verify.cert.course")}</span>
                          <span className="font-serif text-xl font-semibold text-ink">
                            {row.grade ?? t("verify.transcript.na")}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-ink-soft">{formatDate(row.created_at, { year: "numeric", month: "numeric", day: "numeric" })}</p>
                        {row.feedback && <p className="mt-1.5 text-ink-soft">{row.feedback}</p>}
                      </li>
                    ))}
                  </ul>
                )}
                <button
                  type="button"
                  className="inline-flex h-12 w-full items-center justify-center rounded-full border border-ink/20 font-medium text-ink transition-colors hover:border-ink/45"
                  onClick={() => setResult(null)}
                >
                  {t("verify.transcript.another")}
                </button>
              </div>
            )}
          </PaperCard>
          <p className="mt-8 text-center text-sm text-ink-soft">
            {rich(t("verify.transcript.certInstead"), {
              link: (s) => (
                <Link href="/verify" className={inlineLink}>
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
