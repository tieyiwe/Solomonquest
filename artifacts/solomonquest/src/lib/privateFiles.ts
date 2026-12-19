import { authedApi } from "@/lib/authedApi";

/**
 * Submission files (and chat attachments) live in private storage: the API
 * hands out signed links that stop working after an hour. A page left open
 * longer must ask for a fresh link when the user clicks, which is what these
 * helpers do.
 */

/** A fresh signed URL for a submission's attached file. Throws if the caller can't see it. */
export async function fetchSubmissionFileUrl(submissionId: string): Promise<string> {
  const body = await authedApi<{ url: string }>(`/submissions/${encodeURIComponent(submissionId)}/file`);
  return body.url;
}

/**
 * Opens a link from `getUrl()` in a new tab. The tab is opened straight
 * away (inside the click, so popup blockers allow it) and pointed at the
 * link once it arrives. `fallbackUrl` is used if fetching a fresh link
 * fails. Returns false if nothing could be opened.
 */
export async function openFreshLink(getUrl: () => Promise<string>, fallbackUrl?: string | null): Promise<boolean> {
  const tab = typeof window !== "undefined" ? window.open("about:blank", "_blank") : null;
  if (tab) {
    try {
      tab.opener = null;
    } catch {
      /* ignore */
    }
  }
  let url: string | null = null;
  try {
    url = await getUrl();
  } catch {
    url = fallbackUrl ?? null;
  }
  if (!url) {
    tab?.close();
    return false;
  }
  if (tab) {
    tab.location.href = url;
    return true;
  }
  return !!window.open(url, "_blank", "noopener,noreferrer");
}

/** The path part of a (possibly signed) URL, for extension checks: drops "?token=…". */
export function urlPathname(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return decodeURIComponent(new URL(url, "http://x").pathname);
  } catch {
    return url.split(/[?#]/)[0];
  }
}

/** A readable file name from a stored/signed URL: last path segment without the upload timestamp prefix. */
export function fileNameFromUrl(url: string | null | undefined, fallback = "file"): string {
  const last = urlPathname(url).split("/").pop() || "";
  return last.replace(/^\d{10,}-/, "") || fallback;
}
