import { t } from "@/i18n";

/**
 * The first thing Tab reaches on every page: "Skip to main content". Without
 * it someone using the keyboard (or a screen reader) went through the whole
 * menu, some 25 entries for an admin, on every page before reaching the
 * page itself. Hidden until it has the focus. One for the whole app (App.tsx):
 * only the public pages and the student's had one of their own.
 */
export function SkipLink() {
  const go = (e: React.MouseEvent) => {
    e.preventDefault();
    const target = document.querySelector<HTMLElement>("main, [role=main]") ?? document.querySelector<HTMLElement>("h1");
    if (!target) return;
    if (!target.hasAttribute("tabindex")) {
      target.setAttribute("tabindex", "-1");
      target.style.outline = "none"; // the page itself is not a control
    }
    target.focus({ preventScroll: false });
    target.scrollIntoView({ block: "start" });
  };
  return (
    <a
      href="#main"
      onClick={go}
      data-testid="skip-link"
      className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[1000] focus:rounded-md focus:bg-background focus:px-4 focus:py-2.5 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-ring"
    >
      {t("public.nav.skipToContent")}
    </a>
  );
}
