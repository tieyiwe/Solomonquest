/**
 * Takes a "back from the payment page" marker (?checkout=success, ?paid=...)
 * out of the address once the page has acted on it, so reloading, going Back
 * to the page, bookmarking it or changing language doesn't announce the
 * payment again.
 */
export function dropReturnParam(...names: string[]): void {
  try {
    const url = new URL(window.location.href);
    let changed = false;
    for (const n of names) {
      if (url.searchParams.has(n)) { url.searchParams.delete(n); changed = true; }
    }
    if (changed) window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  } catch { /* an address the browser can't parse: leave it */ }
}
