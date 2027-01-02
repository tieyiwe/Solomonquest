import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "wouter";
import { Loader2, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { IDLE_WARNING_EVENT, useAuth } from "@/contexts/AuthContext";
import { isSignInPage, type LockNote } from "@/lib/idleLock";
import { supabase } from "@/lib/supabase";
import { authErrorMessage } from "@/pages/auth/authErrors";
import { t } from "@/i18n";

/** "j•••@x.test": enough for the person to know it is theirs, not for the next one to read it. */
const masked = (email: string) => email.replace(/^(.)[^@]*/, "$1•••");

/**
 * After a while without use: the password again (lib/idleLock.ts). And, in the
 * minute before, a notice; any touch or key makes it go away.
 */
export function LockScreen() {
  const { lock, signOut } = useAuth();
  useLocation(); // looks again when the page changes
  if (lock && !isSignInPage()) {
    return <Locked lock={lock} onLeave={(reset) => void signOut(reset ? "/auth/login?reset=1" : undefined)} />;
  }
  return lock ? null : <Warning />;
}

function Warning() {
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    const on = (e: Event) => setLeft((e as CustomEvent<number | null>).detail);
    window.addEventListener(IDLE_WARNING_EVENT, on);
    return () => window.removeEventListener(IDLE_WARNING_EVENT, on);
  }, []);
  if (left === null) return null;
  return createPortal(
    <div data-testid="idle-warning" className="pointer-events-none fixed inset-x-0 top-0 z-[110] flex justify-center p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
      <div className="pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-xl border border-border bg-card p-3 text-card-foreground shadow-lg">
        <Lock className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        {/* Said once by screen readers, not at every second. */}
        <p className="min-w-0 flex-1 text-sm">
          <span className="sr-only" role="alert">{t("auth.lock.soon")}</span>
          <span aria-hidden="true">{t("auth.lock.warning", { count: left })}</span>
        </p>
        <Button size="sm" className="shrink-0" onClick={() => setLeft(null)}>{t("auth.lock.stay")}</Button>
      </div>
    </div>,
    document.body,
  );
}

function Locked({ lock, onLeave }: { lock: LockNote; onLeave: (reset: boolean) => void }) {
  // Outside the page's own dialogs: an open one closes itself when it sees a
  // click elsewhere, and the form in it would be lost. Nothing done here
  // reaches the page (React listens on the inner box, the outer one stops it).
  const [host] = useState(() => {
    const outer = document.createElement("div");
    outer.setAttribute("data-lock-host", "");
    const inner = document.createElement("div");
    outer.appendChild(inner);
    for (const ev of ["pointerdown", "mousedown", "touchstart", "click", "focusin", "focusout", "keydown", "keyup", "wheel", "touchmove"]) outer.addEventListener(ev, (e) => e.stopPropagation());
    return { outer, inner };
  });
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    document.body.appendChild(host.outer);
    document.documentElement.setAttribute("data-locked", "");
    const el = dialog.current;
    // The browser's own modal: everything else can be neither clicked nor reached with Tab.
    el?.showModal();
    field.current?.focus();
    const reopen = () => el?.isConnected && !el.open && el.showModal();
    el?.addEventListener("close", reopen);
    // Escape would close a dialog of the page under the lock.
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
      document.documentElement.removeAttribute("data-locked");
      // Back to where they were typing, once the page can be seen again.
      window.setTimeout(() => {
        if (before?.isConnected && (!document.activeElement || document.activeElement === document.body)) before.focus({ preventScroll: true });
      }, 50);
    };
  }, [host]);

  const unlock = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!password) {
      setError(t("auth.lock.enter"));
      field.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { error: refused } = await supabase.auth.signInWithPassword({ email: lock.email, password });
      if (refused) throw refused;
      // AuthContext hears the new sign-in and takes this screen away.
    } catch (err) {
      const wrong = err instanceof Error && /^invalid login credentials$/i.test(err.message.trim());
      setError(wrong ? t("auth.lock.wrong") : authErrorMessage(err, t("auth.login.failed")));
      setPassword("");
      setBusy(false);
      field.current?.focus();
    }
  };

  return createPortal(
    <dialog
      ref={dialog}
      aria-labelledby="lock-title"
      aria-describedby="lock-why"
      data-testid="lock-screen"
      onCancel={(e) => e.preventDefault()}
      className="pointer-events-auto fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-y-auto border-0 bg-background p-0 text-foreground"
    >
      <div className="flex min-h-full items-center justify-center px-5 py-8">
        <form onSubmit={(e) => void unlock(e)} className="w-full max-w-sm space-y-5" noValidate>
          <div className="space-y-2 text-center">
            <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
              <Lock className="h-6 w-6" aria-hidden="true" />
            </span>
            <h1 id="lock-title" className="font-serif text-3xl font-semibold">
              {lock.name ? t("auth.lock.titleName", { name: lock.name }) : t("auth.lock.title")}
            </h1>
            <p id="lock-why" className="text-sm text-muted-foreground">{t("auth.lock.why")}</p>
          </div>
          <div className="space-y-2">
            {/* For password managers: whose password this is. */}
            <input type="email" name="email" autoComplete="username" value={lock.email} readOnly hidden />
            <Label htmlFor="lock-password">{t("auth.lock.passwordFor", { email: masked(lock.email) })}</Label>
            <Input
              ref={field}
              id="lock-password"
              name="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={!!error}
              aria-describedby={error ? "lock-error" : undefined}
              className="h-12 text-base"
            />
            {error && <p id="lock-error" role="alert" className="text-sm text-destructive">{error}</p>}
          </div>
          <Button type="submit" disabled={busy} className="h-12 w-full text-base">
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {t("auth.lock.unlock")}
          </Button>
          <div className="flex flex-col items-center gap-1">
            <Button type="button" variant="ghost" className="h-auto min-h-11 whitespace-normal" onClick={() => onLeave(true)}>{t("auth.login.forgot")}</Button>
            <Button type="button" variant="ghost" className="h-auto min-h-11 whitespace-normal" onClick={() => onLeave(false)}>{t("auth.lock.notYou")}</Button>
            <p className="text-center text-xs text-muted-foreground">{t("auth.lock.leaveNote")}</p>
          </div>
        </form>
      </div>
    </dialog>,
    host.inner,
  );
}
