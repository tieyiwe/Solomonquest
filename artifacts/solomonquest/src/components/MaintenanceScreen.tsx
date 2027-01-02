import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "wouter";
import { Construction, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { isSignInPage } from "@/lib/idleLock";
import { loadPlatformStatus, usePlatformView } from "@/lib/platformStatus";
import { t } from "@/i18n";

/**
 * Maintenance mode (lib/platformStatus.ts): covers the page while the platform
 * is closed and goes away by itself; the page under it is left as it was.
 * Super admins aren't shut out (their console says that it is on).
 */
export function MaintenanceScreen() {
  const { closed } = usePlatformView();
  useLocation(); // looks again when the page changes
  return closed && !isSignInPage() ? <Closed /> : null;
}

function Closed() {
  const { status } = usePlatformView();
  const { session, signOut } = useAuth();
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Outside the page's own dialogs, like the lock screen: an open one would
  // see a click elsewhere and close, with the form in it.
  const [host] = useState(() => {
    const outer = document.createElement("div");
    const inner = document.createElement("div");
    outer.appendChild(inner);
    for (const ev of ["pointerdown", "mousedown", "touchstart", "click", "focusin", "focusout", "keydown", "keyup", "wheel", "touchmove"]) outer.addEventListener(ev, (e) => e.stopPropagation());
    return { outer, inner };
  });
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    document.body.appendChild(host.outer);
    const el = dialog.current;
    el?.showModal();
    heading.current?.focus();
    const reopen = () => el?.isConnected && !el.open && el.showModal();
    el?.addEventListener("close", reopen);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      el?.removeEventListener("close", reopen);
      el?.close();
      host.outer.remove();
      window.setTimeout(() => {
        if (before?.isConnected && (!document.activeElement || document.activeElement === document.body)) before.focus({ preventScroll: true });
      }, 50);
    };
  }, [host]);

  const look = async () => {
    setBusy(true);
    await loadPlatformStatus(true);
    setBusy(false);
  };
  const m = status.maintenance;
  return createPortal(
    <dialog
      ref={dialog}
      aria-labelledby="maintenance-title"
      aria-describedby="maintenance-text"
      data-testid="maintenance-screen"
      onCancel={(e) => e.preventDefault()}
      className="pointer-events-auto fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-y-auto border-0 bg-background p-0 text-foreground"
    >
      <div className="flex min-h-full items-center justify-center px-5 py-8">
        <div className="w-full max-w-md space-y-5 text-center">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Construction className="h-6 w-6" aria-hidden="true" />
          </span>
          <h1 id="maintenance-title" ref={heading} tabIndex={-1} className="font-serif text-3xl font-semibold outline-none">{t("platform.maintenance.title")}</h1>
          <div id="maintenance-text" className="space-y-3">
            <p className="text-base">{t("platform.maintenance.body")}</p>
            {m?.message && <p className="whitespace-pre-line break-words rounded-xl border border-border bg-card p-4 text-left text-sm" data-testid="maintenance-message">{m.message}</p>}
            <p className="text-sm text-muted-foreground">{t("platform.maintenance.kept")}</p>
          </div>
          <div className="flex flex-col items-center gap-1">
            <Button type="button" className="h-12 w-full text-base" disabled={busy} onClick={() => void look()}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {t("platform.maintenance.again")}
            </Button>
            {session ? (
              <Button type="button" variant="ghost" className="h-auto min-h-11 whitespace-normal" onClick={() => void signOut()}>{t("platform.maintenance.signOut")}</Button>
            ) : (
              <Link href="/auth/login" className="inline-flex min-h-11 items-center px-3 text-sm underline">{t("platform.maintenance.team")}</Link>
            )}
            {status.supportEmail && (
              <p className="text-sm text-muted-foreground">
                {t("platform.maintenance.help")}{" "}
                <a href={`mailto:${status.supportEmail}`} className="break-all underline">{status.supportEmail}</a>
              </p>
            )}
          </div>
        </div>
      </div>
    </dialog>,
    host.inner,
  );
}
