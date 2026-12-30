import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { Input } from "@/components/ui/input";
import { GraduationCap, ShieldCheck } from "lucide-react";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Container, Eyebrow, PaperBackdrop, PaperCard, inlineLink } from "@/components/public/Primitives";
import { authInput, authLabel, authSubmit } from "@/components/public/AuthShell";
import { rich } from "@/components/public/RichText";
import { QuizzesWaiting } from "@/components/quiz/QuizzesWaiting";
import { t } from "@/i18n";
import { formatDate, formatDateLong, formatNumber } from "@/i18n/format";

interface SharedCourse {
  title: string;
  code: string | null;
  term: string | null;
  termStartDate: string | null;
  termEndDate: string | null;
  credits: number | null;
  finalPercent: number | null;
  quizzesWaiting?: number;
  letterGrade: string | null;
  completedAt: string | null;
  archived?: boolean;
  programName?: string | null;
  /** Grade from before the school used SolomonQuest. */
  priorRecord?: boolean;
  sourceInstitution?: string | null;
  note?: string | null;
  completed?: boolean;
}

interface SharedTranscript {
  student: { name: string; studentId: string | null };
  school: { name: string | null };
  courses: SharedCourse[];
  overallPercent: number | null;
  gpa: number | null;
  creditsEarned?: number;
  issuedAt: string;
  share: { label: string | null; expiresAt: string | null };
}

/** "K7P2XM9Q" / "k7p2 xm9q" -> "K7P2-XM9Q" while typing. */
function formatCodeInput(raw: string): string {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  return s.length > 4 ? `${s.slice(0, 4)}-${s.slice(4)}` : s;
}

function codeFromUrl(): string {
  if (typeof window === "undefined") return "";
  try {
    return formatCodeInput(new URLSearchParams(window.location.search).get("code") ?? "");
  } catch {
    return "";
  }
}

const shortDate = { year: "numeric", month: "short", day: "numeric" } as const;

function courseDates(c: SharedCourse): string {
  if (c.termStartDate && c.termEndDate) return `${formatDate(c.termStartDate, shortDate)} – ${formatDate(c.termEndDate, shortDate)}`;
  if (c.termStartDate) return formatDate(c.termStartDate, shortDate);
  if (c.completedAt) return t("verify.transcript.completedOn", { date: formatDate(c.completedAt, shortDate) });
  return "";
}

