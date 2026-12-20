import { useEffect, useState } from "react";
import { Eye, LogOut } from "lucide-react";
import { exitViewOnly, getViewState, type ViewState } from "@/lib/viewOnly";
import { useAuth } from "@/contexts/AuthContext";
import { t } from "@/i18n";
import { tRich } from "@/components/common/RichText";
import { formatTime } from "@/i18n/format";

/**
 * "Viewing <school> — read only" with Exit, on every page of a tab that views
 * a school from the platform console (lib/viewOnly.ts). Fixed to the top like
 * the View-as banner, with a spacer so it never covers a layout's own header.
 */
export function ViewOnlyBanner() {
  const [view, setView] = useState<ViewState | null>(() => getViewState());
  const [leaving, setLeaving] = useState(false);
  const { user } = useAuth();

  // The API's view of the session wins (school renamed, archived meanwhile).
  const name = user?.viewOnly?.schoolName || view?.schoolName || "";

  useEffect(() => {
    if (!view?.expiresAt) return;
    const ms = Date.parse(view.expiresAt) - Date.now();
    if (!Number.isFinite(ms)) return;
    // At the end of the session, leave on our own rather than wait for a refusal.
    const timer = setTimeout(() => {
      setView(null);
      void exitViewOnly();
    }, Math.max(0, Math.min(ms, 2 ** 31 - 1)));
    return () => clearTimeout(timer);
  }, [view?.expiresAt]);

  if (!view) return null;

  const until = view.expiresAt ? formatTime(view.expiresAt) : null;
  const archived = user?.viewOnly?.archived ?? view.archived;
  const suspended = user?.viewOnly?.suspended ?? view.suspended;

  return (
    <>
      <div
        role="status"
        data-testid="view-only-banner"
        className="fixed top-0 inset-x-0 z-[9999] flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-primary text-primary-foreground px-4 py-2 text-sm font-medium shadow-md"
      >
        <Eye className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 text-center">
          {tRich("superAdmin.viewOnly.banner", { school: <strong className="break-words">{name}</strong> })}
          {archived ? <span className="ml-1 opacity-90">· {t("superAdmin.viewOnly.archived")}</span> : suspended ? <span className="ml-1 opacity-90">· {t("superAdmin.viewOnly.suspended")}</span> : null}
          {until ? <span className="hidden sm:inline ml-1 opacity-90">· {t("superAdmin.viewOnly.until", { time: until })}</span> : null}
        </span>
        <button
          type="button"
          data-testid="view-only-exit"
          onClick={async () => {
            setLeaving(true);
            await exitViewOnly();
          }}
          disabled={leaving}
          className="inline-flex items-center gap-1 rounded-md bg-primary-foreground/15 hover:bg-primary-foreground/25 px-2.5 py-1 text-xs font-semibold transition-colors disabled:opacity-60"
        >
          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          {leaving ? t("superAdmin.viewOnly.exiting") : t("superAdmin.viewOnly.exit")}
        </button>
      </div>
      <div className="h-16 sm:h-10" aria-hidden="true" />
    </>
  );
}
