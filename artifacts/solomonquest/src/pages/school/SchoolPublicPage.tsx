import { isLibraryCover } from "@/lib/coverLibrary";
import { LoadFailed } from "@/components/common/States";
import { okJson } from "@/lib/okJson";
import { useState, useEffect, useRef, useCallback } from "react";
import { SafeImage, sizedImageUrl } from "@/components/common/SafeImage";
import { Link, useLocation, useParams } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { hexToRgb, rgbToHsl, readableOn, hslHex } from "@/lib/schoolTheme";
import { ProgramPricingSection } from "@/components/admissions/ProgramPricingSection";
import { StandaloneCoursesSection } from "@/components/public/StandaloneCoursesSection";
import { GivingSection } from "@/components/giving/GivingSection";
import { fetchPublicGiving, type PublicGiving } from "@/lib/giving";
import { fetchStandaloneCourses, type StandaloneList } from "@/lib/standalone";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { SchoolUnavailable, SuspendedPreviewBanner } from "@/components/public/SchoolUnavailable";
import { isSchoolUnavailable, publicFetch } from "@/lib/publicFetch";
import { SchoolThemeScope } from "@/components/public/SchoolTheme";
import { Container, Eyebrow, PaperBackdrop, goldCta, quietCta } from "@/components/public/Primitives";
import { rich } from "@/components/public/RichText";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { t } from "@/i18n";
import { formatDayShort, formatClock, formatTime } from "@/i18n/format";
import {
  BookOpen,
  Users,
  Award,
  Star,
  Globe,
  Clock,
  Lightbulb,
  Heart,
  Shield,
  Zap,
  Target,
  Layers,
  ChevronLeft,
  ChevronRight,
  Facebook,
  Instagram,
  Linkedin,
  Youtube,
  Twitter,
  Menu,
  X,
} from "lucide-react";

// ─── Types ───────────────────────────────────────────────────────────────────

interface BannerSlide {
  image_url: string;
  title: string;
  subtitle?: string;
  cta_label?: string;
  // The branding editor (AdminSchoolBranding) saves the button text as cta_text.
  cta_text?: string;
  cta_url?: string;
  overlay_color?: string;
  overlay_opacity?: number;
}

interface Stat {
  icon?: string;
  value: string;
  label: string;
}

interface Feature {
  icon?: string;
  title: string;
  description: string;
}

interface Testimonial {
  quote: string;
  name: string;
  role?: string;
  avatar_url?: string;
}

interface SocialLinks {
  facebook?: string;
  instagram?: string;
  linkedin?: string;
  youtube?: string;
  twitter?: string;
  website?: string;
}

interface HeroSettings {
  interval_seconds?: number;
  auto_advance?: boolean;
  animation?: string;
}

// The branding editor offers these icon names (PascalCase).
const ICONS: Record<string, React.ComponentType<{ size?: number; color?: string }>> = {
  users: Users,
  award: Award,
  star: Star,
  book: BookOpen,
  bookopen: BookOpen,
  clock: Clock,
  globe: Globe,
  lightbulb: Lightbulb,
  heart: Heart,
  shield: Shield,
  zap: Zap,
  target: Target,
  layers: Layers,
};