export default function TranscriptVerifyPage() {
  const [code, setCode] = useState(codeFromUrl);
  const [result, setResult] = useState<SharedTranscript | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const autoChecked = useRef(false);

  async function verify(value: string) {
    setLoading(true);
    setError("");
    setResult(null);
    try {
      const r = await fetch("/api/transcripts/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: value }),
      });
      const data = await r.json().catch(() => null);
      if (r.ok && data?.student) setResult(data as SharedTranscript);
      else if (r.status === 404) setError(t("verify.transcript.notFound"));
      else if (r.status === 429) setError(t("verify.transcript.tooMany"));
      else setError(t("verify.transcript.requestFailed"));
    } catch {
      setError(t("verify.transcript.requestFailed"));
    } finally {
      setLoading(false);
    }
  }

  // A share link (/transcript?code=K7P2-XM9Q) checks straight away. The code
  // is then dropped from the address bar so it isn't left in history or
  // passed on as a referrer.
  useEffect(() => {
    if (autoChecked.current) return;
    autoChecked.current = true;
    const initial = codeFromUrl();
    if (initial.replace("-", "").length === 8) {
      try {
        window.history.replaceState(null, "", window.location.pathname);
      } catch {
        /* ignore */
      }
      void verify(initial);
    }
  }, []);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    void verify(code);
  }

  return (
    <PublicLayout>
      <PaperBackdrop>
        <Container className="max-w-2xl py-14 sm:py-20">
          <div className="text-center">
            <Eyebrow className="justify-center">{t("verify.transcript.eyebrow")}</Eyebrow>
            <h1 className="sq-h2 mt-5 text-ink">{t("public.footer.viewTranscript")}</h1>
            <p className="sq-lead mx-auto mt-4 max-w-md text-ink-soft">{t("verify.transcript.lead")}</p>
          </div>

          <PaperCard className="mt-10 p-5 sm:p-8">
            {!result ? (
              <form onSubmit={handleSubmit} className="space-y-5">
                <div className="space-y-2">
                  <label htmlFor="transcript-code" className={authLabel}>
                    {t("verify.transcript.code")}
                  </label>
                  <Input
                    id="transcript-code"
                    placeholder={t("verify.transcript.codePlaceholder")}
                    value={code}
                    onChange={(e) => setCode(formatCodeInput(e.target.value))}
                    required
                    autoComplete="off"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    inputMode="text"
                    maxLength={9}
                    aria-describedby="transcript-code-help"
                    className={`${authInput} font-mono text-lg tracking-[0.2em] placeholder:font-sans placeholder:text-base placeholder:tracking-normal`}
                  />
                  <p id="transcript-code-help" className="text-xs text-ink-soft">
                    {t("verify.transcript.codeHelp")}
                  </p>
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
                <div className="flex items-start gap-4 border-b border-hairline pb-5">
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-gold-fill/15 text-gold-ink">
                    <GraduationCap className="h-6 w-6" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="break-words font-serif text-2xl font-semibold text-ink">{result.student.name}</h2>
                    {result.school.name && <p className="text-sm text-ink-soft">{result.school.name}</p>}
                    {result.student.studentId && (
                      <p className="font-mono text-xs text-ink-soft">{t("verify.transcript.id", { id: result.student.studentId })}</p>
                    )}
                  </div>
                </div>

                <div className="flex items-start gap-2 rounded-lg bg-gold-fill/10 px-3 py-2.5 text-xs text-ink-soft">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-gold-ink" aria-hidden="true" />
                  <p>
                    {t("verify.transcript.issuedNote", { date: formatDateLong(result.issuedAt) })}
                    {result.share.expiresAt && <> {t("verify.transcript.validUntil", { date: formatDateLong(result.share.expiresAt) })}</>}
                  </p>
                </div>

                {(result.gpa != null || result.overallPercent != null) && (
                  <dl className="grid grid-cols-2 gap-3 text-sm">
                    <div className="rounded-lg border border-hairline px-3 py-2.5">
                      <dt className="text-xs uppercase tracking-wide text-ink-soft">{t("verify.transcript.gpa")}</dt>
                      <dd className="font-serif text-2xl font-semibold text-ink">
                        {result.gpa != null ? formatNumber(result.gpa, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : t("verify.transcript.na")}
                      </dd>
                    </div>
                    <div className="rounded-lg border border-hairline px-3 py-2.5">
                      <dt className="text-xs uppercase tracking-wide text-ink-soft">{t("verify.transcript.overall")}</dt>
                      <dd className="font-serif text-2xl font-semibold text-ink">
                        {result.overallPercent != null ? `${formatNumber(result.overallPercent)}%` : t("verify.transcript.na")}
                      </dd>
                    </div>
                  </dl>
                )}
                {!!result.creditsEarned && (
                  <p className="text-sm text-ink-soft" data-testid="verify-credits">{t("onboard.transcript.creditsEarnedPlain", { count: result.creditsEarned })}</p>
                )}

                {result.courses.length === 0 ? (
                  <p className="py-6 text-center text-ink-soft">{t("verify.transcript.empty")}</p>
                ) : (
                  <ul className="divide-y divide-hairline">
                    {result.courses.map((c, i) => {
                      const meta = [
                        c.code,
                        c.term,
                        courseDates(c),
                        c.credits != null ? t("verify.transcript.credits", { count: c.credits }) : null,
                        c.archived
                          ? c.programName
                            ? t("verify.transcript.archivedProgram", { program: c.programName })
                            : t("verify.transcript.archived")
                          : null,
                        c.priorRecord
                          ? c.sourceInstitution
                            ? t("onboard.transcript.priorFrom", { school: c.sourceInstitution })
                            : t("onboard.transcript.prior")
                          : null,
                        c.priorRecord && c.completed === false ? t("onboard.transcript.notCompleted") : null,
                      ]
                        .filter(Boolean)
                        .join(" · ");
                      return (
                        <li key={i} className="py-4 text-sm">
                          <div className="flex items-baseline justify-between gap-4">
                            <span className="min-w-0 break-words font-medium text-ink">{c.title}</span>
                            <span className="shrink-0 text-right">
                              <span className="font-serif text-xl font-semibold text-ink">
                                {c.letterGrade ?? t("verify.transcript.inProgress")}
                              </span>
                              {c.finalPercent != null && (
                                <span className="ml-2 text-xs text-ink-soft">{formatNumber(c.finalPercent)}%</span>
                              )}
                            </span>
                          </div>
                          <QuizzesWaiting count={c.quizzesWaiting} className="text-ink-soft" />
                          {meta && <p className="mt-0.5 text-xs text-ink-soft">{meta}</p>}
                          {c.priorRecord && c.note && <p className="mt-0.5 text-xs italic text-ink-soft">{c.note}</p>}
                        </li>
                      );
                    })}
                  </ul>
                )}
                <button
                  type="button"
                  className="inline-flex min-h-12 py-2 text-center w-full items-center justify-center rounded-full border border-ink/20 font-medium text-ink transition-colors hover:border-ink/45"
                  onClick={() => {
                    setResult(null);
                    setCode("");
                  }}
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
