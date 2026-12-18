import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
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
export function BulkActionBar({
  selection,
  children,
  className,
  label,
}: {
  selection: BulkSelection;
  children: ReactNode;
  className?: string;
  /** Accessible name of the bar, e.g. "Bulk actions for students". */
  label?: string;
}) {
  const barRef = useRef<HTMLDivElement>(null);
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
            if (e.key === "Escape") {
              e.stopPropagation();
              selection.clear();
            }
          }}
          className="pointer-events-auto mx-auto flex max-w-5xl flex-wrap items-center gap-x-2 gap-y-1.5 rounded-2xl border border-foreground/15 bg-card/95 px-3 py-2 shadow-[0_12px_40px_-12px_hsl(224_32%_12%/0.35)] backdrop-blur supports-[backdrop-filter]:bg-card/90 sm:px-4"
        >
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
          <div className="flex flex-1 flex-wrap items-center justify-start gap-1.5 sm:justify-end [&_button]:h-10 [&_button]:px-3 md:[&_button]:h-8">{children}</div>
        </div>
      </div>
    </>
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
