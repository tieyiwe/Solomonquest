import { useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { Link, useLocation } from "wouter";
import { Menu, Monitor, Moon, Sun, X } from "lucide-react";
import { BrandSymbol, BrandTile } from "@/components/brand/BrandMark";
import { Container, goldCta, inkCta } from "@/components/public/Primitives";
import { getThemePreference, setThemePreference, type ThemePreference } from "@/lib/theme";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/#features", label: "What it does" },
  { href: "/#roles", label: "Who it's for" },
  { href: "/#trust", label: "Trust" },
  { href: "/#faq", label: "Questions" },
  { href: "/help", label: "Help" },
];

function roleHome(role?: string | null) {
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
    { v: "light", label: "Light", Icon: Sun },
    { v: "dark", label: "Dark", Icon: Moon },
    { v: "system", label: "System", Icon: Monitor },
  ];
  return (
    <div role="radiogroup" aria-label="Appearance" className="inline-flex rounded-full border border-white/12 p-1">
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
            "inline-flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors",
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

  return (
    <div className="min-h-screen bg-paper text-ink flex flex-col font-sans">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-paper"
      >
        Skip to content
      </a>
      <header
        className={cn(
          "sticky top-0 z-40 pt-[env(safe-area-inset-top,0px)] transition-[background-color,border-color,box-shadow] duration-300",
          scrolled || menuOpen
            ? "border-b border-hairline bg-paper/85 backdrop-blur-md supports-[backdrop-filter]:bg-paper/75"
            : "border-b border-transparent bg-paper/0",
        )}
      >
        <Container className="flex h-16 items-center justify-between gap-3 md:h-[72px]">
          <Link href="/" className="flex min-w-0 items-center gap-2.5 rounded-md" aria-label="SolomonQuest home">
            <BrandTile className="h-9 w-9" rounded="rounded-[10px]" />
            <span className="font-serif text-[1.35rem] font-semibold tracking-tight text-ink">SolomonQuest</span>
          </Link>

          <nav aria-label="Main" className="hidden lg:block">
            <ul className="flex items-center gap-1">
              {NAV.map((n) => (
                <li key={n.href}>
                  <a
                    href={n.href}
                    className="rounded-full px-3.5 py-2 text-sm text-ink-soft transition-colors hover:text-ink"
                  >
                    {n.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {!isLoading &&
              (user ? (
                <button
                  type="button"
                  onClick={goToDashboard}
                  data-testid="btn-go-to-dashboard"
                  className={cn(inkCta, "hidden h-10 px-5 text-sm sm:inline-flex")}
                >
                  Go to dashboard
                </button>
              ) : (
                <>
                  <Link
                    href="/auth/login"
                    data-testid="btn-login"
                    className="inline-flex h-11 items-center rounded-full px-3 text-sm font-medium text-ink transition-colors hover:text-gold-ink sm:px-4"
                  >
                    Sign in
                  </Link>
                  <Link
                    href="/auth/register"
                    data-testid="btn-register"
                    className="hidden h-10 items-center rounded-full border border-ink/25 px-5 text-sm font-semibold text-ink transition-colors hover:border-ink/60 hover:bg-ink/[0.03] sm:inline-flex"
                  >
                    Create your school
                  </Link>
                </>
              ))}
            <button
              type="button"
              className="inline-flex h-11 w-11 items-center justify-center rounded-full text-ink transition-colors hover:bg-ink/5 lg:hidden"
              aria-expanded={menuOpen}
              aria-controls="public-menu"
              aria-label={menuOpen ? "Close menu" : "Open menu"}
              onClick={() => setMenuOpen((v) => !v)}
            >
              {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </Container>

        {menuOpen && (
          <div id="public-menu" className="border-t border-hairline bg-paper lg:hidden">
            <Container className="py-4">
              <nav aria-label="Mobile">
                <ul className="divide-y divide-hairline">
                  {NAV.map((n) => (
                    <li key={n.href}>
                      <a
                        href={n.href}
                        onClick={() => setMenuOpen(false)}
                        className="flex min-h-12 items-center font-serif text-xl text-ink"
                      >
                        {n.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </nav>
              <div className="mt-4 grid gap-2 pb-2">
                {user ? (
                  <button type="button" onClick={goToDashboard} className={goldCta}>
                    Go to dashboard
                  </button>
                ) : (
                  <>
                    <Link href="/auth/register" className={goldCta} onClick={() => setMenuOpen(false)}>
                      Create your school
                    </Link>
                    <Link
                      href="/onboarding/join"
                      onClick={() => setMenuOpen(false)}
                      className="inline-flex h-12 items-center justify-center rounded-full border border-ink/20 text-[0.95rem] font-medium text-ink"
                    >
                      Join your school
                    </Link>
                  </>
                )}
              </div>
            </Container>
          </div>
        )}
      </header>

      <main id="main" className="flex flex-1 flex-col">
        {children}
      </main>

      {/* Home on phones: the two key actions stay in reach. */}
      {showFeatured && !isLoading && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-hairline bg-paper/90 pb-[env(safe-area-inset-bottom,0px)] backdrop-blur-md sm:hidden">
          <div className="flex gap-2.5 px-4 py-3">
            {user ? (
              <button type="button" onClick={goToDashboard} className={cn(goldCta, "flex-1")}>
                Go to dashboard
              </button>
            ) : (
              <>
                <Link
                  href="/onboarding/join"
                  className="inline-flex h-12 flex-1 items-center justify-center rounded-full border border-ink/20 text-[0.95rem] font-medium text-ink"
                >
                  Join your school
                </Link>
                <Link href="/auth/register" className={cn(goldCta, "flex-1 px-4")}>
                  Create your school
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
        <Container className="grid gap-12 py-16 md:grid-cols-12 md:py-20">
          <div className="space-y-4 md:col-span-5">
            <p className="flex items-center gap-2.5 font-serif text-2xl font-semibold text-[#f4efe3]">
              <BrandSymbol className="h-9 w-9 text-[#f4efe3]" />
              SolomonQuest
            </p>
            <p className="max-w-sm text-sm leading-relaxed">
              One place to run a school: admissions, teaching, records, tuition and family communication, under the
              school's own name.
            </p>
            <p className="max-w-sm text-sm leading-relaxed">
              A platform by Harvest School of Ministries and Missions (HSMM).
            </p>
          </div>
          <nav aria-label="Footer" className="grid grid-cols-2 gap-8 sm:grid-cols-3 md:col-span-7">
            <div className="space-y-3">
              <p className="sq-eyebrow text-[#d6b673]">Start</p>
              <ul className="space-y-1 text-sm">
                <li>
                  <Link href="/auth/register" className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    Create your school
                  </Link>
                </li>
                <li>
                  <Link href="/onboarding/join" className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    Join your school
                  </Link>
                </li>
                <li>
                  <Link href="/auth/login" className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    Sign in
                  </Link>
                </li>
              </ul>
            </div>
            <div className="space-y-3">
              <p className="sq-eyebrow text-[#d6b673]">Check a record</p>
              <ul className="space-y-1 text-sm">
                <li>
                  <Link href="/verify" className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    Verify a certificate
                  </Link>
                </li>
                <li>
                  <Link href="/transcript" className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    View your transcript
                  </Link>
                </li>
              </ul>
            </div>
            <div className="space-y-3">
              <p className="sq-eyebrow text-[#d6b673]">Support</p>
              <ul className="space-y-1 text-sm">
                <li>
                  <Link href="/help" className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    Help center
                  </Link>
                </li>
                <li>
                  <a href="/#faq" className="inline-flex min-h-11 items-center hover:text-[#f4efe3]">
                    Questions
                  </a>
                </li>
              </ul>
            </div>
          </nav>
        </Container>
        <div className="border-t border-white/10">
          <Container className="flex flex-col gap-4 py-6 text-xs sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-4">
              <span>&copy; {new Date().getFullYear()} SolomonQuest</span>
              <span className="text-[10px] uppercase tracking-[0.22em] text-[#9aa1b0]">Powered by TIBLOGICS</span>
            </div>
            <AppearanceSwitch />
          </Container>
        </div>
      </footer>
    </div>
  );
}
