import { useEffect, useRef, useState } from "react";
import { Eye, LifeBuoy, LogOut } from "lucide-react";
import { exitViewOnly, getViewState, type ViewState } from "@/lib/viewOnly";
import { useAuth } from "@/contexts/AuthContext";
import { AssistLive } from "@/components/assist/AssistLive";
import { t } from "@/i18n";
import { tRich } from "@/components/common/RichText";
import { formatTime } from "@/i18n/format";

/**
 * "Viewing <school> — read only" (or "Assisting <school>: your changes are
 * real", in the warning colour) with Exit, on every page of a tab that views
 * a school from the platform console (lib/viewOnly.ts). Fixed to the top like
 * the View-as banner, with a spacer so it never covers a layout's own header.
 */
export function ViewOnlyBanner() {
  const [view, setView] = useState<ViewState | null>(() => getViewState());
  const [leaving, setLeaving] = useState(false);
  const { user } = useAuth();
  // The spacer is as tall as the banner really is (a long school name or
  // language wraps on a phone, and used to cover the page's own header).
  const bar = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(44);
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const measure = () => setHeight(Math.ceil(el.getBoundingClientRect().height));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [view]);

  // The API's view of the session wins (school renamed, archived meanwhile).
  const assisting = view?.assist === true;
  const live = assisting ? user?.assist : user?.viewOnly;
  const name = live?.schoolName || view?.schoolName || "";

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
  const archived = live?.archived ?? view.archived;
  const suspended = live?.suspended ?? view.suspended;

  return (
    <>
      <div
        ref={bar}
        role="status"
        data-testid={assisting ? "assist-banner" : "view-only-banner"}
        className={`fixed top-0 inset-x-0 z-[9999] flex items-center justify-between gap-x-3 px-4 py-2 sm:justify-center text-sm font-medium shadow-md ${assisting ? "bg-amber-300 text-amber-950" : "bg-primary text-primary-foreground"}`}
      >
        {assisting ? <LifeBuoy className="hidden h-4 w-4 shrink-0 sm:block" aria-hidden="true" /> : <Eye className="hidden h-4 w-4 shrink-0 sm:block" aria-hidden="true" />}
        <span className="min-w-0 sm:text-center">
          {tRich(assisting ? "superAdmin.assist.banner" : "superAdmin.viewOnly.banner", { school: <strong className="break-words">{name}</strong> })}
          {archived ? <span className="ml-1 opacity-90">· {t("superAdmin.viewOnly.archived")}</span> : suspended ? <span className="ml-1 opacity-90">· {t("superAdmin.viewOnly.suspended")}</span> : null}
          {until ? <span className="hidden sm:inline ml-1 opacity-90">· {t("superAdmin.viewOnly.until", { time: until })}</span> : null}
        </span>
        {assisting ? <AssistLive /> : null}
        <button
          type="button"
          data-testid="view-only-exit"
          onClick={async () => {
            setLeaving(true);
            await exitViewOnly();
          }}
          disabled={leaving}
          className={`inline-flex shrink-0 items-center gap-1 max-sm:min-h-10 ${assisting ? "bg-amber-950 text-amber-50 hover:bg-amber-900" : "bg-primary-foreground/15 hover:bg-primary-foreground/25"} rounded-md px-2.5 py-1 text-xs font-semibold transition-colors disabled:opacity-60`}
        >
          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          {leaving ? t("superAdmin.viewOnly.exiting") : t("superAdmin.viewOnly.exit")}
        </button>
      </div>
      <div style={{ height }} aria-hidden="true" />
    </>
  );
}
