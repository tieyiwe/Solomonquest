import { supabase } from "@/lib/supabase";
import { t } from "@/i18n";

/** What the server says of its own failures (api-server lib/dbFailures.ts, app.ts): in the reader's language. */
const PLAIN_FAILURES = ["Something went wrong. Please try again.", "Internal server error"];
export const failureText = (status: number, error: string): string => (status >= 500 && PLAIN_FAILURES.includes(error) ? t("common.errors.generic") : error);

/** Thrown by apiJson for non-2xx responses; `message` is the API's `error`. */
export class ApiError extends Error {
  status: number;
  /** The parsed JSON error body (e.g. `{ error, code, counts }`). */
  body: unknown;
  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/**
 * fetch() against /api with the signed-in user's bearer token, JSON in/out.
 * Throws ApiError with the server's `{ error }` message on failure.
 */
export async function apiJson<T = unknown>(url: string, options: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const { json, headers, ...rest } = options;
  const res = await fetch(url, {
    ...rest,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
    headers: {
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers ?? {}),
    },
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, failureText(res.status, (body as { error?: string })?.error ?? t("ui.lib.requestFailed", { status: res.status })), body);
  return body as T;
}
