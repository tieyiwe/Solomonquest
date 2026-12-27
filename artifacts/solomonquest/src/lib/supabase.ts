import { createClient } from "@supabase/supabase-js";
import { claimsOf, readLock } from "./idleLock";
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string;
/**
 * Opened from a password set-up / reset link (#access_token=...&type=recovery).
 * Read before the client starts: it removes that fragment from the URL and
 * announces PASSWORD_RECOVERY only once, usually before the (lazy-loaded)
 * reset page is listening, which then wrongly showed "This link has expired".
 */
export const openedFromRecoveryLink =
  typeof window !== "undefined" && /(^#|&)type=recovery(&|$)/.test(window.location.hash) && /(^#|&)access_token=/.test(window.location.hash);

/** Set when a link for another account was opened while someone is signed in: whose it was ("" when it doesn't say). */
export let refusedLinkFor: string | null = null;

/**
 * A link can carry a whole sign-in (#access_token=...), as the ones in our
 * e-mails do. Anyone can write one with a sign-in of their OWN account and
 * send it: whoever opened it was moved into that account without a word, and
 * went on to type marks, files or payment details into a stranger's account.
 * So a link never takes the place of someone else who is signed in here (or
 * whose screen is locked). The page for a new password is the exception: it
 * says what it is for, and a family shares computers.
 */
(function refuseAnothersLink() {
  if (typeof window === "undefined" || window.location.pathname.startsWith("/auth/reset-password")) return;
  const token = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("access_token");
  if (!token) return;
  let here: string | undefined;
  try {
    const stored = JSON.parse(localStorage.getItem(`sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`) ?? "null") as { access_token?: string; user?: { id?: string } } | null;
    here = readLock()?.userId ?? stored?.user?.id ?? claimsOf(stored?.access_token).sub;
  } catch {
    return; // storage unavailable: nobody is signed in here
  }
  const link = claimsOf(token);
  if (!here || link.sub === here) return;
  refusedLinkFor = link.email ?? "";
  // Before the client below reads it.
  window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
})();

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
