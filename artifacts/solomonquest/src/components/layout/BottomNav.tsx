import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { Download, MoreHorizontal, type LucideIcon } from "lucide-react";
import { SHOW_INSTALL_EVENT, useInstallState } from "@/components/pwa/InstallPrompt";
import { promptInstall } from "@/lib/install";
import { useNavIndex } from "@/components/search/useNavIndex";
import { OPEN_SEARCH_EVENT } from "@/components/search/GlobalSearch";
import { t } from "@/i18n";
import { MoreSheet, type MoreSection, isNavActive } from "@/components/layout/MoreSheet";

export interface NavItem {
  href: string;
  label: string;
  /** Shorter label for the tab bar, where long translations get cut off. */
  shortLabel?: string;
  icon: LucideIcon;
  /** Only light up on this exact path (a role's home). */
  exact?: boolean;
}

interface BottomNavProps {
  links: NavItem[];
  /** Everything that doesn't fit in the bar: shown in the "More" bottom
   *  sheet (grouped list rows, like a native app's More tab). */
  more?: {
    sections: MoreSection[];
    /** Account summary at the top of the sheet. */
    header?: ReactNode;
  };
  /** Hide the bar (focus mode: taking a quiz). */
  hidden?: boolean;
}

// A native-feeling tab bar shows at most this many destinations plus a
// "More" tab — beyond that each icon+label gets too cramped to tap reliably.
const MAX_PRIMARY_TABS = 4;

/** Opens the More sheet from elsewhere (e.g. a "Show all" link on a page). */
export const OPEN_MORE_EVENT = "sq-open-more";

export function BottomNav({ links, more, hidden }: BottomNavProps) {
  const [location] = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  const install = useInstallState();
  const { entries: searchEntries } = useNavIndex();
  const primaryLinks = links.slice(0, MAX_PRIMARY_TABS);
  const moreHrefs = more?.sections.flatMap((s) => s.items.flatMap((i) => ("href" in i && i.href ? [i] : []))) ?? [];
  const primaryActive = primaryLinks.some((l) => isNavActive(location, l.href, l.exact));
  const moreActive = moreOpen || (!primaryActive && moreHrefs.some((l) => isNavActive(location, l.href!, l.exact)));

  // Navigating anywhere closes the sheet.
  useEffect(() => setMoreOpen(false), [location]);
  useEffect(() => {
    const open = () => setMoreOpen(true);
    window.addEventListener(OPEN_MORE_EVENT, open);
    return () => window.removeEventListener(OPEN_MORE_EVENT, open);
  }, []);

  if (hidden) return null;

  // "Install app" row while the app isn't installed and the browser can install it.
  const sections: MoreSection[] = more
    ? install.mode
      ? [
          ...more.sections,
          {
            items: [
              {
                onSelect: () => (install.mode === "prompt" ? void promptInstall() : window.dispatchEvent(new Event(SHOW_INSTALL_EVENT))),
                label: t("system.install.menuItem"),
                icon: Download,
                testId: "more-install",
              },
            ],
          },
        ]
      : more.sections
    : [];

  const tabClass = (active: boolean) =>
    `sq-tab relative flex-1 min-w-0 flex flex-col items-center justify-start gap-1 pt-2 pb-1.5 min-h-[56px] transition-colors select-none ${
      active ? "text-primary" : "text-muted-foreground"
    }`;
  const pill = (active: boolean) =>
    `flex items-center justify-center h-7 w-14 max-w-full rounded-full transition-[background-color,transform] duration-200 motion-reduce:transition-none ${
      active ? "bg-primary/10" : ""
    }`;

  return (
    <>
      <nav
        aria-label={t("layout.primary")}
        data-testid="bottom-nav"
        className="bottom-nav fixed bottom-0 left-0 right-0 z-40 bg-card/95 backdrop-blur-md supports-[backdrop-filter]:bg-card/85 border-t border-border/80 flex md:hidden print:hidden"
      >
        {primaryLinks.map((link) => {
          const Icon = link.icon;
          const isActive = isNavActive(location, link.href, link.exact);
          return (
            <Link
              key={link.href}
              href={link.href}
              aria-current={isActive ? "page" : undefined}
              className={tabClass(isActive)}
            >
              <span className={pill(isActive)}>
                <Icon className="h-[22px] w-[22px]" strokeWidth={isActive ? 2.3 : 1.8} aria-hidden="true" />
              </span>
              {/* A label too long for its tab ("Carnet de notes" on a 320px phone) takes a second line instead of being cut. */}
              <span className={`text-[clamp(10px,3.05vw,11px)] leading-[1.15] line-clamp-2 text-center break-words hyphens-auto max-w-full ${isActive ? "font-semibold" : "font-medium"}`}>
                {link.shortLabel ?? link.label}
              </span>
            </Link>
          );
        })}
        {more && (
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-label={t("layout.moreNavigation")}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            data-testid="bottom-nav-more"
            className={tabClass(moreActive)}
          >
            <span className={pill(moreActive)}>
              <MoreHorizontal className="h-[22px] w-[22px]" strokeWidth={moreActive ? 2.3 : 1.8} aria-hidden="true" />
            </span>
            <span className={`text-[clamp(10px,3.05vw,11px)] leading-[1.15] ${moreActive ? "font-semibold" : "font-medium"}`}>{t("layout.more")}</span>
          </button>
        )}
      </nav>
      {more && (
        <MoreSheet
          open={moreOpen}
          onOpenChange={setMoreOpen}
          sections={sections}
          header={more.header}
          searchEntries={searchEntries}
          onSearchEverything={(query) => window.dispatchEvent(new CustomEvent(OPEN_SEARCH_EVENT, { detail: { query } }))}
        />
      )}
    </>
  );
}
