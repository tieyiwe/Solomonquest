import { useEffect, useState } from "react";
import { Laptop } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

/** Phones and small tablets in portrait: the same breakpoint as the bottom tab bar. */
const SMALL_SCREEN = "(max-width: 767px)";
const STORAGE_PREFIX = "sq_desktop_hint:";

function readDismissed(id: string): boolean {
  try {
    return localStorage.getItem(STORAGE_PREFIX + id) === "1";
  } catch {
    return false;
  }
}

function useSmallScreen(): boolean {
  const [small, setSmall] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(SMALL_SCREEN).matches : false,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(SMALL_SCREEN);
    const onChange = () => setSmall(mql.matches);
    onChange();
    mql.addEventListener?.("change", onChange);
    return () => mql.removeEventListener?.("change", onChange);
  }, []);
  return small;
}

/**
 * A quiet, dismissible note that a task is easier on a laptop — shown only on
 * phone-sized screens and only where it genuinely helps (long timed quizzes,
 * long written answers). It never blocks anything: "Continue on phone" hides
 * it for that item from then on (remembered on this device).
 */
export function DesktopSuggestion({ id, reason, className }: { id: string; reason: string; className?: string }) {
  const small = useSmallScreen();
  const [dismissed, setDismissed] = useState(() => readDismissed(id));

  useEffect(() => setDismissed(readDismissed(id)), [id]);

  if (!small || dismissed) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(STORAGE_PREFIX + id, "1");
    } catch {
      /* storage unavailable: hidden for this visit only */
    }
  };

  return (
    <aside
      role="note"
      aria-label={t("student.desktopHint.title")}
      data-testid="desktop-suggestion"
      className={cn("flex items-start gap-3 rounded-xl border border-gold/40 bg-gold/10 p-3 text-left", className)}
    >
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gold/20 text-foreground" aria-hidden="true">
        <Laptop className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-foreground">{t("student.desktopHint.title")}</p>
        <p className="mt-0.5 text-sm text-muted-foreground">{reason}</p>
        <Button type="button" variant="outline" size="sm" className="mt-2 bg-card" onClick={dismiss}>
          {t("student.desktopHint.continueOnPhone")}
        </Button>
      </div>
    </aside>
  );
}
