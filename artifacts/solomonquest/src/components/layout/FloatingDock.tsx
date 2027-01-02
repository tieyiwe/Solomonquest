import { isHelping } from "@/lib/helpSession";
import { useCallback, useEffect, useRef, useState } from "react";
import { useMyFeatures } from "@/lib/roleFeatures";
import { ChevronRight } from "lucide-react";
import { AgentWidget } from "@/components/agent/AgentWidget";
import { NotesWidget } from "@/components/notes/NotesWidget";
import { useAuth } from "@/contexts/AuthContext";
import { useDockPanelSync } from "@/components/layout/dockEvents";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

function useHasAssistant() {
  const { user } = useAuth();
  const { ai_assistant } = useMyFeatures();
  return ai_assistant && (user?.role === "admin" || user?.role === "super_admin" || user?.role === "teacher" || user?.role === "staff");
}

/**
 * Notes and the assistant ("Sol") in the top bar on tablets and computers,
 * next to search and notifications, so they never sit on top of the page.
 * Their panels open just under the top bar.
 */
export function HeaderDock({ className }: { className?: string }) {
  // A person's notes and assistant are not a helper's.
  return isHelping() ? null : <OwnHeaderDock className={className} />;
}

function OwnHeaderDock({ className }: { className?: string }) {
  const hasAssistant = useHasAssistant();
  const { notes: hasNotes } = useMyFeatures();
  if (!hasAssistant && !hasNotes) return null;
  return (
    <div
      role="toolbar"
      aria-label={t("layout.dock.label")}
      data-testid="header-dock"
      className={cn("hidden md:flex items-center gap-0.5 rounded-full border border-border bg-card/80 p-0.5 print:hidden", className)}
    >
      {hasNotes && <NotesWidget variant="header" />}
      {hasAssistant && <AgentWidget variant="header" />}
    </div>
  );
}

/**
 * Phones: a slim tab in the right-hand page gutter, just above the tab bar
 * (safe-area aware). It covers nothing; tapping it slides out Notes and Sol,
 * which open as bottom sheets. Tapping elsewhere tucks it back in.
 * (On tablets and computers the same buttons live in the top bar: HeaderDock.)
 */
export function FloatingDock({ bottomNav = true }: { bottomNav?: boolean } = {}) {
  return isHelping() ? null : <OwnFloatingDock bottomNav={bottomNav} />;
}

function OwnFloatingDock({ bottomNav }: { bottomNav: boolean }) {
  const hasAssistant = useHasAssistant();
  const { notes: hasNotes } = useMyFeatures();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // A panel opening (a bottom sheet on a phone) tucks the dock back in.
  const tuck = useCallback(() => setOpen(false), []);
  useDockPanelSync("dock", tuck);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!hasAssistant && !hasNotes) return null;

  const bottom = bottomNav
    ? "bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))]"
    : "bottom-[calc(1.25rem+env(safe-area-inset-bottom,0px))]";

  return (
    <div ref={ref} className={cn("sq-dock md:hidden fixed right-0 z-40 flex items-center print:hidden", bottom)}>
      {/* The tab: 12px wide, inside the page's 16px gutter, with a larger touch area. */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={t("layout.dock.show")}
        title={t("layout.dock.show")}
        data-testid="dock-tab"
        className={cn(
          "relative flex h-14 w-3 items-center justify-center rounded-l-lg bg-gold text-gold-foreground shadow-md transition-opacity duration-200 motion-reduce:transition-none",
          "after:absolute after:-left-7 after:-inset-y-2 after:right-0 after:content-['']",
          open && "opacity-0 pointer-events-none",
        )}
      >
        <span aria-hidden="true" className="flex flex-col gap-1">
          <span className="block h-1 w-1 rounded-full bg-gold-foreground/70" />
          <span className="block h-1 w-1 rounded-full bg-gold-foreground/70" />
        </span>
      </button>
      <div
        role="toolbar"
        aria-label={t("layout.dock.label")}
        data-testid="floating-dock"
        inert={!open ? true : undefined}
        className={cn(
          "absolute right-2 flex items-center gap-1 rounded-full border border-border bg-card p-1 shadow-[0_14px_36px_-14px_hsl(224_32%_12%/0.5)] transition-[transform,opacity] duration-300 ease-out motion-reduce:transition-none dark:shadow-[0_18px_40px_-18px_rgba(0,0,0,0.9)]",
          open ? "translate-x-0 opacity-100" : "translate-x-[calc(100%+1rem)] opacity-0 pointer-events-none",
        )}
      >
        {hasNotes && <NotesWidget variant="dock" />}
        {hasAssistant && <AgentWidget variant="dock" />}
        <span aria-hidden="true" className="mx-0.5 h-6 w-px bg-border" />
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label={t("layout.dock.hide")}
          className="flex h-10 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
