import { useEffect, useState } from "react";
import { Eye, X } from "lucide-react";
import { getImpersonationTarget, returnToOrigin, takeViewEnded, viewStartedElsewhere, type ImpersonationTarget } from "@/lib/impersonation";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { refusedLinkFor } from "@/lib/supabase";
import { t } from "@/i18n";
import { tRich } from "@/components/common/RichText";
import { roleLabel } from "@/lib/roleHome";


export function ImpersonationBanner() {
  const { session } = useAuth();
  const sessionUserId = session?.user?.id ?? null;
  const [own, setOwn] = useState<ImpersonationTarget | null>(null);
  const [elsewhere, setElsewhere] = useState<ImpersonationTarget | null>(null);
  const [returning, setReturning] = useState(false);

  // This tab's own view, or one started in another tab of this browser (the
  // session is shared: this tab is then that person too, and used to look
  // like an ordinary sign-in of theirs).
  useEffect(() => {
    const read = () => {
      setOwn(getImpersonationTarget());
      setElsewhere(viewStartedElsewhere(sessionUserId));
    };
    read();
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, [sessionUserId]);

  // Said once the app has started (a notice given while it starts is lost: the
  // Toaster isn't listening yet): it came back by itself because the server
  // ended the view, or a link for another account was opened.
  useEffect(() => {
    const ended = takeViewEnded();
    if (!ended && refusedLinkFor === null) return;
    setTimeout(() => {
      if (ended) toast.info(t("layout.impersonation.ended"), { duration: 10000 });
      if (refusedLinkFor !== null) toast.info(t("layout.linkForAnother", { email: refusedLinkFor || "?" }), { duration: 15000 });
    }, 500);
  }, []);

  const target = own ?? elsewhere;
  if (!target) return null;

  return (
    <>
      {/* Several dashboard layouts (StudentLayout, TeacherLayout, ...) are
          `h-screen` with their own internal `sticky top-0` header, which can
          bury a merely-sticky banner mounted above them in the DOM — sticky
          elements stack in document order, so a later sticky header can end
          up covering an earlier one at the same scroll position. Pinning
          this to the viewport with `fixed` + a very high z-index guarantees
          it's always visible regardless of how any given layout scrolls. */}
      <div data-testid="view-as-banner" className="fixed top-0 inset-x-0 z-[9999] flex flex-wrap items-center justify-center gap-x-3 gap-y-0.5 bg-warning text-warning-foreground px-4 py-2 text-sm font-medium shadow-md">
        <Eye className="w-4 h-4 shrink-0" />
        <span>
          {tRich("layout.impersonation.viewingAs", { name: <strong>{target.name}</strong> }, { role: roleLabel(target.role) })}
        </span>
        {own ? (
          <button
            onClick={async () => {
              setReturning(true);
              try {
                await returnToOrigin();
              } catch (e) {
                toast.error(e instanceof Error && e.message ? e.message : t("layout.impersonation.returnFailed"));
              } finally {
                setReturning(false);
              }
            }}
            disabled={returning}
            data-testid="view-as-return"
            className="ml-2 inline-flex items-center gap-1 bg-warning/10 hover:bg-warning/20 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors disabled:opacity-60"
          >
            <X className="w-3.5 h-3.5" />
            {returning ? t("layout.impersonation.returning") : t("layout.impersonation.return")}
          </button>
        ) : (
          <span className="text-xs font-normal" data-testid="view-as-other-tab">{t("layout.impersonation.otherTab")}</span>
        )}
      </div>
      {/* Reserves the space the fixed banner above now occupies so it
          doesn't overlap the very top of whatever layout renders next
          (e.g. covering a dashboard's own sticky header/logo). */}
      <div className="h-10" aria-hidden="true" />
    </>
  );
}