/** Only http(s) links; anything else (javascript:, data:, …) is dropped. */
function webUrl(v: unknown): string | undefined {
  return typeof v === "string" && /^https?:\/\/[^\s"'()<>]+$/i.test(v.trim()) ? v.trim() : undefined;
}

/** White or near-black text, whichever is readable on this fill. */
function textOn(hex: string): string {
  const rgb = hexToRgb(hex);
  return rgb ? hslHex(readableOn(rgbToHsl(rgb))) : "#ffffff";
}

// Fonts the editor offers, and how to ask Google Fonts for them.
const GOOGLE_FONTS: Record<string, string> = {
  Inter: "Inter",
  Poppins: "Poppins",
  Montserrat: "Montserrat",
  "Playfair Display": "Playfair+Display",
  Merriweather: "Merriweather",
  Lora: "Lora",
  Raleway: "Raleway",
  "Open Sans": "Open+Sans",
  Roboto: "Roboto",
  Lato: "Lato",
  "Source Sans Pro": "Source+Sans+3",
};
const fontStack = (f?: string) =>
  f ? `'${f}'${f === "Source Sans Pro" ? ", 'Source Sans 3'" : ""}, var(--app-font-sans)` : undefined;

interface Course {
  id: string | number;
  title: string;
  programId?: string | null;
  code?: string;
  description?: string;
  teacherName?: string;
  isLive?: boolean;
  classDate?: string | null;
  classStartTime?: string | null;
  term?: string;
}

interface School {
  id: string | number;
  name: string;
  slug: string;
  logo_url?: string;
  logoUrl?: string;
  tagline?: string;
  primary_color?: string;
  primaryColor?: string;
  secondary_color?: string;
  secondaryColor?: string;
  accent_color?: string;
  heading_color?: string;
  headingColor?: string;
  heading_font?: string;
  headingFont?: string;
  body_font?: string;
  border_radius?: "sharp" | "rounded" | "pill";
  hero_animation?: "fade" | "slide" | "zoom" | "none";
  hero_settings?: HeroSettings;
  banner_slides?: BannerSlide[];
  stats_visible?: boolean;
  stats?: Stat[];
  features_section?: Feature[];
  features?: Feature[];
  testimonials?: Testimonial[];
  social_links?: SocialLinks;
  announcement_banner?: string;
  announcement_text?: string;
  show_announcement?: boolean;
  announcement_color?: string;
  announcement_bg_color?: string;
  custom_css?: string;
  customCss?: string;
  courses?: Course[];
  branding?: Record<string, unknown>;
  social_facebook?: string;
  social_instagram?: string;
  social_linkedin?: string;
  social_youtube?: string;
  social_twitter?: string;
  social_website?: string;
  description?: string;
}

// ─── Small helpers ───────────────────────────────────────────────────────────

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    setReduced(mq.matches);
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

// ─── HeroCarousel ────────────────────────────────────────────────────────────
// The school's own banner slides. Auto-advance pauses on hover / focus, and is
// off for reduced motion; inactive slides are hidden from assistive tech.

function HeroCarousel({
  slides,
  animation,
  intervalSeconds,
  autoAdvance,
  headingFont,
  primaryColor,
  schoolName,
  onApply,
}: {
  slides: BannerSlide[];
  animation: string;
  intervalSeconds: number;
  autoAdvance: boolean;
  headingFont?: string;
  primaryColor: string;
  schoolName: string;
  onApply: () => void;
}) {
  const [current, setCurrent] = useState(0);
  const [prev, setPrev] = useState<number | null>(null);
  const [direction, setDirection] = useState<"left" | "right">("right");
  const [paused, setPaused] = useState(false);
  const reduced = usePrefersReducedMotion();
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const goTo = useCallback(
    (index: number, dir: "left" | "right" = "right") => {
      setPrev(current);
      setDirection(dir);
      setCurrent(index);
    },
    [current],
  );
  const next = useCallback(() => goTo((current + 1) % slides.length, "right"), [current, slides.length, goTo]);
  const prev_ = useCallback(
    () => goTo((current - 1 + slides.length) % slides.length, "left"),
    [current, slides.length, goTo],
  );

  useEffect(() => {
    if (slides.length <= 1 || !autoAdvance || animation === "none" || paused || reduced) return;
    timerRef.current = setInterval(next, Math.max(3, intervalSeconds) * 1000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [next, intervalSeconds, slides.length, autoAdvance, animation, paused, reduced]);

  const getSlideStyle = (index: number): React.CSSProperties => {
    const isActive = index === current;
    const base: React.CSSProperties = {
      position: "absolute",
      inset: 0,
      transition: reduced ? "none" : "opacity 0.6s ease, transform 0.6s ease",
      pointerEvents: isActive ? "auto" : "none",
    };
    if (animation === "slide" && !reduced) {
      if (isActive) return { ...base, transform: "translateX(0)", opacity: 1 };
      if (index === prev)
        return { ...base, transform: direction === "right" ? "translateX(-100%)" : "translateX(100%)", opacity: 0 };
      return { ...base, opacity: 0, transform: "translateX(100%)" };
    }
    if (animation === "zoom" && !reduced) {
      return { ...base, opacity: isActive ? 1 : 0, animation: isActive ? "sqKenBurns 8s ease forwards" : "none" };
    }
    if (animation === "none") return { ...base, opacity: isActive ? 1 : 0, transition: "none" };
    return { ...base, opacity: isActive ? 1 : 0 };
  };

  return (
    <section
      aria-roledescription="carousel"
      aria-label={t("schoolSite.page.highlights", { school: schoolName })}
      className="relative h-[72vh] min-h-[480px] max-h-[820px] w-full overflow-hidden bg-[#0e1527]"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <h1 className="sr-only">{schoolName}</h1>
      {slides.map((slide, i) => {
        const overlayColor = slide.overlay_color ?? "#000000";
        // The branding editor stores opacity as a 0-100 percentage; CSS wants 0-1.
        const rawOpacity = slide.overlay_opacity ?? 0.5;
        const overlayOpacity = rawOpacity > 1 ? rawOpacity / 100 : rawOpacity;
        const ctaLabel = slide.cta_label ?? slide.cta_text;
        const imageUrl = isLibraryCover(slide.image_url) ? slide.image_url : webUrl(slide.image_url);
        const ctaHref =
          slide.cta_url && (webUrl(slide.cta_url) || (/^\/(?!\/)/.test(slide.cta_url) ? slide.cta_url : undefined));
        const active = i === current;
        return (
          <div
            key={i}
            style={getSlideStyle(i)}
            role="group"
            aria-roledescription="slide"
            aria-label={t("schoolSite.page.slideOf", { n: i + 1, total: slides.length })}
            aria-hidden={!active}
          >
            <div
              className="absolute inset-0 bg-cover bg-center"
              style={{ backgroundImage: imageUrl ? `url("${sizedImageUrl(imageUrl)}")` : undefined }}
            />
            <div className="absolute inset-0" style={{ background: overlayColor, opacity: overlayOpacity }} />
            {/* a soft floor so text always reads, whatever the photo */}
            <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-black/10 to-transparent" />
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-end px-6 pb-24 text-center sm:px-14 sm:pb-28">
              <h2
                className="max-w-4xl text-balance break-words text-[clamp(2.1rem,1.4rem+3.6vw,4.5rem)] font-semibold leading-[1.05] tracking-tight text-white"
                style={{
                  fontFamily: headingFont ?? "var(--app-font-serif)",
                  textShadow: "0 2px 20px rgba(0,0,0,0.45)",
                }}
              >
                {slide.title}
              </h2>
              {slide.subtitle && (
                <p
                  className="mt-4 max-w-2xl text-lg text-white/85 sm:text-xl"
                  style={{ textShadow: "0 1px 10px rgba(0,0,0,0.4)" }}
                >
                  {slide.subtitle}
                </p>
              )}
              {ctaLabel &&
                (ctaHref ? (
                  <a
                    href={ctaHref}
                    tabIndex={active ? undefined : -1}
                    className="mt-8 inline-flex min-h-12 py-2 text-center items-center rounded-full px-7 text-base font-semibold shadow-lg transition-transform duration-200 hover:-translate-y-px"
                    style={{ background: primaryColor, color: textOn(primaryColor) }}
                  >
                    {ctaLabel}
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={onApply}
                    tabIndex={active ? undefined : -1}
                    className="mt-8 inline-flex min-h-12 py-2 text-center items-center rounded-full px-7 text-base font-semibold shadow-lg transition-transform duration-200 hover:-translate-y-px"
                    style={{ background: primaryColor, color: textOn(primaryColor) }}
                  >
                    {ctaLabel}
                  </button>
                ))}
            </div>
          </div>
        );
      })}

      {slides.length > 1 && (
        <div className="absolute inset-x-0 bottom-[calc(1rem+env(safe-area-inset-bottom,0px))] z-20 flex items-center justify-center gap-2">
          <button
            type="button"
            aria-label={t("schoolSite.page.prevSlide")}
            onClick={prev_}
            className="flex h-11 w-11 items-center justify-center rounded-full border border-white/30 bg-black/20 text-white backdrop-blur transition-colors hover:bg-black/40"
          >
            <ChevronLeft size={20} />
          </button>
          <div className="flex">
            {slides.map((_, i) => (
              <button
                type="button"
                key={i}
                onClick={() => goTo(i, i > current ? "right" : "left")}
                aria-label={t("schoolSite.page.showSlide", { n: i + 1 })}
                aria-current={i === current ? "true" : undefined}
                className="flex h-11 w-7 items-center justify-center"
              >
                <span
                  className={`block h-1.5 rounded-full bg-white transition-all duration-300 ${i === current ? "w-5 opacity-100" : "w-1.5 opacity-50"}`}
                />
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-label={t("schoolSite.page.nextSlide")}
            onClick={next}
            className="flex h-11 w-11 items-center justify-center rounded-full border border-white/30 bg-black/20 text-white backdrop-blur transition-colors hover:bg-black/40"
          >
            <ChevronRight size={20} />
          </button>
        </div>
      )}
    </section>
  );
}

/** Section heading in the school's heading font and (contrast-checked) colour. */
function SchoolSectionHeading({
  id,
  eyebrow,
  title,
  headingFont,
  sub,
}: {
  id?: string;
  eyebrow: string;
  title: React.ReactNode;
  headingFont?: string;
  sub?: React.ReactNode;
}) {
  return (
    <div className="mx-auto mb-12 max-w-2xl text-center">
      <p className="sq-eyebrow text-ink-soft">{eyebrow}</p>
      <h2
        id={id}
        className="mt-4 text-balance text-[clamp(2rem,1.5rem+2vw,3rem)] font-semibold leading-[1.08] tracking-tight text-[color:var(--school-heading)]"
        style={{ fontFamily: headingFont ?? "var(--app-font-serif)" }}
      >
        {title}
      </h2>
      {sub && <p className="mt-4 text-ink-soft">{sub}</p>}
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

function dashboardPathFor(role?: string | null): string {
  if (role === "admin" || role === "super_admin") return "/dashboard/admin";
  if (role === "teacher") return "/dashboard/teacher";
  return "/dashboard/student"; // staff and student share the student dashboard
}

export default function SchoolPublicPage() {
  const params = useParams<{ slug: string }>();
  const slug = params?.slug ?? "";

  const { user } = useAuth();
  const [school, setSchool] = useState<School | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  // Stand-alone courses anyone can enroll in from here (standalone-enrollment.sql).
  const [standalone, setStandalone] = useState<StandaloneList | null>(null);
  // Sponsor a student / donate, when the school turned them on.
  const [giving, setGiving] = useState<PublicGiving | null>(null);
  const [, setLocation] = useLocation();
  const [loading, setLoading] = useState(true);
  // A suspended school: "temporarily unavailable" (the API refuses it to anyone but platform staff).
  const [unavailable, setUnavailable] = useState(false);
  // No answer isn't "no such school" or "no courses yet".
  const [failed, setFailed] = useState<null | "school" | "courses">(null);
  const [attempt, setAttempt] = useState(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Fetch school + courses
  useEffect(() => {
    if (!slug) return;
    setLoading(true);
    setUnavailable(false);
    setFailed(null);
    let part: "school" | "courses" = "school";
    publicFetch(`/api/schools/slug/${encodeURIComponent(slug)}`)
      .then(async (r) => {
        if (r.ok) return (await r.json()) as School;
        if (isSchoolUnavailable(r.status, await r.json().catch(() => null))) setUnavailable(true);
        else if (r.status >= 500 || r.status === 429) throw new Error(String(r.status));
        return null;
      })
      .then((data: School | null) => {
        if (!data?.id) {
          setSchool(null);
          return null;
        }
        setSchool(data);
        part = "courses";
        void fetchStandaloneCourses(String(data.id)).then(setStandalone);
        fetchPublicGiving(String(data.id)).then(setGiving, () => setGiving(null));
        return publicFetch(`/api/courses/public?school_id=${data.id}`);
      })
      .then((r) => (r ? okJson(r) : []))
      .then((data: Course[]) => setCourses(Array.isArray(data) ? data : []))
      .catch(() => setFailed(part))
      .finally(() => setLoading(false));
  }, [slug, attempt]);

  // Derived values — prefer branding JSONB for rich fields, fall back to individual columns
  const b = school?.branding ?? {};
  // Primary/secondary colour, logo and tagline are real columns (always
  // written on save); copies in the JSON can be stale, so they come last.
  const primaryColor = school?.primary_color ?? school?.primaryColor ?? (b.primary_color as string) ?? "#141d33";
  const secondaryColor =
    school?.secondary_color ?? school?.secondaryColor ?? (b.secondary_color as string) ?? "#c9a054";
  const accentColor =
    (b.accent_color as string) ??
    school?.accent_color ??
    (school?.secondary_color || school?.secondaryColor) ??
    "#c9a054";
  const headingFont = (b.heading_font as string) ?? school?.heading_font ?? school?.headingFont;
  const headingColor = (b.heading_text_color as string) ?? school?.heading_color ?? school?.headingColor;
  const bodyFont = (b.body_font as string) ?? school?.body_font;
  const borderRadius = (b.border_radius as string) ?? school?.border_radius ?? "rounded";
  const borderRadiusClass =
    borderRadius === "sharp" ? "rounded-none" : borderRadius === "pill" ? "rounded-3xl" : "rounded-xl";
  const heroAnimation =
    ((b.hero_settings as Record<string, unknown>)?.animation as string) ?? school?.hero_animation ?? "fade";
  const heroIntervalSeconds = ((b.hero_settings as Record<string, unknown>)?.interval_seconds as number) ?? 5;
  const heroAutoAdvance = ((b.hero_settings as Record<string, unknown>)?.auto_advance as boolean) ?? true;
  const logoUrl = webUrl(school?.logo_url ?? school?.logoUrl ?? (b.logo_url as string));
  const tagline = school?.tagline ?? (b.tagline as string);
  // Only on this page, inside a <style> React fills as text. The server
  // already refuses "<" and @import; this is a second line of defence.
  const rawCss = (b.custom_css as string) ?? school?.custom_css ?? school?.customCss;
  const customCss = rawCss && !/[<]|@import/i.test(rawCss) ? rawCss : undefined;
  const showAnnouncement = (b.show_announcement as boolean) ?? school?.show_announcement ?? false;
  const announcementText = (b.announcement_text as string) ?? school?.announcement_banner ?? "";
  const announcementBgColor = (b.announcement_bg_color as string) ?? school?.announcement_color ?? primaryColor;

  const bannerSlides: BannerSlide[] = (b.banner_slides as BannerSlide[]) ?? school?.banner_slides ?? [];
  const statsVisible = (b.stats_visible as boolean) ?? school?.stats_visible ?? true;
  const stats: Stat[] = (b.stats as Stat[]) ?? school?.stats ?? [];
  const features: Feature[] = (b.features as Feature[]) ?? school?.features ?? school?.features_section ?? [];
  const testimonials: Testimonial[] = (b.testimonials as Testimonial[]) ?? school?.testimonials ?? [];
  const socialLinks: SocialLinks = {
    facebook: webUrl(
      (b.social_facebook as string) || school?.social_facebook || (school?.social_links as SocialLinks)?.facebook,
    ),
    instagram: webUrl(
      (b.social_instagram as string) || school?.social_instagram || (school?.social_links as SocialLinks)?.instagram,
    ),
    linkedin: webUrl(
      (b.social_linkedin as string) || school?.social_linkedin || (school?.social_links as SocialLinks)?.linkedin,
    ),
    youtube: webUrl(
      (b.social_youtube as string) || school?.social_youtube || (school?.social_links as SocialLinks)?.youtube,
    ),
    twitter: webUrl(
      (b.social_twitter as string) || school?.social_twitter || (school?.social_links as SocialLinks)?.twitter,
    ),
    website: webUrl(
      (b.social_website as string) || school?.social_website || (school?.social_links as SocialLinks)?.website,
    ),
  };
  const hasSocial = Object.values(socialLinks).some(Boolean);

  // Load the school's chosen Google fonts for this page only.
  const fontsHref = (() => {
    const fams = Array.from(
      new Set([headingFont, bodyFont].filter((f): f is string => !!f && f !== "Inter" && f in GOOGLE_FONTS)),
    );
    return fams.length
      ? `https://fonts.googleapis.com/css2?${fams.map((f) => `family=${GOOGLE_FONTS[f]}:wght@400;600;700`).join("&")}&display=swap`
      : null;
  })();
  useEffect(() => {
    if (!fontsHref) return;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = fontsHref;
    link.dataset.schoolFonts = "1";
    document.head.appendChild(link);
    return () => link.remove();
  }, [fontsHref]);

  // Closed: the same button opens the list to be told when they open.
  const closed = !!school && (school as unknown as { applicationsOpen?: boolean }).applicationsOpen !== true;
  const applyLabel = t(closed ? "waitlist.site.tellMe" : "schoolSite.page.applyNow");
  // Signed in or not: the apply page confirms a visitor's email with a code
  // (no account needed until the school admits them).
  const handleApply = (programId?: unknown) => {
    window.location.href = `/${slug}/apply${typeof programId === "string" ? `?program=${encodeURIComponent(programId)}` : ""}`;
  };
  // A stand-alone course: enroll straight away (no admissions review).
  const handleEnroll = (courseId: string) => setLocation(`/${slug}/enroll/${courseId}`);
  // The rest (courses inside a program) are applied to through their program.
  const standaloneIds = standalone ? new Set(standalone.courses.map((c) => String(c.id))) : null;
  const programCourses = standaloneIds ? courses.filter((c) => !standaloneIds.has(String(c.id))) : courses;
  const hasStandalone = (standalone?.courses.length ?? 0) > 0;

  // ── Loading ──────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div
        className="flex min-h-screen items-center justify-center bg-paper"
        role="status"
        aria-label={t("schoolSite.page.loading")}
      >
        <div className="flex flex-col items-center gap-4">
          <div className="h-10 w-10 animate-spin rounded-full border-2 border-hairline border-t-ink" />
          <p className="text-sm text-ink-soft">{t("schoolSite.page.loadingDots")}</p>
        </div>
      </div>
    );
  }

  if (!school && unavailable) return <SchoolUnavailable />;

  if (failed === "school") {
    return (
      <PublicLayout>
        <Container className="max-w-xl py-28"><LoadFailed onRetry={() => setAttempt((n) => n + 1)} /></Container>
      </PublicLayout>
    );
  }

  if (!school) {
    return (
      <PublicLayout>
        <PaperBackdrop>
          <Container className="flex max-w-xl flex-col items-center py-28 text-center">
            <Eyebrow className="justify-center">{t("schoolSite.notFound.eyebrow")}</Eyebrow>
            <h1 className="sq-h2 mt-5 text-ink">{t("schoolSite.notFound.title")}</h1>
            <p className="sq-lead mt-4 text-ink-soft">
              {t("schoolSite.notFound.body")}
            </p>
            <div className="mt-10 flex flex-col gap-3 sm:flex-row">
              <Link href="/onboarding/join" className={goldCta}>
                {t("auth.join.title")}
              </Link>
              <Link href="/" className={quietCta}>
                {t("public.cta.backToHome")}
              </Link>
            </div>
          </Container>
        </PaperBackdrop>
      </PublicLayout>
    );
  }

  const socialIconMap: Record<string, React.ComponentType<{ size?: number }>> = {
    facebook: Facebook,
    instagram: Instagram,
    linkedin: Linkedin,
    youtube: Youtube,
    twitter: Twitter,
    website: Globe,
  };
  const socialName: Record<string, string> = {
    facebook: "Facebook",
    instagram: "Instagram",
    linkedin: "LinkedIn",
    youtube: "YouTube",
    twitter: "X (Twitter)",
    website: t("schoolSite.page.website"),
  };
  const headingStack = fontStack(headingFont);
  const onPrimary = textOn(primaryColor);
  const onAccent = textOn(accentColor);
  const description = typeof school.description === "string" ? school.description : undefined;
  const navLinks = [
    { href: "#programs", label: t("schoolSite.page.nav.programs") },
    { href: hasStandalone && programCourses.length === 0 ? "#standalone" : "#courses", label: t("schoolSite.page.nav.courses") },
    { href: "#apply", label: t("schoolSite.page.nav.apply") },
    ...(giving?.sponsorship || giving?.donations ? [{ href: "#give", label: t("giving.public.nav") }] : []),
  ];

  return (
    <SchoolThemeScope
      school={school as unknown as Record<string, unknown>}
      headingColor={headingColor ? String(headingColor) : null}
      className="min-h-screen bg-paper text-ink"
    >
      <div
        style={
          {
            "--school-primary": primaryColor,
            "--school-secondary": secondaryColor,
            "--school-accent": accentColor,
            fontFamily: fontStack(bodyFont),
          } as React.CSSProperties
        }
      >
        <style>{`@keyframes sqKenBurns { from { transform: scale(1.06); } to { transform: scale(1); } }`}</style>

        {/* Custom school CSS */}
        {customCss && <style>{customCss}</style>}

        {/* Platform staff previewing a suspended school (nobody else gets the page). */}
        {(school as { isActive?: boolean }).isActive === false && <SuspendedPreviewBanner />}

        {/* 1. Announcement Bar */}
        {showAnnouncement && announcementText && (
          <div
            className="text-center px-4 py-2.5 text-sm font-medium"
            style={{ background: announcementBgColor, color: textOn(announcementBgColor) }}
          >
            {announcementText}
          </div>
        )}

        {/* 2. Navbar */}
        <nav
          aria-label={t("schoolSite.page.navigation", { school: school.name })}
          className="sticky top-0 z-50 border-b border-hairline bg-paper/85 pt-[env(safe-area-inset-top,0px)] backdrop-blur-md supports-[backdrop-filter]:bg-paper/75"
        >
          <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8 md:h-[72px]">
            <a href="#top" className="flex min-w-0 items-center gap-3 rounded-md">
              <SafeImage
                src={logoUrl || undefined}
                alt={school.name}
                decoding="async"
                className="h-10 w-auto max-w-[55vw] object-contain"
                fallback={
                  <span
                    className="block max-w-[60vw] truncate text-xl font-semibold tracking-tight text-[color:var(--school-heading)]"
                    style={{ fontFamily: headingStack ?? "var(--app-font-serif)" }}
                  >
                    {school.name}
                  </span>
                }
              />
            </a>

            {/* Desktop nav links */}
            <div className="hidden items-center gap-1 md:flex">
              {navLinks.map((l) => (
                <a
                  key={l.href}
                  href={l.href}
                  className="rounded-full px-3.5 py-2 text-sm text-ink-soft transition-colors hover:text-ink"
                >
                  {l.label}
                </a>
              ))}
              <Link
                href={user ? dashboardPathFor((user as any)?.role) : "/auth/login"}
                className="rounded-full px-3.5 py-2 text-sm text-ink-soft transition-colors hover:text-ink"
              >
                {user ? t("schoolSite.page.dashboard") : t("public.cta.signIn")}
              </Link>
              <button
                type="button"
                onClick={handleApply}
                className="ml-2 inline-flex min-h-11 py-2 text-center items-center rounded-full px-5 text-sm font-semibold shadow-sm transition-[transform,opacity] duration-200 hover:-translate-y-px hover:opacity-95 dark:ring-1 dark:ring-white/15"
                style={{ background: primaryColor, color: onPrimary }}
              >
                {applyLabel}
              </button>
            </div>

            {/* Mobile menu button */}
            <button
              type="button"
              className="flex h-11 w-11 items-center justify-center rounded-full text-ink transition-colors hover:bg-ink/5 md:hidden"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label={mobileMenuOpen ? t("public.nav.closeMenu") : t("public.nav.openMenu")}
              aria-expanded={mobileMenuOpen}
              aria-controls="school-mobile-menu"
            >
              {mobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>

          {/* Mobile menu */}
          {mobileMenuOpen && (
            <div id="school-mobile-menu" className="border-t border-hairline bg-paper px-4 pb-5 pt-2 md:hidden">
              <ul className="divide-y divide-hairline">
                {navLinks.map((l) => (
                  <li key={l.href}>
                    <a
                      href={l.href}
                      className="flex min-h-12 items-center text-lg text-ink"
                      onClick={() => setMobileMenuOpen(false)}
                    >
                      {l.label}
                    </a>
                  </li>
                ))}
                <li>
                  <Link
                    href={user ? dashboardPathFor((user as any)?.role) : "/auth/login"}
                    className="flex min-h-12 items-center text-lg text-ink"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    {user ? t("schoolSite.page.dashboard") : t("public.cta.signIn")}
                  </Link>
                </li>
              </ul>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  handleApply();
                }}
                className="mt-4 inline-flex min-h-12 py-2 text-center w-full items-center justify-center rounded-full text-base font-semibold"
                style={{ background: primaryColor, color: onPrimary }}
              >
                {applyLabel}
              </button>
            </div>
          )}
        </nav>

        <main id="top">
          {/* 3. Hero */}
          {bannerSlides.length > 0 ? (
            <HeroCarousel
              slides={bannerSlides}
              animation={heroAnimation}
              intervalSeconds={heroIntervalSeconds}
              autoAdvance={heroAutoAdvance}
              headingFont={headingStack}
              primaryColor={primaryColor}
              schoolName={school.name}
              onApply={handleApply}
            />
          ) : (
            <section
              className="relative isolate overflow-hidden"
              style={{ background: primaryColor, color: onPrimary }}
            >
              <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
                <div
                  className="absolute -right-40 -top-40 h-[34rem] w-[34rem] rounded-full opacity-30"
                  style={{ background: `radial-gradient(closest-side, ${secondaryColor}, transparent)` }}
                />
                <div className="absolute inset-0 bg-gradient-to-b from-transparent to-black/15" />
                <div className="sq-grain absolute inset-0 opacity-[0.06] mix-blend-overlay" />
              </div>
              <div className="mx-auto flex max-w-4xl flex-col items-center px-6 py-24 text-center sm:py-32">
                <SafeImage
                  src={logoUrl || undefined}
                  alt=""
                  decoding="async"
                  className="mb-8 h-20 w-auto max-w-full rounded-2xl bg-white/95 object-contain p-2 shadow-xl"
                />
                <p className="sq-eyebrow opacity-80">{t("schoolSite.page.welcomeTo")}</p>
                <h1
                  className="mt-4 text-balance break-words text-[clamp(2.6rem,1.6rem+4.5vw,5.25rem)] font-semibold leading-[1.02] tracking-tight"
                  style={{ fontFamily: headingStack ?? "var(--app-font-serif)" }}
                >
                  {school.name}
                </h1>
                {tagline && <p className="mt-5 max-w-2xl text-lg opacity-85 sm:text-xl">{tagline}</p>}
                <div className="mt-10 flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
                  <button
                    type="button"
                    onClick={handleApply}
                    className="inline-flex min-h-12 py-2 text-center items-center justify-center rounded-full px-8 text-base font-semibold shadow-lg transition-transform duration-200 hover:-translate-y-px"
                    style={{ background: accentColor, color: onAccent }}
                  >
                    {applyLabel}
                  </button>
                  <a
                    href={hasStandalone && programCourses.length === 0 ? "#standalone" : "#courses"}
                    className="inline-flex min-h-12 py-2 text-center items-center justify-center rounded-full border px-8 text-base font-medium transition-colors"
                    style={{ borderColor: "currentColor" }}
                  >
                    {t("schoolSite.page.exploreCourses")}
                  </a>
                </div>
              </div>
            </section>
          )}

          {/* About line */}
          {description && (
            <section className="border-b border-hairline bg-paper">
              <div className="mx-auto max-w-3xl px-6 py-16 text-center sm:py-20">
                <p
                  className="text-balance text-[clamp(1.35rem,1.1rem+1vw,1.9rem)] leading-snug text-ink"
                  style={{ fontFamily: headingStack ?? "var(--app-font-serif)" }}
                >
                  {description}
                </p>
              </div>
            </section>
          )}

          {/* 4. Stats Row */}
          {statsVisible && stats.length > 0 && (
            <section aria-label={t("public.home.glance.label")} className="border-b border-hairline bg-paper-2">
              <ul className="mx-auto grid max-w-6xl grid-cols-2 gap-px bg-hairline md:grid-cols-4">
                {stats.map((stat, i) => {
                  const IconComp = stat.icon ? (ICONS[stat.icon.toLowerCase()] ?? BookOpen) : BookOpen;
                  return (
                    <li key={i} className="flex flex-col items-center gap-2 bg-paper-2 px-3 py-10 text-center">
                      <span className="text-primary" aria-hidden="true">
                        <IconComp size={22} />
                      </span>
                      <span
                        className="text-4xl font-semibold sq-num text-[color:var(--school-heading)] sm:text-5xl"
                        style={{ fontFamily: headingStack ?? "var(--app-font-serif)" }}
                      >
                        {stat.value}
                      </span>
                      <span className="text-sm text-ink-soft">{stat.label}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* Programs & tuition (prices, application fee) */}
          {school?.id && (
            <ProgramPricingSection
              schoolId={String(school.id)}
              primaryColor={primaryColor}
              headingFontFamily={headingStack}
              radiusClass={borderRadiusClass}
              buttonTextColor={onPrimary}
              closed={closed}
              onApply={(programId) => {
                window.location.href = `/${slug}/apply?program=${encodeURIComponent(programId)}`;
              }}
            />
          )}

          {/* Stand-alone courses: price and Enroll */}
          <StandaloneCoursesSection
            data={standalone}
            primaryColor={primaryColor}
            headingFontFamily={headingStack}
            radiusClass={borderRadiusClass}
            buttonTextColor={onPrimary}
            onEnroll={handleEnroll}
          />

          {/* 5. Courses Section (courses of programs: applied to) */}
          {(failed === "courses" || !(hasStandalone && programCourses.length === 0)) && (
          <section id="courses" className="scroll-mt-20 bg-paper py-20 sm:py-24" aria-labelledby="courses-heading">
            <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
              <SchoolSectionHeading
                id="courses-heading"
                eyebrow={t("schoolSite.page.coursesEyebrow")}
                title={t("schoolSite.page.coursesTitle")}
                headingFont={headingStack}
              />

              {failed === "courses" ? (
                <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />
              ) : programCourses.length > 0 ? (
                <ul className="flex flex-wrap justify-center gap-5 [&>li]:w-full md:[&>li]:w-[calc(50%-0.625rem)] lg:[&>li]:w-[calc(33.333%-0.834rem)]">
                  {programCourses.map((course) => (
                    <li
                      key={course.id}
                      className={`flex flex-col border border-hairline bg-paper-card ${borderRadiusClass} transition-[box-shadow,transform] duration-300 hover:-translate-y-0.5 hover:shadow-[0_24px_50px_-30px_rgba(20,29,51,0.45)]`}
                    >
                      <div className="flex flex-1 flex-col gap-2 p-6">
                        <div className="mb-1 flex min-h-6 items-center justify-between gap-2">
                          {course.code && (
                            <span className="rounded-full border border-hairline px-2.5 py-0.5 text-xs font-medium tracking-wide text-ink-soft">
                              {course.code}
                            </span>
                          )}
                          <div className="ml-auto flex gap-1.5">
                            {course.isLive && (
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-verdant/10 px-2.5 py-0.5 text-xs font-semibold text-verdant">
                                <span className="h-1.5 w-1.5 rounded-full bg-verdant" aria-hidden="true" />
                                {t("schoolSite.page.live")}
                              </span>
                            )}
                            {course.term && (
                              <span className="rounded-full bg-ink/[0.05] px-2.5 py-0.5 text-xs text-ink-soft">
                                {course.term}
                              </span>
                            )}
                          </div>
                        </div>
                        <h3
                          className="text-xl font-semibold leading-snug text-[color:var(--school-heading)]"
                          style={{ fontFamily: headingStack ?? "var(--app-font-serif)" }}
                        >
                          {course.title}
                        </h3>
                        {course.teacherName && (
                          <p className="text-sm text-ink-soft">
                            {t("schoolSite.page.taughtBy", { name: course.teacherName })}
                          </p>
                        )}
                        {course.description && (
                          <p className="mt-1 line-clamp-3 flex-1 text-sm leading-relaxed text-ink-soft">
                            {course.description}
                          </p>
                        )}
                        {course.isLive && course.classDate && (
                          <p className="mt-2 text-sm font-medium text-primary">
                            {/* A class saved as a day only has no time to show (midnight UTC read as "5:00 PM"). */}
                            {course.classStartTime || String(course.classDate).includes("T")
                              ? t("schoolSite.page.nextClass", { date: formatDayShort(course.classDate), time: formatClock(course.classStartTime) || formatTime(course.classDate) })
                              : t("schoolSite.page.nextClassDay", { date: formatDayShort(course.classDate) })}
                          </p>
                        )}
                      </div>
                      <div className="px-6 pb-6">
                        <button
                          type="button"
                          onClick={() => handleApply(course.programId)}
                          className={`min-h-11 px-3 py-2 w-full text-sm font-semibold ${borderRadiusClass} transition-opacity hover:opacity-90 dark:ring-1 dark:ring-white/15`}
                          style={{ background: primaryColor, color: onPrimary }}
                        >
                          {closed ? applyLabel : standaloneIds ? t("schoolSite.pricing.apply") : t("schoolSite.page.enroll")}
                          <span className="sr-only"> {t("schoolSite.page.enrollIn", { course: course.title })}</span>
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className={`border border-dashed border-hairline px-6 py-16 text-center ${borderRadiusClass}`}>
                  <BookOpen size={32} className="mx-auto mb-3 text-ink-soft" aria-hidden="true" />
                  <p className="text-lg text-ink">{t("schoolSite.page.noCourses")}</p>
                  <p className="mt-1 text-sm text-ink-soft">
                    {t("schoolSite.page.noCoursesBody")}
                  </p>
                </div>
              )}
            </div>
          </section>
          )}

          {/* 6. Features Section */}
          {features.length > 0 && (
            <section className="border-t border-hairline bg-paper-2 py-20 sm:py-24" aria-labelledby="features-heading">
              <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
                <SchoolSectionHeading
                  id="features-heading"
                  eyebrow={t("schoolSite.page.aboutEyebrow", { school: school.name })}
                  title={t("schoolSite.page.whyTitle")}
                  headingFont={headingStack}
                />
                <ul className="flex flex-wrap justify-center gap-5 [&>li]:w-full md:[&>li]:w-[calc(33.333%-0.834rem)]">
                  {features.map((feature, i) => {
                    const IconComp = feature.icon ? (ICONS[feature.icon.toLowerCase()] ?? Star) : Star;
                    return (
                      <li key={i} className={`border border-hairline bg-paper-card p-7 ${borderRadiusClass}`}>
                        <span
                          className="flex h-11 w-11 items-center justify-center rounded-full bg-primary/10 text-primary"
                          aria-hidden="true"
                        >
                          <IconComp size={20} />
                        </span>
                        <h3
                          className="mt-5 text-xl font-semibold text-[color:var(--school-heading)]"
                          style={{ fontFamily: headingStack ?? "var(--app-font-serif)" }}
                        >
                          {feature.title}
                        </h3>
                        <p className="mt-2 text-sm leading-relaxed text-ink-soft">{feature.description}</p>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>
          )}

          {/* 7. Testimonials (written by the school) */}
          {testimonials.length > 0 && (
            <section className="border-t border-hairline bg-paper py-20 sm:py-24" aria-labelledby="voices-heading">
              <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
                <SchoolSectionHeading
                  id="voices-heading"
                  eyebrow={t("schoolSite.page.communityEyebrow")}
                  title={t("schoolSite.page.communityTitle")}
                  headingFont={headingStack}
                />
                <ul className="flex flex-wrap justify-center gap-5 [&>li]:w-full md:[&>li]:w-[calc(33.333%-0.834rem)]">
                  {testimonials.map((tm, i) => {
                    const initials = tm.name
                      .split(" ")
                      .map((w) => w[0])
                      .join("")
                      .slice(0, 2)
                      .toUpperCase();
                    const initialsTile = (
                      <div
                        className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full text-sm font-bold"
                        style={{ background: primaryColor, color: onPrimary }}
                        aria-hidden="true"
                      >
                        {initials}
                      </div>
                    );
                    return (
                      <li key={i}>
                        <figure
                          className={`flex h-full flex-col border border-hairline bg-paper-card p-7 ${borderRadiusClass}`}
                        >
                          <span aria-hidden="true" className="font-serif text-5xl leading-none text-primary/50">
                            &ldquo;
                          </span>
                          <blockquote className="mt-2 flex-1 leading-relaxed text-ink">{tm.quote}</blockquote>
                          <figcaption className="mt-6 flex items-center gap-3 border-t border-hairline pt-5">
                            {webUrl(tm.avatar_url) ? (
                              <SafeImage
                                src={webUrl(tm.avatar_url)}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                width={40}
                                height={40}
                                className="h-10 w-10 flex-shrink-0 rounded-full object-cover"
                                fallback={initialsTile}
                              />
                            ) : (
                              initialsTile
                            )}
                            <span>
                              <span className="block text-sm font-semibold text-ink">{tm.name}</span>
                              {tm.role && <span className="block text-xs text-ink-soft">{tm.role}</span>}
                            </span>
                          </figcaption>
                        </figure>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>
          )}

          <GivingSection giving={giving} schoolName={school.name} slug={slug} primaryColor={primaryColor} onPrimary={onPrimary} headingFontFamily={headingStack} />

          {/* 8. Apply CTA Section */}
          <section
            id="apply"
            className={`scroll-mt-20 bg-paper px-4 pb-20 sm:px-6 sm:pb-24 ${giving?.sponsorship || giving?.donations ? "pt-20 sm:pt-24" : "pt-4"}`}
            aria-labelledby="apply-heading"
          >
            <div
              className="relative isolate mx-auto max-w-5xl overflow-hidden rounded-[28px] px-6 py-16 text-center sm:px-12 sm:py-20"
              style={{ background: primaryColor, color: onPrimary }}
            >
              <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
                <div
                  className="absolute -bottom-40 -left-32 h-[28rem] w-[28rem] rounded-full opacity-25"
                  style={{ background: `radial-gradient(closest-side, ${secondaryColor}, transparent)` }}
                />
                <div className="sq-grain absolute inset-0 opacity-[0.06] mix-blend-overlay" />
              </div>
              <p className="sq-eyebrow opacity-80">{t("schoolSite.pricing.eyebrow")}</p>
              <h2
                id="apply-heading"
                className="mx-auto mt-4 max-w-2xl text-balance text-[clamp(2rem,1.5rem+2vw,3.25rem)] font-semibold leading-[1.08] tracking-tight"
                style={{ fontFamily: headingStack ?? "var(--app-font-serif)" }}
              >
                {t(closed ? "waitlist.site.soonTitle" : "schoolSite.page.readyTitle", { school: school.name })}
              </h2>
              <p className="mx-auto mt-4 max-w-xl text-lg opacity-85">
                {t(closed ? "waitlist.site.soonBody" : "schoolSite.page.readyBody")}
              </p>
              <button
                type="button"
                onClick={handleApply}
                className="mt-9 inline-flex min-h-12 py-2 text-center max-w-full items-center rounded-full px-6 text-base sm:px-9 font-semibold shadow-xl transition-transform duration-200 hover:-translate-y-px"
                style={{ background: accentColor, color: onAccent }}
              >
                {applyLabel}
              </button>
            </div>
          </section>
        </main>

        {/* 9. Footer */}
        <footer className="bg-night py-14 text-[#b8bdc8]">
          <div className="mx-auto flex max-w-6xl flex-col items-center gap-6 px-4 text-center">
            <SafeImage
              src={logoUrl || undefined}
              alt={school.name}
              loading="lazy"
              decoding="async"
              className="h-10 w-auto max-w-[70vw] object-contain opacity-90 brightness-0 invert"
              fallback={
                <span
                  className="text-2xl font-semibold text-[#f4efe3]"
                  style={{ fontFamily: headingStack ?? "var(--app-font-serif)" }}
                >
                  {school.name}
                </span>
              }
            />
            {tagline && <p className="max-w-sm text-sm">{tagline}</p>}

            {hasSocial && (
              <ul className="flex flex-wrap justify-center gap-1">
                {(Object.entries(socialLinks) as [string, string][]).map(([platform, url]) => {
                  if (!url) return null;
                  const IconComp = socialIconMap[platform];
                  if (!IconComp) return null;
                  return (
                    <li key={platform}>
                      <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex h-11 w-11 items-center justify-center rounded-full border border-white/10 transition-colors hover:border-white/30 hover:text-[#f4efe3]"
                        aria-label={t("schoolSite.page.opensNewTab", { name: socialName[platform] ?? platform })}
                      >
                        <IconComp size={18} />
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="sq-rule w-40" />
            <p className="text-xs text-[#9aa1b0]">
              &copy; {new Date().getFullYear()} {school.name} ·{" "}
              {rich(t("schoolSite.poweredBy"), {
                link: (s) => (
                  <a
                    href="/"
                    translate="no"
                    className="text-[#b8bdc8] underline decoration-white/25 underline-offset-4 transition-colors hover:text-[#f4efe3]"
                  >
                    {s}
                  </a>
                ),
              })}
            </p>
            <LanguageSwitcher className="text-xs text-[#b8bdc8] [&_option]:bg-white [&_option]:text-[#141d33] [&_select:hover]:text-[#f4efe3]" />
          </div>
        </footer>

      </div>
    </SchoolThemeScope>
  );
}
