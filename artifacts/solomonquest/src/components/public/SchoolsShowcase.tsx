import { useState } from "react";
import { Link } from "wouter";
import { ArrowDown, ArrowRight, GraduationCap } from "lucide-react";
import { SafeImage, sizedImageUrl } from "@/components/common/SafeImage";
import { BrandTile } from "@/components/brand/BrandMark";
import { Carousel, type CarouselSlide } from "@/components/public/Carousel";
import { HSMM_NAME } from "@/components/public/HeroSlideshow";
import { Container, Eyebrow, goldCta, nightCta, schoolTileColors } from "@/components/public/Primitives";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadFailed } from "@/components/common/States";
import { START_SCHOOL_PATH } from "@/lib/joinSchool";
import { coverColor, UNBRANDED_COVER } from "@/lib/schoolCover";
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

/** With fewer schools than this, two more slides keep it moving: the platform, and an invitation to apply to HSMM. */
const ENOUGH_SCHOOLS = 3;

/**
 * "Schools on SolomonQuest", right under the home page's hero: a night band
 * where each school has its own slide. The list comes from the API, so a new
 * school joins the rotation by itself. "Show all" opens them as a list.
 */
/** `onRetry`: the schools could not be read, which is not the same as none being there. */
export function SchoolsShowcase({ schools, hsmmId, isLoading, onRetry }: { schools: ShowcaseSchool[]; hsmmId?: string | null; isLoading: boolean; onRetry?: () => void }) {
  const [all, setAll] = useState(false);
  const hsmm = schools.find((x) => x.id === hsmmId);
  const slides: CarouselSlide[] = schools.map((school) => ({
    key: `school-${school.slug}`,
    label: school.name,
    node: (near) => <SchoolSlide school={school} near={near} />,
  }));
  if (schools.length < ENOUGH_SCHOOLS) {
    if (hsmm) slides.push({ key: "apply-hsmm", label: t("public.home.schools.hsmm.cta"), node: <ApplyHsmmSlide school={hsmm} /> });
    slides.push({ key: "platform", label: "SolomonQuest", node: <PlatformSlide /> });
  }
  const grid = schools.length === 2 ? "mx-auto max-w-4xl sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-3";

  return (
    <section
      id="explore"
      aria-labelledby="schools-heading"
      className="relative isolate scroll-mt-16 overflow-hidden border-y border-[#c9a054]/40 bg-[#141d33] py-10 text-[#f4efe3] sm:py-16"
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
          <Skeleton className="mx-auto mt-8 h-[26rem] max-w-4xl rounded-3xl bg-white/10 md:h-80" />
        ) : schools.length > 0 ? (
          <>
            <div className="mx-auto mt-8 max-w-4xl">
              <Carousel slides={slides} label={t("public.home.schools.title")} testId="schools-slideshow" slideTestId="schools-slide" onNight />
            </div>
            {schools.length > 1 && !all && (
              <div className="mt-6 text-center">
                <button type="button" className={nightCta} onClick={() => setAll(true)} data-testid="home-schools-all">
                  {t("public.home.schools.showAll", { count: schools.length })}
                </button>
              </div>
            )}
            {all && (
              <ul className={`mt-10 grid grid-cols-1 gap-5 ${grid}`}>
                {schools.map((school) => (
                  <li key={school.id} className="min-w-0">
                    <SchoolCard school={school} />
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : onRetry ? (
          <div className="mx-auto mt-10 max-w-xl rounded-2xl bg-paper text-ink"><LoadFailed onRetry={onRetry} /></div>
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

const slideFrame = "grid h-full overflow-hidden rounded-3xl border border-white/10 bg-paper-card text-ink shadow-[0_30px_60px_-34px_rgba(0,0,0,0.9)] md:grid-cols-[1.05fr_1fr]";
const slideCover = "relative flex min-h-28 items-center justify-center overflow-hidden p-4 md:min-h-80 md:p-6";
const slideBody = "flex min-w-0 flex-col items-start justify-center px-5 py-6 sm:px-8 sm:py-7";

function SlideText({ eyebrow, title, body }: { eyebrow: string; title: string; body: string }) {
  return (
    <>
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-gold-ink">{eyebrow}</p>
      <h3 className="mt-2 max-w-full break-words font-serif text-2xl font-semibold leading-tight sm:text-3xl">{title}</h3>
      <p className="mt-3 line-clamp-4 max-w-full break-words text-ink-soft">{body}</p>
    </>
  );
}

function SchoolSlide({ school, near }: { school: ShowcaseSchool; near: boolean }) {
  const tile = schoolTileColors(coverColor(school));
  const initial = school.name.charAt(0);
  return (
    <div className={slideFrame}>
      <div className={slideCover} style={{ backgroundColor: tile.backgroundColor }} aria-hidden="true">
        {near && school.bannerUrl && (
          <SafeImage src={sizedImageUrl(school.bannerUrl, 1000)} alt="" decoding="async" className="absolute inset-0 h-full w-full object-cover" fallback={null} />
        )}
        <span className="relative flex h-20 w-20 items-center justify-center overflow-hidden rounded-3xl border-4 border-paper-card font-serif text-4xl font-semibold shadow-lg md:h-28 md:w-28" style={tile}>
          {near && school.logoUrl ? (
            <SafeImage src={sizedImageUrl(school.logoUrl, 224)} alt="" decoding="async" width={112} height={112} className="h-full w-full bg-white object-contain p-1.5" fallback={initial} />
          ) : (
            initial
          )}
        </span>
      </div>
      <div className={slideBody}>
        <SlideText eyebrow={t("public.slides.school.eyebrow")} title={school.name} body={school.tagline?.trim() || t("public.slides.school.fallback")} />
        <Link href={`/${school.slug}`} className={`${goldCta} mt-6 max-w-full`} data-testid={`home-slide-link-${school.slug}`}>
          {t("public.slides.school.visit")} <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
}

function ApplyHsmmSlide({ school }: { school: ShowcaseSchool }) {
  return (
    <div className={slideFrame}>
      <div className={slideCover} style={{ background: `radial-gradient(circle at 30% 20%, #6b3fa8, ${UNBRANDED_COVER} 70%)` }} aria-hidden="true">
        <GraduationCap className="h-20 w-20 text-[#e3c684] md:h-32 md:w-32" strokeWidth={1.25} />
      </div>
      <div className={slideBody}>
        <SlideText eyebrow={t("public.slides.hsmm.eyebrow")} title={t("public.home.schools.hsmm.title", { school: HSMM_NAME })} body={t("public.home.schools.hsmm.body")} />
        <Link href={`/${school.slug}/apply`} className={`${goldCta} mt-6 max-w-full`} data-testid="home-slide-apply-hsmm">
          {t("public.home.schools.hsmm.cta")} <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
}

function PlatformSlide() {
  return (
    <div className={slideFrame}>
      <div className={slideCover} style={{ background: "radial-gradient(circle at 70% 20%, #2c3d68, #141d33 70%)" }} aria-hidden="true">
        <BrandTile className="h-20 w-20 md:h-28 md:w-28" rounded="rounded-3xl" />
      </div>
      <div className={slideBody}>
        <SlideText eyebrow={t("public.home.schools.platform.eyebrow")} title={t("public.home.schools.platform.title")} body={t("public.home.schools.platform.body")} />
        <Link href={START_SCHOOL_PATH} className={`${goldCta} mt-6 max-w-full`} data-testid="home-slide-create">
          {t("public.cta.createSchool")} <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
}

/** The hero's way in: the schools' logos and "Explore schools", in the section's own colours. */
export function SchoolsHeroButton({ schools }: { schools: ShowcaseSchool[] }) {
  return (
    <a
      href="#explore"
      data-testid="hero-see-schools"
      className="sq-rise mt-7 flex w-full max-w-md flex-wrap items-center gap-3 rounded-2xl border border-[#c9a054]/60 bg-[#141d33] p-3 text-[#f4efe3] shadow-[0_18px_40px_-22px_rgba(20,29,51,0.9)] transition-transform duration-300 hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#c9a054]"
      style={{ ["--i" as string]: 3 }}
    >
      <span className="flex shrink-0 -space-x-3" aria-hidden="true">
        {schools.slice(0, 3).map((school) => (
          <span
            key={school.id}
            className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-xl border-2 border-[#f4efe3] font-serif font-semibold"
            style={schoolTileColors(coverColor(school))}
          >
            {school.logoUrl ? (
              <SafeImage src={sizedImageUrl(school.logoUrl, 96)} alt="" decoding="async" width={40} height={40} className="h-full w-full bg-white object-contain p-0.5" fallback={school.name.charAt(0)} />
            ) : (
              school.name.charAt(0)
            )}
          </span>
        ))}
      </span>
      {/* The words go under the logos when large text leaves them no room beside. */}
      <span className="min-w-0 flex-1 !basis-28">
        <span className="block break-words font-semibold leading-snug">{t("public.nav.explore")}</span>
        <span className="block break-words text-sm leading-snug text-[#d6b673]">{t("public.home.schools.title")}</span>
      </span>
      <ArrowDown className="h-5 w-5 shrink-0 text-[#d6b673]" aria-hidden="true" />
    </a>
  );
}

function SchoolCard({ school }: { school: ShowcaseSchool }) {
  const tile = schoolTileColors(coverColor(school));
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
