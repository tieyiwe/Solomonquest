import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { t } from "@/i18n";

const INTERVAL_MS = 5000; // owner asked for a slightly faster slideshow (was 7 s)
/** More slides than this: "3 / 12" instead of a row of dots. */
const MAX_DOTS = 9;

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export interface CarouselSlide {
  key: string;
  label: string;
  /** A function is told whether the slide is on show or next to it. */
  node: ReactNode | ((near: boolean) => ReactNode);
}

/**
 * What the visitor chose with Pause / Play, per slideshow, until the page is
 * loaded again: choosing another language draws the page anew, and a slideshow
 * they stopped must not start moving again.
 */
const chosen = new Map<string, boolean>();

/**
 * Rotating slides: auto-advances, pauses on hover / focus / touch, keyboard
 * friendly. A Pause / Play button stops it for as long as the visitor is on
 * the page (WCAG 2.2.2); for people who prefer reduced motion it starts
 * paused, and only moves when they press Play.
 * All slides share one grid cell so the page never jumps in height.
 */
export function Carousel({ slides, label, testId, slideTestId, onNight = false }: {
  slides: CarouselSlide[];
  label: string;
  testId: string;
  slideTestId: string;
  /** On the dark band. */
  onNight?: boolean;
}) {
  const count = slides.length;
  const [index, setIndex] = useState(0);
  // Why autoplay is paused right now. Kept separate so one can't undo another:
  // a real mouse hovering, a finger on the slides, or keyboard focus inside.
  // (Phones report a tap as "mouse enter" with no "mouse leave", and the old
  // touch handler paused for good, so autoplay never ran again on mobile.)
  const [hovering, setHovering] = useState(false);
  const [touching, setTouching] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  // The visitor's own choice: only the button changes it.
  const [stopped, setStopped] = useState(() => chosen.get(testId) ?? prefersReducedMotion());
  const paused = stopped || hovering || touching || keyboardFocus;
  const toggle = () => {
    chosen.set(testId, !stopped);
    setStopped(!stopped);
    // Play means now, not once the mouse or the focus has left the button.
    if (stopped) {
      setHovering(false);
      setKeyboardFocus(false);
    }
  };

  const go = useCallback((i: number) => setIndex(((i % count) + count) % count), [count]);
  useEffect(() => {
    if (index >= count) setIndex(0);
  }, [index, count]);

  useEffect(() => {
    if (paused || count < 2) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") setIndex((i) => (i + 1) % count);
    }, INTERVAL_MS);
    return () => window.clearInterval(id);
    // index in the deps: choosing a slide (swipe, arrow, dot) restarts the
    // full interval instead of flipping away right after.
  }, [paused, count, index]);

  const arrow = onNight
    ? "border-white/30 text-[#f4efe3] hover:bg-white/10"
    : "border-hairline text-ink-soft hover:bg-ink/[0.04] hover:text-ink";
  /** On show, or next in either direction: its pictures are worth loading. */
  const near = (i: number) => [0, 1, count - 1].includes((i - index + count) % count);

  return (
    <section
      className="relative"
      // No swiping between slides: on phones the page only scrolls up and down
      // (a fast scroll flick used to flip the slides sideways). The arrows,
      // dots and autoplay change slides; a finger on it pauses autoplay.
      aria-roledescription="carousel"
      aria-label={label}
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
      onTouchStart={() => setTouching(true)}
      onTouchEnd={() => setTouching(false)}
      onTouchCancel={() => setTouching(false)}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") go(index + 1);
        else if (e.key === "ArrowLeft") go(index - 1);
      }}
      data-testid={testId}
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
            className={`min-w-0 col-start-1 row-start-1 transition-all duration-700 ease-out motion-reduce:transition-none ${
              i === index ? "visible translate-x-0 opacity-100" : "invisible translate-x-3 opacity-0"
            }`}
            data-testid={`${slideTestId}-${s.key}`}
          >
            {typeof s.node === "function" ? s.node(near(i)) : s.node}
          </div>
        ))}
      </div>

      {count > 1 && (
      <div className={`${onNight ? "mt-7" : "mt-10"} flex items-center justify-center gap-1 sm:gap-3`}>
        <button
          type="button"
          onClick={() => go(index - 1)}
          aria-label={t("public.slides.previous")}
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${arrow}`}
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        {count > MAX_DOTS ? (
          <span className="min-w-16 text-center text-sm tabular-nums" aria-hidden="true">
            {index + 1} / {count}
          </span>
        ) : (
        <div className="flex min-w-0 flex-wrap items-center justify-center sm:gap-x-1" role="group" aria-label={t("public.slides.choose")}>
          {slides.map((s, i) => (
            <button
              key={s.key}
              type="button"
              onClick={() => go(i)}
              aria-label={s.label}
              aria-current={i === index ? "true" : undefined}
              className="group flex h-9 w-7 shrink-0 items-center justify-center focus-visible:outline-none"
            >
              <span
                className={`block h-1.5 rounded-full transition-all duration-300 group-focus-visible:ring-2 group-focus-visible:ring-ring ${
                  i === index ? "w-6 bg-gold-fill" : onNight ? "w-1.5 bg-white/35 group-hover:bg-white/60" : "w-1.5 bg-ink/25 group-hover:bg-ink/40"
                }`}
              />
            </button>
          ))}
        </div>
        )}
        <button
          type="button"
          onClick={() => go(index + 1)}
          aria-label={t("public.slides.next")}
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${arrow}`}
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      )}
      {count > 1 && (
        <div className="mt-3 flex justify-center">
          <button
            type="button"
            onClick={toggle}
            aria-label={stopped ? t("public.slides.playLabel") : t("public.slides.pauseLabel")}
            className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${arrow}`}
            data-testid={`${testId}-pause`}
          >
            {stopped ? <Play className="h-4 w-4 shrink-0" aria-hidden="true" /> : <Pause className="h-4 w-4 shrink-0" aria-hidden="true" />}
            {stopped ? t("public.slides.play") : t("public.slides.pause")}
          </button>
        </div>
      )}
      <p className="sr-only" aria-live={paused ? "polite" : "off"}>
        {t("public.slides.position", { n: index + 1, total: count, name: slides[Math.min(index, count - 1)].label })}
      </p>
    </section>
  );
}
