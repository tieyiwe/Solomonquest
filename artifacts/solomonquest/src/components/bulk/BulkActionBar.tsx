import { useEffect, useRef, useState, type ComponentType } from "react";
import { CheckSquare, MoreHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useIsMobile } from "@/hooks/use-mobile";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import type { BulkSelection } from "./useBulkSelection";

// One selection at a time per screen: when a second list starts a selection
// (e.g. people and their pending invitations on the same tab), the first one
// is cleared so two pinned bars never sit on top of each other.
const activeBars = new Map<symbol, () => void>();

/**
 * The bar that appears once rows are selected: "N selected", select all /
 * clear, and the actions. It is pinned to the bottom of the screen (above
 * the phone tab bar, beside the desktop sidebar) while rows are selected, and
 * leaves a spacer of its own height where it is placed so the last rows can
 * still be scrolled into view. Escape inside the bar clears the selection.
 */
export interface BulkAction {
  key: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  onClick: () => void;
  variant?: "default" | "outline" | "destructive";
  /** Stays in the bar on phones; the rest go in "More". Default: the first two actions. */
  primary?: boolean;
  testId?: string;
}

export function BulkActionBar({
  selection,
  actions,
  className,
  label,
}: {
  selection: BulkSelection;
  actions: BulkAction[];
  className?: string;
  /** Accessible name of the bar, e.g. "Bulk actions for students". */
  label?: string;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const [height, setHeight] = useState(0);
  const shown = selection.count > 0;
  const clearRef = useRef(selection.clear);
  clearRef.current = selection.clear;
  useEffect(() => {
    if (!shown) return;
    const me = Symbol("bulk-bar");
    for (const [key, clear] of activeBars) if (key !== me) clear();
    activeBars.set(me, () => clearRef.current());
    return () => {
      activeBars.delete(me);
    };
  }, [shown]);
  useEffect(() => {
    const el = barRef.current;
    if (!shown || !el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight));
    ro.observe(el);
    setHeight(el.offsetHeight);
    return () => ro.disconnect();
  }, [shown]);
  if (!shown) return null;
  const flagged = actions.some((a) => a.primary);
  const phonePrimary = flagged ? actions.filter((a) => a.primary).slice(0, 2) : actions.slice(0, 2);
  const phoneMore = actions.filter((a) => !phonePrimary.includes(a));
  return (
    <>
      <div aria-hidden="true" className={cn("print:hidden", className)} style={{ height: height + 16 }} />
      <div
        className={cn(
          "pointer-events-none fixed inset-x-0 z-40 px-3 print:hidden md:left-64 md:px-8",
          "bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] md:bottom-5"
        )}
      >
        <div
          ref={barRef}
          role="region"
          aria-label={label ?? t("bulk.bar.region")}
          data-testid="bulk-bar"
          onKeyDown={(e) => {
            // React bubbles keys from the portaled "More" menu up to here; Escape
            // there only closes the menu.
            if (e.key === "Escape" && e.currentTarget.contains(e.target as Node)) {
              e.stopPropagation();
              selection.clear();
            }
          }}
          className="pointer-events-auto mx-auto flex max-w-5xl flex-nowrap md:flex-wrap items-center gap-x-2 gap-y-1.5 rounded-2xl border border-foreground/15 bg-card/95 px-3 py-2 shadow-[0_12px_40px_-12px_hsl(224_32%_12%/0.35)] backdrop-blur supports-[backdrop-filter]:bg-card/90 sm:px-4"
        >
          {isMobile ? (
            // Phones: one row. The count, the two main actions, and "More"
            // with the other actions plus select all / clear.
            <>
              {/* A compact count pill; the full "N selected" is its accessible text. */}
              <p
                className="flex h-8 min-w-8 shrink-0 items-center justify-center rounded-full bg-primary px-2 text-sm font-semibold tabular-nums text-primary-foreground"
                aria-live="polite"
                data-testid="bulk-count"
              >
                <span aria-hidden="true">{selection.count}</span>
                <span className="sr-only">{t("bulk.bar.selected", { count: selection.count })}</span>
              </p>
              <div className="ml-auto flex min-w-0 flex-nowrap items-center justify-end gap-1.5">
                {phonePrimary.map((a) => (
                  <Button
                    key={a.key}
                    size="sm"
                    variant={a.variant ?? "outline"}
                    className="h-10 min-w-0 shrink rounded-full px-2.5 text-xs"
                    onClick={a.onClick}
                    data-testid={a.testId}
                  >
                    <span className="truncate">{a.label}</span>
                  </Button>
                ))}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="icon" variant="outline" className="h-10 w-10 shrink-0 rounded-full" aria-label={t("bulk.bar.more")} data-testid="bulk-more">
                      <MoreHorizontal className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" side="top" className="w-60">
                    {phoneMore.map((a) => (
                      <DropdownMenuItem
                        key={a.key}
                        onSelect={a.onClick}
                        className={cn("h-11 gap-2", a.variant === "destructive" && "text-destructive focus:text-destructive")}
                        data-testid={a.testId}
                      >
                        <a.icon className="h-4 w-4" /> {a.label}
                      </DropdownMenuItem>
                    ))}
                    {phoneMore.length > 0 && <DropdownMenuSeparator />}
                    {!selection.allSelected && (
                      <DropdownMenuItem onSelect={selection.selectAll} className="h-11 gap-2" data-testid="bulk-select-all">
                        <CheckSquare className="h-4 w-4" /> {t("bulk.bar.selectAll", { count: selection.total })}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={selection.clear} className="h-11 gap-2" data-testid="bulk-clear">
                      <X className="h-4 w-4" /> {t("bulk.bar.clear")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </>
          ) : (
            <>
            <div className="flex min-w-0 items-center gap-1">
              <p className="whitespace-nowrap text-sm font-semibold text-foreground" aria-live="polite" data-testid="bulk-count">
                {t("bulk.bar.selected", { count: selection.count })}
              </p>
              {!selection.allSelected && (
                <Button type="button" variant="link" size="sm" className="h-10 px-1.5 md:h-8" onClick={selection.selectAll} data-testid="bulk-select-all">
                  {t("bulk.bar.selectAll", { count: selection.total })}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-10 w-10 shrink-0 rounded-full md:h-8 md:w-8"
                onClick={selection.clear}
                aria-label={t("bulk.bar.clear")}
                title={t("bulk.bar.clear")}
                data-testid="bulk-clear"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="flex flex-1 flex-wrap items-center justify-end gap-1.5">
              {actions.map((a) => (
                <ActionButton key={a.key} action={a} />
              ))}
            </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}

function ActionButton({ action: a }: { action: BulkAction }) {
  return (
    <Button
      size="sm"
      variant={a.variant ?? "outline"}
      className="h-10 rounded-full px-3 md:h-8"
      onClick={a.onClick}
      data-testid={a.testId}
    >
      <a.icon className="mr-1.5 h-4 w-4" />
      {a.label}
    </Button>
  );
}

/** Header checkbox: selects / clears every row shown. */
export function BulkHeaderCheckbox({ selection, label, className }: { selection: BulkSelection; label?: string; className?: string }) {
  return (
    <Checkbox
      className={cn("h-5 w-5 md:h-4 md:w-4", className)}
      aria-label={label ?? t("bulk.bar.selectAllShown")}
      checked={selection.headerState}
      onCheckedChange={() => selection.toggleAll()}
      data-testid="bulk-select-all-checkbox"
    />
  );
}

/** One row's checkbox; big enough to tap on phones. */
export function BulkRowCheckbox({ selection, id, name, className }: { selection: BulkSelection; id: string; name: string; className?: string }) {
  return (
    <Checkbox
      className={cn("h-5 w-5 md:h-4 md:w-4", className)}
      aria-label={t("bulk.bar.selectRow", { name })}
      checked={selection.isSelected(id)}
      onCheckedChange={() => selection.toggle(id)}
      onClick={(e) => e.stopPropagation()}
      data-testid="bulk-row-checkbox"
    />
  );
}
