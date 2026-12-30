import { supabase } from "@/lib/supabase";
import { t } from "@/i18n";

/** JSON fetch against /api with the current session's bearer token. Throws with the API's error message. */
export async function authedApi<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${data.session?.access_token ?? ""}`,
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const err = new Error(body.error ?? t("ui.lib.requestFailed", { status: res.status })) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = typeof body.code === "string" ? body.code : undefined;
    throw err;
  }
  return (res.status === 204 ? null : await res.json()) as T;
}
