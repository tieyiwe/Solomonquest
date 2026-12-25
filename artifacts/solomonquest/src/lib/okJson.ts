/**
 * The answer of a fetch, or an error when the server refused or failed.
 * `r.json()` alone turns "500 { error }" into an object with none of the
 * expected fields: the page then says "nothing here yet", or fills a form with
 * defaults that the next Save writes over what was really stored.
 */
export async function okJson<T = any>(res: Response): Promise<T> {
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

/**
 * True when a lookup failed for a reason that may pass (server, network), as
 * opposed to "there is no such thing" or "not for you" (404/403/400).
 */
export function loadFailed(error: unknown): boolean {
  if (!error) return false;
  const status = (error as { status?: number }).status;
  return status === undefined || status >= 500 || status === 429;
}
