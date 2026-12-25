import { useEffect } from "react";
import { ArrowLeft } from "lucide-react";
import { useLocation } from "wouter";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

/*
 * In-app "back" for the top bar, so nobody needs the browser's back button.
 * Goes to the previous page inside SolomonQuest when there is one; when the
 * page was opened directly (a link in an email, a bookmark, a reload), it
 * goes up to the parent page instead (and never leaves the platform).
 */

const DEPTH_KEY = "sq_nav_depth";
let lastPath: string | null = null;

function readDepth(): number {
  try {
    return Number(sessionStorage.getItem(DEPTH_KEY) ?? "0") || 0;
  } catch {
    return 0;
  }
}
function writeDepth(n: number) {
  try {
    sessionStorage.setItem(DEPTH_KEY, String(Math.max(0, n)));
  } catch {
    /* storage blocked: fall back to "up to the parent page" */
  }
}

/** Parent of a path, never above the role's home ("/dashboard/admin"). */
export function parentPath(path: string, home: string): string {
  const clean = path.split(/[?#]/)[0].replace(/\/+$/, "");
  // A procedure opened directly goes up to the SOP hub, not the dashboard.
  if (clean.startsWith("/sops/")) return "/sops";
  if (!clean.startsWith(home + "/")) return home;
  const parts = clean.split("/");
  parts.pop();
  const up = parts.join("/");
  return up.length >= home.length ? up : home;
}

export function HeaderBack({ home, className }: { home: string; className?: string }) {
  const [location, setLocation] = useLocation();

  // Count in-app navigations this tab, so "back" only uses browser history
  // when the previous entry is a page of ours.
  useEffect(() => {
    if (lastPath !== null && lastPath !== location) writeDepth(readDepth() + 1);
    lastPath = location;
  }, [location]);

  const atHome = location.replace(/\/+$/, "") === home;
  if (atHome) return null;

  const goBack = () => {
    const depth = readDepth();
    if (depth > 0 && window.history.length > 1) {
      writeDepth(depth - 2); // the pop below counts as one more navigation
      window.history.back();
    } else {
      setLocation(parentPath(location, home));
    }
  };

  return (
    <button
      type="button"
      onClick={goBack}
      aria-label={t("common.back")}
      title={t("common.back")}
      data-testid="header-back"
      className={cn(
        "group inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring print:hidden",
        className,
      )}
    >
      <ArrowLeft className="h-5 w-5 transition-transform duration-200 group-hover:-translate-x-0.5 motion-reduce:transition-none" aria-hidden="true" />
      <span className="hidden sm:inline">{t("common.back")}</span>
    </button>
  );
}
