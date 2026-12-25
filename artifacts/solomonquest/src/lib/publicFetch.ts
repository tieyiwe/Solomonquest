import { supabase } from "@/lib/supabase";

/**
 * GET for the school's public pages. Anyone may call these routes; a
 * signed-in person's token goes along so platform staff can still preview a
 * suspended school (everyone else gets "temporarily unavailable").
 */
export async function publicFetch(url: string): Promise<Response> {
  let token: string | null = null;
  try {
    token = (await supabase.auth.getSession()).data.session?.access_token ?? null;
  } catch {
    /* no session */
  }
  return fetch(url, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
}

/** True for the API's answer about a suspended school (403 school_unavailable). */
export function isSchoolUnavailable(status: number | undefined, body: unknown): boolean {
  return status === 403 && (body as { code?: unknown } | null)?.code === "school_unavailable";
}
