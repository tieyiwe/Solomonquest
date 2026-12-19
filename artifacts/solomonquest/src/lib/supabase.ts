import { createClient } from "@supabase/supabase-js";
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
export const supabase = createClient(supabaseUrl, supabaseAnonKey);
