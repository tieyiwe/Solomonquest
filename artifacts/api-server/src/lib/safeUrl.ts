/**
 * Link values people store for others to open (resource links, avatars).
 * The app opens some of them with window.open(), which (unlike a React
 * href) does run a `javascript:` URL in the app's origin, so only web
 * addresses and this project's own storage paths are accepted.
 */
export const MAX_LINK_CHARS = 2048;

/** An absolute http(s) URL with a host and no embedded credentials. */
export function isWebUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > MAX_LINK_CHARS) return false;
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    const u = new URL(value);
    return (u.protocol === "http:" || u.protocol === "https:") && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
}

/**
 * Normalises an optional link field: undefined = not sent, null/"" = clear it,
 * a web URL = keep it, anything else = invalid.
 */
export function optionalLink(value: unknown): { ok: true; value: string | null | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null || value === "") return { ok: true, value: null };
  if (typeof value === "string" && isWebUrl(value.trim())) return { ok: true, value: value.trim() };
  return { ok: false };
}
