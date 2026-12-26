import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { START_SCHOOL_PATH } from "@/lib/joinSchool";
import { useAuth } from "@/contexts/AuthContext";
import { Link, useLocation } from "wouter";
import { Compass, Menu, Monitor, Moon, Sun, X } from "lucide-react";
import { BrandSymbol, BrandTile } from "@/components/brand/BrandMark";
import { Container, goldCta, inkCta } from "@/components/public/Primitives";
import { getThemePreference, setThemePreference, type ThemePreference } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { t } from "@/i18n";

/** The schools on the platform: components/public/SchoolsShowcase on the home page. */
const EXPLORE = "/#explore";

// Labels are public.nav.<key>, translated at render.
// `wide: false`: in the phone menu only. The desktop bar has room for the
// Explore button and two links beside the name, in every language and with
// wider fallback fonts (room to spare is checked in tests/ui/journeys.mjs).
const NAV = [
  { href: "/#features", key: "features", wide: true },
  { href: "/#roles", key: "roles", wide: false },
  { href: "/#trust", key: "trust", wide: false },
  { href: "/#faq", key: "faq", wide: false },
  { href: "/help", key: "help", wide: true },
] as const;

function roleHome(role?: string | null) {
  if (role === "platform_supervisor") return "/super_admin";
  if (role === "admin" || role === "super_admin") return "/dashboard/admin";
  if (role === "teacher") return "/dashboard/teacher";
  if (role === "student" || role === "staff") return "/dashboard/student";
  if (role === "parent") return "/dashboard/parent";
  return "/onboarding/join";
}

