import { useEffect } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useListSchools } from "@workspace/api-client-react";
import { ArrowRight, Building2, Clock, LogOut, Mail, Search, XCircle } from "lucide-react";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Container, Eyebrow, PaperBackdrop, PaperCard, inlineLink } from "@/components/public/Primitives";
import { useAuth } from "@/contexts/AuthContext";
import { LoadFailed } from "@/components/common/States";
import { useHasKeptRecords } from "@/components/deletion/KeptRecords";
import { apiJson } from "@/lib/apiClient";
import { platformRefusal, usePlatformStatus } from "@/lib/platformStatus";
import { PENDING_INVITE_KEY } from "@/lib/joinSchool";
import { formatDate } from "@/i18n/format";
import { hasKey, t } from "@/i18n";

interface MyRequest { status: "pending" | "approved" | "rejected"; suggestedSchoolName: string }
interface MyApplication { id: string; schoolId: string; status: string; createdAt: string; kind?: string }

const REQUEST = {
  pending: { icon: Clock, text: "auth.noSchool.requestPending", tone: "bg-gold-fill/15 text-gold-ink" },
  rejected: { icon: XCircle, text: "auth.noSchool.requestRejected", tone: "bg-destructive/10 text-destructive" },
} as const;

const tile =
  "group flex h-full items-start gap-4 rounded-2xl border border-hairline bg-paper-card p-5 text-left transition-colors hover:border-gold-fill/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * The home of someone signed in who belongs to no school: they never joined
 * one, or were removed from it. ProtectedRoute shows it in place of the
 * dashboard home, which was an empty page with no way forward. It offers
 * joining a school (by applying) and creating one, and shows what is already
 * under way: a request for a school, and their applications.
 */
