import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { logger } from "./logger";
import { restFetch } from "./restFetch";

const supabaseUrl =
  process.env.SUPABASE_URL ??
  process.env.NEXT_PUBLIC_SUPABASE_URL ??
  process.env.VITE_SUPABASE_URL ??
  "";

const supabaseServiceKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  process.env.SUPABASE_SVC_KEY ??
  "";

const supabaseAnonKey =
  process.env.SUPABASE_ANON_KEY ??
  process.env.VITE_SUPABASE_ANON_KEY ??
  "";

if (!supabaseUrl || !supabaseServiceKey || !supabaseAnonKey) {
  logger.warn(
    {
      hasUrl: !!supabaseUrl,
      hasServiceKey: !!supabaseServiceKey,
      hasAnonKey: !!supabaseAnonKey,
    },
    "Supabase environment variables not fully configured — some API routes will fail"
  );
}

function makeClient(url: string, key: string): SupabaseClient {
  if (!url || !key) {
    // Return a dummy client — requests using it will fail gracefully with 500
    // rather than crashing the server at startup.
    return createClient("https://placeholder.supabase.co", "placeholder-key", {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    // Pages reads past Supabase's max-rows cap and splits over-long in()
    // filters (see restFetch.ts).
    global: { fetch: restFetch },
  });
}

export const supabaseAdmin = makeClient(supabaseUrl, supabaseServiceKey);
export const supabaseAnon = makeClient(supabaseUrl, supabaseAnonKey);
export { supabaseUrl };

/**
 * A throwaway anon client for checking a password (lib/reauth.ts).
 * signInWithPassword stores the session on the client it runs on, so it
 * must never run on the shared supabaseAnon client: later calls on that
 * client would act as the signed-in user.
 */
export function newAnonAuthClient(): SupabaseClient {
  return makeClient(supabaseUrl, supabaseAnonKey);
}
