import { useEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from "react";
import { Link, useLocation } from "wouter";
import { Check, ChevronRight, Search, X, type LucideIcon } from "lucide-react";
import { searchNav, type NavEntry } from "@/lib/navIndex";
import * as SheetPrimitive from "@radix-ui/react-dialog";
import { cn } from "@/lib/utils";
import { RememberOpener, useReturnFocus } from "@/hooks/use-return-focus";
import { t } from "@/i18n";

/** Shared by both kinds of row: `leading` replaces the icon tile (a school's mark), `current` marks the one you're in. */
type MoreItemBase = { label: string; icon: LucideIcon; hint?: string; testId?: string; leading?: ReactNode; current?: boolean; disabled?: boolean };
export type MoreItem =
  | (MoreItemBase & { href: string; exact?: boolean; onSelect?: undefined; tone?: undefined; keepOpen?: undefined })
  | (MoreItemBase & { onSelect: () => void; tone?: "destructive"; href?: undefined; exact?: undefined; keepOpen?: boolean });

export interface MoreSection {
  label?: string;
  items: MoreItem[];
}

/** Same rule as the tab bar: a role's home ("/dashboard/teacher") lights up only on itself. */
export function isNavActive(location: string, href: string, exact?: boolean) {
  const isRoot = exact || /^\/dashboard\/[^/]+$/.test(href);
  return location === href || (!isRoot && location.startsWith(`${href}/`));
}

/**
 * The phone "More" tab: a bottom sheet with every destination that doesn't
 * fit in the tab bar, as grouped list rows (icon, label, chevron). Drag the
 * handle down (or tap outside) to close.
 */
export function MoreSheet({
  open,
  onOpenChange,
  sections,
  header,
  searchEntries,
  onSearchEverything,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sections: MoreSection[];
  header?: ReactNode;
  /** The viewer's page index: a "Search menus" field filters it (sub-pages included). */
  searchEntries?: NavEntry[];
  /** "Search everything for …": hands the words to the full search. */
  onSearchEverything?: (query: string) => void;
}) {
  const [location] = useLocation();
  const { opener, onCloseAutoFocus } = useReturnFocus();
  const [drag, setDrag] = useState(0);
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);
  const hits = query.trim() && searchEntries ? searchNav(searchEntries, query, 20) : null;
  const shown: MoreSection[] = hits
    ? [{ items: hits.map((e) => ({ href: e.href, label: e.title, hint: e.path.join(" › ") || undefined, icon: e.icon, exact: true, testId: "more-search-hit" })) }]
    : sections;
  const start = useRef<number | null>(null);

  const onDown = (e: ReactPointerEvent) => {
    start.current = e.clientY;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    if (start.current === null) return;
    setDrag(Math.max(0, e.clientY - start.current));
  };
  const onUp = () => {
    if (start.current === null) return;
    start.current = null;
    if (drag > 90) onOpenChange(false);
    setDrag(0);
  };

  return (
    <SheetPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <SheetPrimitive.Portal>
        <SheetPrimitive.Overlay className="fixed inset-0 z-50 bg-black/45 md:hidden data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <SheetPrimitive.Content
          data-testid="more-sheet"
          onCloseAutoFocus={onCloseAutoFocus}
          aria-describedby={undefined}
          style={drag ? { transform: `translateY(${drag}px)`, transition: "none" } : undefined}
          className="sq-sheet fixed inset-x-0 bottom-0 z-50 md:hidden flex max-h-[88dvh] flex-col rounded-t-[1.35rem] border-t border-border bg-background shadow-[0_-12px_40px_-12px_rgba(0,0,0,0.35)] outline-none transition-transform duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom data-[state=open]:duration-300 data-[state=closed]:duration-200"
        >
          <RememberOpener opener={opener} />
          <div
            className="shrink-0 touch-none cursor-grab pt-2.5 pb-1"
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          >
            <div aria-hidden="true" className="mx-auto h-1.5 w-10 rounded-full bg-muted-foreground/30" />
            <SheetPrimitive.Title className="sr-only">{t("layout.more")}</SheetPrimitive.Title>
            {header && <div className="px-4 pt-3 pb-1">{header}</div>}
          </div>
          {searchEntries && (
            <div className="shrink-0 px-4 pt-2">
              <label className="flex h-11 items-center gap-2 rounded-xl bg-muted px-3 text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
                <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("search.menuPlaceholder")}
                  aria-label={t("search.menuPlaceholder")}
                  enterKeyHint="search"
                  autoCapitalize="none"
                  autoCorrect="off"
                  data-testid="more-search"
                  className="min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
                />
                {query && (
                  <button type="button" onClick={() => setQuery("")} aria-label={t("search.clear")} className="sq-no-min -mr-1 flex h-8 w-8 items-center justify-center rounded-full">
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </label>
            </div>
          )}
          <div className="flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))] [-webkit-overflow-scrolling:touch]">
            {hits && !hits.length && (
              <p className="px-3 pt-6 text-center text-sm text-muted-foreground">{t("search.noResults", { query: query.trim() })}</p>
            )}
            {hits && onSearchEverything && (
              <button
                type="button"
                onClick={() => {
                  onOpenChange(false);
                  onSearchEverything(query.trim());
                }}
                className="mt-4 flex min-h-12 w-full items-center gap-3 rounded-2xl border border-dashed border-border px-3 text-left text-[15px] font-medium text-primary active:bg-muted"
                data-testid="more-search-everything"
              >
                <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{t("search.everything", { query: query.trim() })}</span>
              </button>
            )}
            {shown.map((section, si) =>
              section.items.length ? (
                <div key={si} className="mt-4" role="group" aria-label={section.label}>
                  {section.label && (
                    <p className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{section.label}</p>
                  )}
                  <ul className="overflow-hidden rounded-2xl border border-border bg-card divide-y divide-border/70">
                    {section.items.map((item, ii) => {
                      const Icon = item.icon;
                      const active = item.href ? isNavActive(location, item.href, item.exact) : false;
                      const body = (
                        <>
                          {item.leading ?? (
                            <span
                              aria-hidden="true"
                              className={cn(
                                "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                                item.tone === "destructive" ? "bg-destructive/10 text-destructive" : "bg-primary/10 text-primary",
                              )}
                            >
                              <Icon className="h-[18px] w-[18px]" />
                            </span>
                          )}
                          <span className="min-w-0 flex-1">
                            <span className={cn("block truncate text-[15px]", active ? "font-semibold text-primary" : "font-medium", item.tone === "destructive" && "text-destructive")}>
                              {item.label}
                            </span>
                            {item.hint && <span className="block truncate text-xs text-muted-foreground">{item.hint}</span>}
                          </span>
                          {item.current ? (
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gold text-gold-foreground" aria-hidden="true">
                              <Check className="h-3 w-3" />
                            </span>
                          ) : item.href ? (
                            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60" aria-hidden="true" />
                          ) : null}
                        </>
                      );
                      const rowClass = cn(
                        "flex w-full min-h-[52px] items-center gap-3 px-3 py-2 text-left transition-colors active:bg-muted focus-visible:outline-none focus-visible:bg-muted disabled:opacity-60",
                        (active || item.current) && "bg-primary/5",
                      );
                      return (
                        <li key={`${si}-${ii}`}>
                          {item.href ? (
                            <Link
                              href={item.href}
                              onClick={() => onOpenChange(false)}
                              aria-current={active ? "page" : undefined}
                              data-testid={item.testId}
                              className={rowClass}
                            >
                              {body}
                            </Link>
                          ) : (
                            <button
                              type="button"
                              data-testid={item.testId}
                              disabled={item.disabled}
                              aria-current={item.current ? "true" : undefined}
                              onClick={() => {
                                if (item.keepOpen) return;
                                onOpenChange(false);
                                item.onSelect?.();
                              }}
                              className={rowClass}
                            >
                              {body}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null,
            )}
            <p className="pt-5 pb-1 text-center text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground/70">{t("layout.poweredBy")}</p>
          </div>
        </SheetPrimitive.Content>
      </SheetPrimitive.Portal>
    </SheetPrimitive.Root>
  );
}

/** Account summary row for the top of the More sheet. */
export function MoreSheetAccount({ avatar, name, detail }: { avatar: ReactNode; name: string; detail?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-border bg-card px-3 py-3">
      {avatar}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-semibold text-foreground">{name}</p>
        {detail && <p className="truncate text-xs text-muted-foreground">{detail}</p>}
      </div>
    </div>
  );
}