/** Light / dark / system switch for the footer (per device, see lib/theme). */
function AppearanceSwitch() {
  const [pref, setPref] = useState<ThemePreference>("light");
  useEffect(() => setPref(getThemePreference()), []);
  const opts: { v: ThemePreference; label: string; Icon: typeof Sun }[] = [
    { v: "light", label: t("public.footer.light"), Icon: Sun },
    { v: "dark", label: t("public.footer.dark"), Icon: Moon },
    { v: "system", label: t("public.footer.system"), Icon: Monitor },
  ];
  return (
    <div role="radiogroup" aria-label={t("public.footer.appearance")} className="inline-flex max-w-full flex-wrap justify-center rounded-[1.75rem] border border-white/12 p-1">
      {opts.map(({ v, label, Icon }) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={pref === v}
          onClick={() => {
            setThemePreference(v);
            setPref(v);
          }}
          className={cn(
            "inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors",
            pref === v ? "bg-white/10 text-[#f4efe3]" : "text-[#b8bdc8] hover:text-[#f4efe3]",
          )}
        >
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}

/** The phone bar's two buttons: identical boxes, so the pair is centred and balanced. */
const barButton =
  "flex h-12 w-full min-w-0 items-center justify-center rounded-full border px-2 text-center text-[0.9rem] font-semibold leading-[1.15] [text-wrap:balance] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c9a054]";

export function PublicLayout({
  children,
  showFeatured = false,
}: {
  children: React.ReactNode;
  showFeatured?: boolean;
}) {
  const { user, isLoading } = useAuth();
  const [, setLocation] = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const goToDashboard = () => setLocation(roleHome(user?.role));

  // The phone bar's two labels share one size: the largest at which BOTH fit
  // on one line (down to 12px), else both wrap. Otherwise one label wrapped
  // and the other didn't (which one depends on the language), and the pair
  // looked lopsided even with equal boxes.
  const joinLabel = t("public.cta.joinSchool");
  const createLabel = t("public.cta.createSchool");
  const barJoinRef = useRef<HTMLAnchorElement>(null);
  const barCreateRef = useRef<HTMLAnchorElement>(null);
  const [barFont, setBarFont] = useState<CSSProperties>({});
  const [barLabel, setBarLabel] = useState<CSSProperties[]>([{}, {}]);
  useLayoutEffect(() => {
    const els = [barJoinRef.current, barCreateRef.current];
    if (els.some((e) => !e)) return;
    const fit = () => {
      // Measured on invisible copies, so the visible labels' styles are never touched.
      const probes = els.map((e) => {
        const p = document.createElement("span");
        p.textContent = e!.querySelector(".sq-bar-label")?.textContent ?? "";
        p.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap;left:-9999px;top:0;display:inline-block;line-height:1.15";
        e!.appendChild(p);
        return p;
      });
      const widthAt = (px: number) => probes.map((p) => { p.style.fontSize = `${px}px`; return p.getBoundingClientRect().width; });
      try {
        for (let px = 15; px >= 12; px -= 0.5) {
          if (widthAt(px).every((w, i) => w <= els[i]!.clientWidth - 16)) {
            setBarFont({ fontSize: `${px}px` });
            setBarLabel([{ whiteSpace: "nowrap" }, { whiteSpace: "nowrap" }]);
            return;
          }
        }
        // Not both on one line: both on two balanced lines, at the same size.
        const w = widthAt(13);
        const twoLines = probes.map((p, i) => {
          // The narrowest width that still keeps this label to two lines.
          p.style.whiteSpace = "normal";
          const one = (() => { p.style.width = "auto"; p.style.whiteSpace = "nowrap"; const h = p.getBoundingClientRect().height; p.style.whiteSpace = "normal"; return h; })();
          for (let mw = Math.ceil(w[i] / 2); mw <= w[i]; mw += 2) {
            p.style.width = `${mw}px`;
            if (p.getBoundingClientRect().height <= one * 2 + 1) return mw + 2;
          }
          return Math.ceil(w[i]);
        });
        setBarFont({ fontSize: "13px" });
        setBarLabel(twoLines.map((mw) => ({ whiteSpace: "normal", maxWidth: `${mw}px`, textWrap: "balance" }) as CSSProperties));
      } finally {
        probes.forEach((p) => p.remove());
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    els.forEach((e) => ro.observe(e!));
    return () => ro.disconnect();
  }, [user, isLoading, showFeatured, joinLabel, createLabel]);

  return (
    <div className="min-h-screen bg-paper text-ink flex flex-col font-sans">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-paper"
      >
        {t("public.nav.skipToContent")}
      </a>
      <header
        className={cn(
          "sticky top-0 z-40 pt-[env(safe-area-inset-top,0px)] transition-[background-color,border-color,box-shadow] duration-300",
          scrolled || menuOpen
            ? "border-b border-hairline bg-paper/85 backdrop-blur-md supports-[backdrop-filter]:bg-paper/75"
            : "border-b border-transparent bg-paper/0",
        )}
      >
        <Container className="flex h-16 items-center justify-between gap-3 md:h-[72px] lg:gap-1.5">
          {/* Where the name has no room beside "Sign in" (320px phones, French), it wraps out of sight and the emblem stays. */}
          <Link href="/" className="flex h-9 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-4 overflow-hidden rounded-md lg:shrink-0" aria-label={t("public.nav.home")}>
            <BrandTile className="h-9 w-9" rounded="rounded-[10px]" />
            <span className="font-serif text-[1.35rem] font-semibold tracking-tight text-ink" translate="no">
              SolomonQuest
            </span>
          </Link>

          <nav aria-label={t("public.nav.main")} className="hidden lg:block">
            <ul className="flex items-center gap-1">
              <li>
                <a
                  href={EXPLORE}
                  data-testid="nav-explore-schools"
                  className="mr-1 inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-full border border-gold-fill/60 bg-gold-fill/15 px-3 text-sm font-semibold text-ink transition-colors hover:bg-gold-fill/30"
                >
                  <Compass className="h-4 w-4 text-gold-ink" aria-hidden="true" />
                  {t("public.nav.explore")}
                </a>
              </li>
              {NAV.filter((n) => n.wide).map((n) => (
                <li key={n.href}>
                  <a
                    href={n.href}
                    className="whitespace-nowrap rounded-full px-2.5 py-2 text-sm text-ink-soft transition-colors hover:text-ink"
                  >
                    {t(`public.nav.${n.key}`)}
                  </a>
                </li>
              ))}
            </ul>
          </nav>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <LanguageSwitcher className="mr-1 hidden xl:inline-flex text-ink-soft [&_option]:bg-paper [&_option]:text-ink [&_select:hover]:text-ink" />
            {!isLoading &&
              (user ? (
                <button
                  type="button"
                  onClick={goToDashboard}
                  data-testid="btn-go-to-dashboard"
                  className={cn(inkCta, "hidden h-10 min-h-10 py-0 px-5 text-sm sm:inline-flex")}
                >
                  {t("public.cta.goToDashboard")}
                </button>
              ) : (
                <>
                  <Link
                    href="/auth/login"
                    data-testid="btn-login"
                    className="inline-flex h-11 items-center rounded-full px-3 text-sm font-medium text-ink transition-colors hover:text-gold-ink sm:px-4 lg:px-3"
                  >
                    {t("public.cta.signIn")}
                  </Link>
                  <Link
                    href={START_SCHOOL_PATH}
                    data-testid="btn-register"
                    className="hidden h-10 items-center whitespace-nowrap rounded-full border border-ink/25 px-5 lg:px-4 text-sm font-semibold text-ink transition-colors hover:border-ink/60 hover:bg-ink/[0.03] sm:inline-flex"
                  >
                    {t("public.cta.createSchool")}
                  </Link>
                </>
              ))}
            <button
              type="button"
              className="inline-flex h-11 w-11 items-center justify-center rounded-full text-ink transition-colors hover:bg-ink/5 lg:hidden"
              aria-expanded={menuOpen}
              aria-controls="public-menu"
              aria-label={menuOpen ? t("public.nav.closeMenu") : t("public.nav.openMenu")}
              onClick={() => setMenuOpen((v) => !v)}
            >
              {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </Container>

        {menuOpen && (
          <div id="public-menu" className="border-t border-hairline bg-paper lg:hidden">
            <Container className="py-4">
              <a
                href={EXPLORE}
                onClick={() => setMenuOpen(false)}
                data-testid="menu-explore-schools"
                className="mb-3 flex min-h-12 items-center justify-center gap-2 rounded-full border border-gold-fill/60 bg-gold-fill/15 px-5 text-center font-semibold text-ink"
              >
                <Compass className="h-5 w-5 shrink-0 text-gold-ink" aria-hidden="true" />
                {t("public.nav.explore")}
              </a>
              <nav aria-label={t("public.nav.mobile")}>
                <ul className="divide-y divide-hairline">
                  {NAV.map((n) => (
                    <li key={n.href}>
                      <a
                        href={n.href}
                        onClick={() => setMenuOpen(false)}
                        className="flex min-h-12 items-center font-serif text-xl text-ink"
                      >
                        {t(`public.nav.${n.key}`)}
                      </a>
                    </li>
                  ))}
                </ul>
              </nav>
              <div className="mt-4 grid gap-2 pb-2">
                {user ? (
                  <button type="button" onClick={goToDashboard} className={goldCta}>
                    {t("public.cta.goToDashboard")}
                  </button>
                ) : (
                  <>
                    <Link href={START_SCHOOL_PATH} className={goldCta} onClick={() => setMenuOpen(false)}>
                      {t("public.cta.createSchool")}
                    </Link>
                    <Link
                      href="/onboarding/join"
                      onClick={() => setMenuOpen(false)}
                      className="inline-flex min-h-12 py-2 text-center items-center justify-center rounded-full border border-ink/20 text-[0.95rem] font-medium text-ink"
                    >
                      {t("public.cta.joinSchool")}
                    </Link>
                  </>
                )}
              </div>
              <div className="flex justify-center border-t border-hairline pt-2">
                <LanguageSwitcher className="text-ink-soft [&_option]:bg-paper [&_option]:text-ink [&_select:hover]:text-ink" />
              </div>
            </Container>
          </div>
        )}
      </header>

      <main id="main" className="sq-public flex flex-1 flex-col">
        {children}
      </main>

      {/* Home on phones: the two key actions stay in reach. */}
      {showFeatured && !isLoading && (
        <div data-bottom-bar className="fixed inset-x-0 bottom-0 z-40 border-t border-hairline bg-paper/90 pb-[env(safe-area-inset-bottom,0px)] backdrop-blur-md sm:hidden">
          {/* Two equal columns: flex-1 let the gold button's extra padding make it wider, so the pair sat off-centre. */}
          <div className="grid grid-cols-2 gap-2.5 px-4 py-3">
            {user ? (
              <button type="button" onClick={goToDashboard} className={cn(goldCta, "col-span-2 w-full")}>
                {t("public.cta.goToDashboard")}
              </button>
            ) : (
              <>
                {/* Mirror images: same shape, size, padding, type and (no) shadow; only the colours differ. */}
                <Link ref={barJoinRef} href="/onboarding/join" className={cn(barButton, "border-ink/25 bg-paper text-ink")} style={barFont}>
                  <span className="sq-bar-label inline-block" style={barLabel[0]}>{joinLabel}</span>
                </Link>
                <Link ref={barCreateRef} href={START_SCHOOL_PATH} className={cn(barButton, "border-gold-fill bg-gold-fill text-[#141d33]")} style={barFont}>
                  <span className="sq-bar-label inline-block" style={barLabel[1]}>{createLabel}</span>
                </Link>
              </>
            )}
          </div>
        </div>
      )}

      <footer
        className={cn(
          "mt-auto bg-night text-[#b8bdc8]",
          showFeatured && "pb-[calc(4.75rem+env(safe-area-inset-bottom,0px))] sm:pb-0",
        )}
      >
        <Container className="grid grid-cols-1 gap-12 py-16 md:grid-cols-12 md:py-20">
          <div className="space-y-4 md:col-span-5">
            <p className="flex flex-wrap items-center gap-2.5 font-serif text-2xl font-semibold text-[#f4efe3]">
              <BrandSymbol className="h-9 w-9 text-[#f4efe3]" />
              <span translate="no">SolomonQuest</span>
            </p>
            <p className="max-w-sm text-sm leading-relaxed">
              {t("public.footer.tagline")}
            </p>
            <p className="max-w-sm text-sm leading-relaxed">
              {t("public.footer.byline")}
            </p>
          </div>
          <nav aria-label={t("public.nav.footer")} className="grid grid-cols-2 gap-8 sm:grid-cols-3 md:col-span-7">
            <div className="space-y-3">
              <p className="sq-eyebrow text-[#d6b673]">{t("public.footer.start")}</p>
              <ul className="space-y-1 text-sm">
                <li>
                  <Link href={START_SCHOOL_PATH} className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    {t("public.cta.createSchool")}
                  </Link>
                </li>
                <li>
                  <Link href="/onboarding/join" className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    {t("public.cta.joinSchool")}
                  </Link>
                </li>
                <li>
                  <Link href="/auth/login" className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    {t("public.cta.signIn")}
                  </Link>
                </li>
              </ul>
            </div>
            <div className="space-y-3">
              <p className="sq-eyebrow text-[#d6b673]">{t("public.footer.checkRecord")}</p>
              <ul className="space-y-1 text-sm">
                <li>
                  <Link href="/verify" className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    {t("public.cta.verifyCertificate")}
                  </Link>
                </li>
                <li>
                  <Link href="/transcript" className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    {t("public.footer.viewTranscript")}
                  </Link>
                </li>
              </ul>
            </div>
            <div className="space-y-3">
              <p className="sq-eyebrow text-[#d6b673]">{t("public.footer.support")}</p>
              <ul className="space-y-1 text-sm">
                <li>
                  <Link href="/help" className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    {t("public.footer.helpCenter")}
                  </Link>
                </li>
                <li>
                  <a href="/#faq" className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    {t("public.nav.faq")}
                  </a>
                </li>
              </ul>
            </div>
          </nav>
        </Container>
        <div className="border-t border-white/10">
          <Container className="flex flex-col gap-4 py-6 text-xs sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-4">
              <span translate="no">&copy; {new Date().getFullYear()} SolomonQuest</span>
              <span className="text-[10px] uppercase tracking-[0.22em] text-[#9aa1b0]">{t("public.footer.poweredBy")}</span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <LanguageSwitcher className="text-xs text-[#b8bdc8] [&_option]:bg-white [&_option]:text-[#141d33] [&_select:hover]:text-[#f4efe3]" />
              <AppearanceSwitch />
            </div>
          </Container>
        </div>
      </footer>
    </div>
  );
}
