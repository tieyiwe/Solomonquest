import { useState } from "react";
import { Link } from "wouter";
import { ArrowRight, GraduationCap } from "lucide-react";
import { SafeImage, sizedImageUrl } from "@/components/common/SafeImage";
import { Container, Eyebrow, nightCta, schoolTileColors } from "@/components/public/Primitives";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/i18n";

export interface ShowcaseSchool {
  id: string;
  name: string;
  slug: string;
  logoUrl?: string | null;
  primaryColor?: string | null;
  tagline?: string | null;
  bannerUrl?: string | null;
}

/** Shown before "Show all": the section sits high on the page, so it stays short. */
const FIRST = 6;

/**
 * "Schools on SolomonQuest", right under the home page's hero: a night band
 * with one card per school (its banner or colour, logo, name and tagline).
 */
export function SchoolsShowcase({ schools, isLoading }: { schools: ShowcaseSchool[]; isLoading: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? schools : schools.slice(0, FIRST);
  // One or two schools: wider cards in the middle, never a row with a hole in it.
  const grid =
    schools.length === 1 ? "mx-auto max-w-xl" : schools.length === 2 ? "mx-auto max-w-4xl sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-3";

  return (
    <section
      id="explore"
      aria-labelledby="schools-heading"
      className="relative isolate scroll-mt-16 overflow-hidden border-y border-[#c9a054]/40 bg-[#141d33] py-14 text-[#f4efe3] sm:py-20"
      data-testid="home-schools"
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
        <div className="absolute left-1/2 top-[-18rem] h-[36rem] w-[36rem] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,rgba(201,160,84,0.24),transparent)]" />
        <div className="sq-grain absolute inset-0 opacity-[0.05] mix-blend-screen" />
      </div>
      <Container>
        <div className="mx-auto flex max-w-2xl flex-col items-center text-center">
          <Eyebrow onNight>{t("public.home.schools.eyebrow")}</Eyebrow>
          <h2 id="schools-heading" className="sq-h2 mt-4 break-words">{t("public.home.schools.title")}</h2>
          <p className="mt-3 text-[#b8bdc8]">{t("public.home.schools.lead")}</p>
        </div>

        {isLoading ? (
          <div className="mt-10 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-64 rounded-2xl bg-white/10" />
            ))}
          </div>
        ) : schools.length > 0 ? (
          <>
            <ul className={`mt-10 grid grid-cols-1 gap-5 ${grid}`}>
              {shown.map((school) => (
                <li key={school.id} className="min-w-0">
                  <SchoolCard school={school} />
                </li>
              ))}
            </ul>
            {schools.length > FIRST && !all && (
              <div className="mt-9 text-center">
                <button type="button" className={nightCta} onClick={() => setAll(true)} data-testid="home-schools-all">
                  {t("public.home.schools.showAll", { count: schools.length })}
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="mt-10 rounded-2xl border border-dashed border-white/25 p-10 text-center">
            <GraduationCap className="mx-auto h-8 w-8 text-[#d6b673]" aria-hidden="true" />
            <p className="mt-3 font-serif text-xl">{t("public.home.schools.emptyTitle")}</p>
            <p className="mt-1 text-sm text-[#b8bdc8]">{t("public.home.schools.emptyBody")}</p>
          </div>
        )}
      </Container>
    </section>
  );
}

function SchoolCard({ school }: { school: ShowcaseSchool }) {
  const tile = schoolTileColors(school.primaryColor);
  const initial = school.name.charAt(0);
  return (
    <Link
      href={`/${school.slug}`}
      data-testid={`home-school-${school.slug}`}
      className="group flex h-full flex-col overflow-hidden rounded-2xl border border-white/10 bg-paper-card text-ink shadow-[0_24px_50px_-30px_rgba(0,0,0,0.8)] transition-[transform,box-shadow] duration-300 hover:-translate-y-1 hover:ring-2 hover:ring-[#c9a054] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#c9a054]"
    >
      <span className="relative block h-28 overflow-hidden sm:h-32" style={{ backgroundColor: tile.backgroundColor }} aria-hidden="true">
        {school.bannerUrl && (
          <SafeImage
            src={sizedImageUrl(school.bannerUrl, 800)}
            alt=""
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
            fallback={null}
          />
        )}
      </span>
      <span className="flex flex-1 flex-col px-5 pb-5">
        <span
          className="relative -mt-8 flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl border-4 border-paper-card font-serif text-2xl font-semibold"
          style={tile}
          aria-hidden="true"
        >
          {school.logoUrl ? (
            <SafeImage
              src={sizedImageUrl(school.logoUrl, 128)}
              alt=""
              loading="lazy"
              decoding="async"
              width={64}
              height={64}
              className="h-full w-full bg-white object-contain p-1"
              fallback={initial}
            />
          ) : (
            initial
          )}
        </span>
        <span className="mt-3 block break-words font-serif text-xl font-semibold leading-snug text-ink">{school.name}</span>
        {school.tagline && <span className="mt-1 line-clamp-2 text-sm text-ink-soft">{school.tagline}</span>}
        <span className="mt-auto flex items-center justify-between gap-3 pt-4 text-sm font-semibold text-gold-ink">
          <span className="min-w-0">{t("public.home.schools.cardSub")}</span>
          <ArrowRight className="h-4 w-4 shrink-0 transition-transform duration-300 group-hover:translate-x-1" aria-hidden="true" />
        </span>
      </span>
    </Link>
  );
}
