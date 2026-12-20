import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "wouter";
import {
  ArrowUpRight,
  BookOpen,
  CalendarCheck,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Copy,
  GraduationCap,
  Inbox,
  Receipt,
  Video,
} from "lucide-react";
import { BrandTile } from "@/components/brand/BrandMark";
import { SafeImage, sizedImageUrl } from "@/components/common/SafeImage";
import { HeroIllustration } from "@/components/public/HeroIllustration";
import { t } from "@/i18n";

/**
 * The home hero's slideshow: the admin dashboard picture, HSMM (the school
 * behind SolomonQuest), a teacher's roll call and a student's phone.
 * Auto-advances, pauses on hover / focus / touch, swipeable, keyboard
 * friendly, and never auto-advances for people who prefer reduced motion.
 * All slides share one grid cell so the hero never jumps in height.
 */

export interface HsmmSchool {
  name: string;
  slug: string;
  logoUrl?: string | null;
}

/** A school on the platform, promoted with its own slide. */
export interface SpotlightSchool {
  id: string;
  name: string;
  slug: string;
  logoUrl?: string | null;
  tagline?: string | null;
  primaryColor?: string | null;
  bannerUrl?: string | null;
  createdAt?: string | null;
}

/** At most this many school slides; the rest are summed up on one slide. */
const MAX_SCHOOL_SLIDES = 6;
const NEW_FOR_DAYS = 60;
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

const INTERVAL_MS = 5000; // owner asked for a slightly faster slideshow (was 7 s)
/** Proper name: never translated. */
const HSMM_NAME = "Harvest School of Missions and Ministries";

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** Shared window frame so the custom slides match the dashboard picture. */
function Frame({ children, url = "solomonquest.com/your-school" }: { children: ReactNode; url?: string }) {
  return (
    <div className="overflow-hidden rounded-[22px] border border-hairline bg-paper-card shadow-[0_2px_4px_rgba(20,29,51,0.04),0_40px_80px_-40px_rgba(20,29,51,0.45)] dark:shadow-[0_40px_90px_-40px_rgba(0,0,0,0.9)]">
      <div className="flex items-center gap-1.5 border-b border-hairline px-4 py-3">
        <span className="h-2.5 w-2.5 rounded-full bg-ink/12" />
        <span className="h-2.5 w-2.5 rounded-full bg-ink/12" />
        <span className="h-2.5 w-2.5 rounded-full bg-ink/12" />
        <span className="ml-3 h-5 flex-1 truncate rounded-full bg-ink/[0.05] px-3 text-[10px] leading-5 text-ink-soft">{url}</span>
      </div>
      {children}
    </div>
  );
}