export function NoSchoolHome() {
  const { user, session, signOut } = useAuth();
  const [, setLocation] = useLocation();
  const me = user?.id ?? "";
  const request = useQuery({ queryKey: ["no-school", me, "request"], queryFn: () => apiJson<MyRequest | null>("/api/school-requests/mine"), retry: 1 });
  const applications = useQuery({ queryKey: ["no-school", me, "applications"], queryFn: () => apiJson<MyApplication[]>("/api/applications"), retry: 1 });
  const { data: schools } = useListSchools();
  const hasRecords = useHasKeptRecords();
  const { registrationOpen } = usePlatformStatus();
  const schoolName = (id: string) => (schools ?? []).find((s) => s.id === id)?.name ?? t("auth.noSchool.aSchool");

  // An invitation accepted at sign-up, before the email was confirmed: that page finishes it.
  const pendingInvite = (session?.user?.user_metadata as Record<string, unknown> | undefined)?.[PENDING_INVITE_KEY];
  useEffect(() => {
    if (typeof pendingInvite === "string" && pendingInvite) setLocation("/onboarding/setup");
  }, [pendingInvite, setLocation]);

  const requestUnknown = request.isError && request.data === undefined;
  const appsUnknown = applications.isError && applications.data === undefined;
  const mine = request.data ?? null;
  // An approved one is history here: they have since left that school.
  const asked = mine && mine.status !== "approved" ? REQUEST[mine.status] : null;
  const AskedIcon = asked?.icon ?? Clock;
  const apps = Array.isArray(applications.data) ? applications.data.slice(0, 10) : [];
  const statusLabel = (s: string) => (hasKey(`student.overview.appStatuses.${s}`) ? t(`student.overview.appStatuses.${s}`) : s);

  return (
    <PublicLayout>
      <PaperBackdrop>
        <Container className="max-w-3xl py-12 sm:py-20">
          <div data-testid="no-school-home">
            <Eyebrow>{t("auth.noSchool.eyebrow")}</Eyebrow>
            <h1 className="sq-h2 mt-4 text-ink">{t("auth.noSchool.title")}</h1>
            <p className="sq-lead mt-4 text-ink-soft">
              {user?.firstName ? t("auth.noSchool.lead", { name: user.firstName }) : t("auth.noSchool.leadNoName")}
            </p>

            {/* Not known is said: a request on its way or an application missing here looks like it was lost. */}
            {(requestUnknown || appsUnknown) && (
              <LoadFailed className="mt-8" onRetry={() => { if (requestUnknown) void request.refetch(); if (appsUnknown) void applications.refetch(); }} />
            )}

            {mine && asked && (
              <PaperCard className="mt-8 p-5">
                <div className="flex flex-wrap items-center gap-4" data-testid={`no-school-request-${mine.status}`}>
                  <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${asked.tone}`}>
                    <AskedIcon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <p className="min-w-0 flex-1 basis-48 break-words font-medium text-ink">{t(asked.text, { school: mine.suggestedSchoolName })}</p>
                  <Link href="/onboarding/setup" className={`${inlineLink} inline-flex min-h-11 items-center`}>
                    {t("auth.noSchool.seeRequest")}
                  </Link>
                </div>
              </PaperCard>
            )}

            <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Link href="/onboarding/join" className={tile} data-testid="no-school-join">
                <Search className="mt-1 h-5 w-5 shrink-0 text-gold-ink" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block font-serif text-xl font-semibold text-ink">{t("auth.noSchool.joinTitle")}</span>
                  <span className="mt-1 block text-sm text-ink-soft">{t("auth.noSchool.joinBody")}</span>
                </span>
                <ArrowRight className="mt-1.5 h-4 w-4 shrink-0 text-ink-soft" aria-hidden="true" />
              </Link>
              {/* One request at a time: while it is reviewed, the card above leads to it. */}
              {request.data !== undefined && mine?.status !== "pending" && (registrationOpen ? (
                <Link href="/onboarding/setup?new=1" className={tile} data-testid="no-school-create">
                  <Building2 className="mt-1 h-5 w-5 shrink-0 text-gold-ink" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-serif text-xl font-semibold text-ink">{t("auth.noSchool.createTitle")}</span>
                    <span className="mt-1 block text-sm text-ink-soft">{t("auth.noSchool.createBody")}</span>
                  </span>
                  <ArrowRight className="mt-1.5 h-4 w-4 shrink-0 text-ink-soft" aria-hidden="true" />
                </Link>
              ) : (
                <p className="rounded-2xl border border-hairline bg-paper-card p-5 text-sm text-ink-soft" data-testid="no-school-closed">{platformRefusal("registration_closed")}</p>
              ))}
            </div>

            <p className="mt-6 flex items-start gap-2 text-sm text-ink-soft">
              <Mail className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t("auth.noSchool.invite")}</span>
            </p>

            {apps.length > 0 && (
              <section className="mt-10" aria-labelledby="no-school-apps">
                <h2 id="no-school-apps" className="font-serif text-xl font-semibold text-ink">{t("auth.noSchool.applications")}</h2>
                <ul className="mt-3 divide-y divide-hairline rounded-2xl border border-hairline bg-paper-card" data-testid="no-school-applications">
                  {apps.map((a) => (
                    <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3 text-sm">
                      <span className="min-w-0 break-words font-medium text-ink">{schoolName(a.schoolId)}</span>
                      <span className="text-ink-soft">{statusLabel(a.status)} · {formatDate(a.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <div className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-1 border-t border-hairline pt-4 text-sm">
              {hasRecords && (
                <Link href="/school-records" className={`${inlineLink} inline-flex min-h-11 items-center`} data-testid="no-school-records">
                  {t("records.kept.profile")}
                </Link>
              )}
              {user?.role === "student" && (
                <Link href="/dashboard/student/transcript" className={`${inlineLink} inline-flex min-h-11 items-center`}>
                  {t("auth.noSchool.records")}
                </Link>
              )}
              <button type="button" onClick={() => void signOut()} className={`${inlineLink} inline-flex min-h-11 items-center gap-1.5`} data-testid="no-school-sign-out">
                <LogOut className="h-4 w-4" aria-hidden="true" />
                {t("auth.noSchool.signOut")}
              </button>
            </div>
          </div>
        </Container>
      </PaperBackdrop>
    </PublicLayout>
  );
}
