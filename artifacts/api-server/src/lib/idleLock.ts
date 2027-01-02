import { supabaseAdmin } from "./supabase";

/**
 * After how many minutes without use the app locks and asks for the password
 * again (web: lib/idleLock.ts). Advanced Settings, "sessionTimeoutMinutes";
 * 0 switches it off. Sent with /auth/me.
 */
export const IDLE_LOCK_DEFAULT = 30;
export const IDLE_LOCK_MIN = 5;
export const IDLE_LOCK_MAX = 480;
const TTL_MS = 60_000;

export const isIdleLockMinutes = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && (v === 0 || (v >= IDLE_LOCK_MIN && v <= IDLE_LOCK_MAX));

let known: { minutes: number; at: number } | null = null;
export function forgetIdleLockMinutes(): void {
  known = null;
}

export async function idleLockMinutes(): Promise<number> {
  if (known && Date.now() - known.at < TTL_MS) return known.minutes;
  const { data, error } = await supabaseAdmin.from("platform_settings").select("value").eq("key", "sessionTimeoutMinutes").maybeSingle();
  if (error) return known?.minutes ?? IDLE_LOCK_DEFAULT;
  // Something else saved there before the limits existed: the default, never "off" by accident.
  const value = (data as { value?: unknown } | null)?.value;
  known = { minutes: isIdleLockMinutes(value) ? value : IDLE_LOCK_DEFAULT, at: Date.now() };
  return known.minutes;
}
