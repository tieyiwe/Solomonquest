import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useListSchools } from "@workspace/api-client-react";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Search, GraduationCap, ArrowRight, Loader2 } from "lucide-react";
import { Container, Eyebrow, schoolTileColors, PaperBackdrop, inlineLink } from "@/components/public/Primitives";
import { authInput } from "@/components/public/AuthShell";
import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey } from "@workspace/api-client-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { joinSchool } from "@/lib/joinSchool";
import { rich } from "@/components/public/RichText";
import { t } from "@/i18n";

export default function OnboardingJoin() {
  const [, setLocation] = useLocation();
  const [query, setQuery] = useState("");
  const { data: schools, isLoading } = useListSchools();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [joiningId, setJoiningId] = useState<string | null>(null);

  const filtered = (schools ?? []).filter(
    (s) => s.name?.toLowerCase().includes(query.toLowerCase()) || s.slug?.toLowerCase().includes(query.toLowerCase()),
  );

  async function handleSelect(schoolId: string, schoolName: string) {
    // Already signed in without a school (e.g. sent here from
    // /onboarding/setup): join directly instead of re-registering.
    if (user && !user.schoolId) {
      setJoiningId(schoolId);
      const err = await joinSchool(schoolId).catch(() => t("auth.register.joinFailed"));
      if (err) {
        toast.error(err);
        setJoiningId(null);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
      toast.success(t("auth.join.welcomeToast", { school: schoolName }));
      setLocation("/dashboard/student");
      return;
    }
    setLocation(`/auth/register?schoolId=${encodeURIComponent(schoolId)}&schoolName=${encodeURIComponent(schoolName)}`);
  }

  return (
    <PublicLayout>
      <PaperBackdrop>
        <Container className="max-w-2xl py-14 sm:py-20">
          <div className="text-center">
            <Eyebrow className="justify-center">{t("public.cta.joinSchool")}</Eyebrow>
            <h1 className="sq-h2 mt-5 text-ink">{t("auth.join.title")}</h1>
            <p className="sq-lead mx-auto mt-4 max-w-lg text-ink-soft">
              {t("auth.join.lead")}
            </p>
          </div>

          <div className="relative mt-10">
            <label htmlFor="school-search" className="sr-only">
              {t("auth.join.search")}
            </label>
            <Search
              className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft"
              aria-hidden="true"
            />
            <Input
              id="school-search"
              type="search"
              className={`${authInput} h-14 pl-11`}
              placeholder={t("auth.join.search")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoComplete="off"
            />
          </div>

          <div className="mt-6" aria-live="polite">
            {isLoading ? (
              <div className="space-y-3">
                {[1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-[84px] w-full rounded-2xl" />
                ))}
              </div>
            ) : filtered.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-hairline px-6 py-14 text-center">
                <GraduationCap className="mx-auto h-7 w-7 text-gold-ink" aria-hidden="true" />
                <p className="mt-3 font-serif text-xl text-ink">
                  {query ? t("auth.join.noMatch", { query }) : t("auth.join.noneListed")}
                </p>
                <p className="mt-1 text-sm text-ink-soft">
                  {t("auth.join.emptyHint")}
                </p>
              </div>
            ) : (
              <ul className="space-y-3">
                {filtered.map((school) => {
                  const busy = joiningId === school.id;
                  return (
                    <li key={school.id}>
                      <button
                        type="button"
                        onClick={() => handleSelect(school.id, school.name ?? "")}
                        disabled={joiningId !== null}
                        className="group flex w-full items-center gap-4 rounded-2xl border border-hairline bg-paper-card p-4 text-left transition-[border-color,box-shadow,transform] duration-300 hover:-translate-y-0.5 hover:border-gold-fill/50 hover:shadow-[0_20px_40px_-28px_rgba(20,29,51,0.5)] disabled:opacity-60 disabled:hover:translate-y-0"
                      >
                        <span
                          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl font-serif text-xl font-semibold"
                          style={schoolTileColors(school.primaryColor)}
                          aria-hidden="true"
                        >
                          {(school.name ?? "?").charAt(0)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-serif text-xl font-semibold text-ink">
                            {school.name}
                          </span>
                          {school.slug && (
                            <span className="block truncate text-sm text-ink-soft">solomonquest.com/{school.slug}</span>
                          )}
                        </span>
                        {busy ? (
                          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-ink-soft" aria-label={t("auth.join.joining")} />
                        ) : (
                          <ArrowRight
                            className="h-5 w-5 shrink-0 text-ink-soft transition-transform duration-300 group-hover:translate-x-0.5 group-hover:text-gold-ink"
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <p className="mt-10 text-center text-sm text-ink-soft">
            {rich(t("auth.join.startInstead"), {
              link: (s) => (
                <Link href="/auth/register" className={inlineLink}>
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