function HsmmSlide({ hsmm }: { hsmm?: HsmmSchool | null }) {
  const pillars = [
    { icon: Inbox, label: t("public.slides.hsmm.admissions") },
    { icon: BookOpen, label: t("public.slides.hsmm.courses") },
    { icon: GraduationCap, label: t("public.slides.hsmm.transcripts") },
    { icon: Receipt, label: t("public.slides.hsmm.tuition") },
  ];
  return (
    <figure className="relative mx-auto w-full max-w-[560px]" aria-label={t("public.slides.hsmm.label")}>
      <Frame url={hsmm ? `solomonquest.com/${hsmm.slug}` : "solomonquest.com"}>
        <div className="space-y-5 p-5 sm:p-7">
          <div className="flex items-center gap-4">
            {hsmm?.logoUrl ? (
              <SafeImage
                src={sizedImageUrl(hsmm.logoUrl, 128)}
                alt=""
                className="h-14 w-14 shrink-0 rounded-2xl border border-hairline bg-white object-contain p-1.5"
              />
            ) : (
              <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#141d33] font-serif text-sm font-semibold tracking-wider text-[#e3c98f]">
                HSMM
              </span>
            )}
            <div className="min-w-0">
              <p className="text-[9px] font-semibold uppercase tracking-[0.2em] text-gold-ink">{t("public.slides.hsmm.eyebrow")}</p>
              <p className="font-serif text-lg font-semibold leading-tight text-ink sm:text-xl">
                {HSMM_NAME}
              </p>
            </div>
          </div>
          <p className="text-sm leading-relaxed text-ink-soft">{t("public.slides.hsmm.body")}</p>
          <ul className="grid grid-cols-2 gap-2.5">
            {pillars.map(({ icon: Icon, label }) => (
              <li key={label} className="flex items-center gap-2 rounded-xl border border-hairline bg-paper/60 px-3 py-2.5 text-xs font-medium text-ink">
                <Icon className="h-4 w-4 shrink-0 text-gold-ink" aria-hidden="true" />
                {label}
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between gap-3 border-t border-hairline pt-4">
            <span className="flex items-center gap-2 text-[11px] text-ink-soft">
              <BrandTile className="h-6 w-6" rounded="rounded-md" />
              {t("public.slides.hsmm.byline")}
            </span>
            {hsmm && (
              <Link
                href={`/${hsmm.slug}`}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-hairline px-3 py-1.5 text-xs font-medium text-ink hover:bg-ink/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t("public.slides.hsmm.visit")} <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            )}
          </div>
        </div>
      </Frame>
    </figure>
  );
}

function AttendanceSlide() {
  const rows = [
    { w: "w-[52%]", status: "present", hint: t("public.slides.attendance.joined", { time: "9:03" }) },
    { w: "w-[44%]", status: "late", hint: t("public.slides.attendance.joined", { time: "9:14" }) },
    { w: "w-[60%]", status: "present", hint: t("public.slides.attendance.checkedIn", { time: "8:58" }) },
    { w: "w-[38%]", status: "absent", hint: t("public.slides.attendance.notMarked") },
  ] as const;
  const chip = {
    present: "bg-verdant/12 text-verdant border-verdant/30",
    late: "bg-gold-fill/15 text-gold-ink border-gold-fill/40",
    absent: "bg-destructive/10 text-destructive border-destructive/30",
  } as const;
  return (
    <figure className="relative mx-auto w-full max-w-[560px]" aria-label={t("public.slides.attendance.label")}>
      <Frame>
        <div className="space-y-4 p-4 sm:p-5">
          <div className="flex items-end justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[9px] font-semibold uppercase tracking-[0.2em] text-gold-ink">{t("public.slides.attendance.eyebrow")}</p>
              <p className="truncate font-serif text-lg font-semibold leading-tight text-ink sm:text-xl">{t("public.slides.attendance.title")}</p>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-hairline px-2.5 py-1 text-[10px] text-ink-soft">
              <Video className="h-3 w-3" aria-hidden="true" /> {t("public.slides.attendance.live")}
            </span>
          </div>
          <div className="space-y-2.5">
            {rows.map((r, i) => (
              <div key={i} className="flex items-center gap-3 rounded-xl border border-hairline bg-paper/60 px-3 py-2.5">
                <span className="h-7 w-7 shrink-0 rounded-full bg-ink/[0.07]" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <span className={`block h-2 rounded-full bg-ink/15 ${r.w}`} />
                  <span className="block truncate text-[9px] text-ink-soft">{r.hint}</span>
                </div>
                <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${chip[r.status]}`}>
                  {t(`public.slides.attendance.${r.status}`)}
                </span>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-gold-fill/40 bg-gold-fill/10 px-3 py-2.5 text-[11px] text-ink">
            <CalendarCheck className="h-4 w-4 shrink-0 text-gold-ink" aria-hidden="true" />
            {t("public.slides.attendance.atRisk")}
          </div>
        </div>
      </Frame>
    </figure>
  );
}

function PhoneSlide() {
  const items = [
    { title: "w-[70%]", due: t("public.slides.phone.dueTomorrow") },
    { title: "w-[55%]", due: t("public.slides.phone.dueFriday") },
  ];
  return (
    <figure className="relative mx-auto flex w-full max-w-[560px] justify-center" aria-label={t("public.slides.phone.label")}>
      <div className="w-[min(78%,290px)] rounded-[38px] border border-hairline bg-[#141d33] p-2.5 shadow-[0_40px_80px_-40px_rgba(20,29,51,0.55)]">
        <div className="overflow-hidden rounded-[30px] bg-paper-card">
          <div className="flex justify-center pt-2">
            <span className="h-1.5 w-16 rounded-full bg-ink/15" />
          </div>
          <div className="space-y-3.5 px-4 pb-5 pt-3">
            <div>
              <p className="text-[9px] font-semibold uppercase tracking-[0.2em] text-gold-ink">{t("public.slides.phone.eyebrow")}</p>
              <p className="font-serif text-base font-semibold leading-tight text-ink">{t("public.slides.phone.upNext")}</p>
            </div>
            {items.map((it, i) => (
              <div key={i} className="rounded-2xl border border-hairline bg-paper/60 p-3">
                <span className={`block h-2 rounded-full bg-ink/15 ${it.title}`} />
                <span className="mt-2 flex items-center gap-1 text-[10px] text-ink-soft">
                  <Clock3 className="h-3 w-3" aria-hidden="true" /> {it.due}
                </span>
                <span className="mt-2.5 block rounded-xl bg-[#141d33] py-2 text-center text-[11px] font-medium text-white dark:bg-[#d6b673] dark:text-[#141d33]">
                  {t("public.slides.phone.handIn")}
                </span>
              </div>
            ))}
            <div className="rounded-2xl border border-hairline p-3">
              <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-soft">{t("public.slides.phone.payZelle")}</p>
              <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-ink/[0.05] px-2.5 py-2">
                <span className="font-mono text-[11px] text-ink">$225.00</span>
                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-ink">
                  <Copy className="h-3 w-3" aria-hidden="true" /> {t("public.slides.phone.copy")}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </figure>
  );
}

function SchoolSpotlightSlide({ school }: { school: SpotlightSchool }) {
  const color = school.primaryColor && HEX.test(school.primaryColor) ? school.primaryColor : "#141d33";
  const isNew = !!school.createdAt && Date.now() - Date.parse(school.createdAt) < NEW_FOR_DAYS * 86_400_000;
  const initials = school.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
  return (
    <figure className="relative mx-auto w-full max-w-[560px]" aria-label={t("public.slides.school.label", { name: school.name })}>
      <Frame url={`solomonquest.com/${school.slug}`}>
        <div className="relative h-28 overflow-hidden sm:h-32" style={{ background: `linear-gradient(135deg, ${color}, ${color}cc)` }}>
          {school.bannerUrl && (
            <SafeImage src={sizedImageUrl(school.bannerUrl, 720)} alt="" className="h-full w-full object-cover opacity-80" />
          )}
          {isNew && (
            <span className="absolute right-3 top-3 rounded-full bg-white/90 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#141d33]">
              {t("public.slides.school.new")}
            </span>
          )}
        </div>
        <div className="space-y-4 p-5 sm:p-6">
          <div className="flex items-start gap-4">
            {school.logoUrl ? (
              <SafeImage
                src={sizedImageUrl(school.logoUrl, 128)}
                alt=""
                className="-mt-12 h-16 w-16 shrink-0 rounded-2xl border-4 border-paper-card bg-white object-contain p-1"
              />
            ) : (
              <span
                className="-mt-12 flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl border-4 border-paper-card font-serif text-base font-semibold text-white"
                style={{ background: color }}
              >
                {initials}
              </span>
            )}
            <div className="min-w-0 pt-0.5">
              <p className="text-[9px] font-semibold uppercase tracking-[0.2em] text-gold-ink">{t("public.slides.school.eyebrow")}</p>
              <p className="font-serif text-lg font-semibold leading-tight text-ink sm:text-xl break-words">{school.name}</p>
            </div>
          </div>
          <p className="line-clamp-3 text-sm leading-relaxed text-ink-soft">
            {school.tagline?.trim() || t("public.slides.school.fallback")}
          </p>
          <div className="flex items-center justify-between gap-3 border-t border-hairline pt-4">
            <span className="text-[11px] text-ink-soft">{t("public.slides.school.applyOnline")}</span>
            <Link
              href={`/${school.slug}`}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-hairline px-3 py-1.5 text-xs font-medium text-ink hover:bg-ink/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t("public.slides.school.visit")} <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </Frame>
    </figure>
  );
}

function MoreSchoolsSlide({ schools, more }: { schools: SpotlightSchool[]; more: number }) {
  return (
    <figure className="relative mx-auto w-full max-w-[560px]" aria-label={t("public.slides.moreSchools.label")}>
      <Frame url="solomonquest.com">
        <div className="space-y-4 p-5 sm:p-6">
          <div>
            <p className="text-[9px] font-semibold uppercase tracking-[0.2em] text-gold-ink">{t("public.slides.moreSchools.eyebrow")}</p>
            <p className="font-serif text-lg font-semibold leading-tight text-ink sm:text-xl">{t("public.slides.moreSchools.title", { count: more })}</p>
          </div>
          <ul className="grid grid-cols-2 gap-2.5">
            {schools.slice(0, 6).map((s) => (
              <li key={s.id}>
                <Link href={`/${s.slug}`} className="flex items-center gap-2 rounded-xl border border-hairline bg-paper/60 px-3 py-2.5 text-xs font-medium text-ink hover:bg-ink/[0.03]">
                  <span className="h-5 w-5 shrink-0 rounded-md" style={{ background: s.primaryColor && HEX.test(s.primaryColor) ? s.primaryColor : "#141d33" }} />
                  <span className="truncate">{s.name}</span>
                </Link>
              </li>
            ))}
          </ul>
          <a href="#explore" className="inline-flex items-center gap-1 text-xs font-medium text-ink underline-offset-4 hover:underline">
            {t("public.slides.moreSchools.seeAll")} <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </Frame>
    </figure>
  );
}

export function HeroSlideshow({ hsmm, schools = [] }: { hsmm?: HsmmSchool | null; schools?: SpotlightSchool[] }) {
  const slides: { key: string; label: string; node: ReactNode }[] = [
    { key: "dashboard", label: t("public.slides.names.dashboard"), node: <HeroIllustration /> },
    { key: "hsmm", label: HSMM_NAME, node: <HsmmSlide hsmm={hsmm} /> },
    { key: "attendance", label: t("public.slides.names.attendance"), node: <AttendanceSlide /> },
    { key: "phone", label: t("public.slides.names.phone"), node: <PhoneSlide /> },
  ];
  // Every school on the platform gets promoted: newest first (the list
  // arrives newest first), each with its own slide up to a cap; the rest are
  // summed up on one slide linking to the full list below.
  const featured = schools.slice(0, MAX_SCHOOL_SLIDES);
  const rest = schools.slice(MAX_SCHOOL_SLIDES);
  featured.forEach((school, i) => {
    // Interleave schools with the product slides so neither feels repetitive.
    slides.splice(Math.min(2 + i * 2, slides.length), 0, {
      key: `school-${school.id}`,
      label: school.name,
      node: <SchoolSpotlightSlide school={school} />,
    });
  });
  if (rest.length) {
    slides.push({ key: "more-schools", label: t("public.slides.moreSchools.label"), node: <MoreSchoolsSlide schools={rest} more={rest.length} /> });
  }
  const count = slides.length;
  const [index, setIndex] = useState(0);
  // Why autoplay is paused right now. Kept separate so one can't undo another:
  // a real mouse hovering, a finger on the slides, or keyboard focus inside.
  // (Phones report a tap as "mouse enter" with no "mouse leave", and the old
  // touch handler paused for good, so autoplay never ran again on mobile.)
  const [hovering, setHovering] = useState(false);
  const [touching, setTouching] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const paused = hovering || touching || keyboardFocus;
  const [reduced] = useState(prefersReducedMotion);
  const touchX = useRef<number | null>(null);
  const lastTouchX = useRef<number | null>(null);
  const touchY = useRef<number | null>(null);
  const lastTouchY = useRef<number | null>(null);

  const go = useCallback((i: number) => setIndex(((i % count) + count) % count), [count]);
  // A swipe changes slide only when it is clearly sideways: far enough, and
  // mostly horizontal. A fast scroll flick curves sideways too; counting the
  // sideways part alone flipped the slides left/right while the page scrolled.
  const finishSwipe = (endX: number | null | undefined, endY: number | null | undefined) => {
    setTouching(false);
    const sx = touchX.current;
    const sy = touchY.current;
    touchX.current = lastTouchX.current = touchY.current = lastTouchY.current = null;
    if (sx == null || endX == null) return;
    const dx = endX - sx;
    const dy = sy != null && endY != null ? endY - sy : 0;
    if (Math.abs(dx) > 50 && Math.abs(dx) > 2 * Math.abs(dy)) go(index + (dx < 0 ? 1 : -1));
  };
  useEffect(() => {
    if (index >= count) setIndex(0);
  }, [index, count]);

  useEffect(() => {
    if (paused || reduced) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") setIndex((i) => (i + 1) % count);
    }, INTERVAL_MS);
    return () => window.clearInterval(id);
    // index in the deps: choosing a slide (swipe, arrow, dot) restarts the
    // full interval instead of flipping away right after.
  }, [paused, reduced, count, index]);

  return (
    <section
      className="relative"
      // Sideways swipes are ours (change slide); vertical moves still scroll
      // the page. Without this the browser can claim a sideways swipe as its
      // own gesture and cancel the touch, so the swipe never registered.
      style={{ touchAction: "pan-y pinch-zoom" }}
      aria-roledescription="carousel"
      aria-label={t("public.slides.label")}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") setHovering(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") setHovering(false);
      }}
      onFocusCapture={(e) => {
        // Only keyboard focus pauses: a tap also focuses the button it hits.
        const el = e.target as HTMLElement;
        let visible = false;
        try {
          visible = el.matches(":focus-visible");
        } catch {
          visible = false;
        }
        if (visible) setKeyboardFocus(true);
      }}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setKeyboardFocus(false);
      }}
      onTouchStart={(e) => {
        touchX.current = e.touches[0]?.clientX ?? null;
        touchY.current = e.touches[0]?.clientY ?? null;
        lastTouchX.current = touchX.current;
        lastTouchY.current = touchY.current;
        setTouching(true);
      }}
      onTouchMove={(e) => {
        lastTouchX.current = e.touches[0]?.clientX ?? lastTouchX.current;
        lastTouchY.current = e.touches[0]?.clientY ?? lastTouchY.current;
      }}
      onTouchCancel={() => {
        // A cancelled touch still counts if the finger clearly swiped sideways.
        finishSwipe(lastTouchX.current, lastTouchY.current);
      }}
      onTouchEnd={(e) => {
        finishSwipe(e.changedTouches[0]?.clientX ?? lastTouchX.current, e.changedTouches[0]?.clientY ?? lastTouchY.current);
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") go(index + 1);
        else if (e.key === "ArrowLeft") go(index - 1);
      }}
      data-testid="hero-slideshow"
    >
      <div className="grid">
        {slides.map((s, i) => (
          <div
            key={s.key}
            role="group"
            aria-roledescription="slide"
            aria-label={t("public.slides.position", { n: i + 1, total: count, name: s.label })}
            aria-hidden={i !== index}
            inert={i !== index ? true : undefined}
            className={`col-start-1 row-start-1 transition-all duration-700 ease-out motion-reduce:transition-none ${
              i === index ? "visible translate-x-0 opacity-100" : "invisible translate-x-3 opacity-0"
            }`}
            data-testid={`hero-slide-${s.key}`}
          >
            {s.node}
          </div>
        ))}
      </div>

      <div className="mt-10 flex items-center justify-center gap-3">
        <button
          type="button"
          onClick={() => go(index - 1)}
          aria-label={t("public.slides.previous")}
          className="flex h-9 w-9 items-center justify-center rounded-full border border-hairline text-ink-soft transition-colors hover:bg-ink/[0.04] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <div className="flex items-center gap-1" role="group" aria-label={t("public.slides.choose")}>
          {slides.map((s, i) => (
            <button
              key={s.key}
              type="button"
              onClick={() => go(i)}
              aria-label={s.label}
              aria-current={i === index ? "true" : undefined}
              className="group flex h-9 w-7 items-center justify-center focus-visible:outline-none"
            >
              <span
                className={`block h-1.5 rounded-full transition-all duration-300 group-focus-visible:ring-2 group-focus-visible:ring-ring ${
                  i === index ? "w-6 bg-gold-fill" : "w-1.5 bg-ink/25 group-hover:bg-ink/40"
                }`}
              />
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => go(index + 1)}
          aria-label={t("public.slides.next")}
          className="flex h-9 w-9 items-center justify-center rounded-full border border-hairline text-ink-soft transition-colors hover:bg-ink/[0.04] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <p className="sr-only" aria-live={paused || reduced ? "polite" : "off"}>
        {t("public.slides.position", { n: index + 1, total: count, name: slides[index].label })}
      </p>
    </section>
  );
}
