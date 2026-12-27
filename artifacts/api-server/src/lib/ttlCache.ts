import { somethingFailed } from "./dbFailures";

/**
 * Tiny in-memory TTL cache for heavy aggregates that are recomputed on every
 * page load (pending certificates, at-risk lists, accounting summaries,
 * super-admin usage). Each autoscale instance has its own copy, which is
 * fine for a ~60s freshness window; writes that change an aggregate call
 * `invalidate(prefix)` so the author sees their change immediately on this
 * instance.
 *
 * Keys MUST start with the tenant they belong to (e.g. `${schoolId}:...`)
 * so one school's cached data can never be served to another — and the
 * caller must still run its own authorization before reading the cache.
 *
 * Concurrent misses for the same key share one computation.
 *
 * What was worked out while the database failed is never kept, nor shared
 * with someone waiting for the same thing: the person who asked is told 500
 * (dbFailures.ts), but the next minute of visitors got the page with the
 * holes in it (0 students, 0 enrolments) as if it were true.
 */
export class TtlCache<T> {
  private store = new Map<string, { at: number; value: T }>();
  private inflight = new Map<string, Promise<T>>();
  private incomplete = new WeakSet<Promise<T>>();
  /** Bumped by invalidate(): a computation that started before a write must not cache its (stale) result. */
  private generation = 0;

  constructor(
    private readonly ttlMs = 60_000,
    private readonly maxEntries = 500,
  ) {
    schoolCaches.add(this as TtlCache<unknown>);
  }

  get(key: string): T | undefined {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.at > this.ttlMs) {
      this.store.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key: string, value: T): void {
    if (somethingFailed()) return;
    if (this.store.size >= this.maxEntries) {
      // Drop the oldest entry (Map keeps insertion order).
      const first = this.store.keys().next().value;
      if (first !== undefined) this.store.delete(first);
    }
    this.store.set(key, { at: Date.now(), value });
  }

  /** Returns the cached value, or computes, caches and returns it. Errors are not cached. */
  async wrap(key: string, compute: () => Promise<T>): Promise<T> {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    const pending = this.inflight.get(key);
    if (pending) {
      const value = await pending;
      return this.incomplete.has(pending) ? compute() : value;
    }
    const startedAt = this.generation;
    const p: Promise<T> = compute()
      .then((value) => {
        if (somethingFailed()) this.incomplete.add(p);
        else if (this.generation === startedAt) this.set(key, value);
        return value;
      })
      .finally(() => {
        if (this.inflight.get(key) === p) this.inflight.delete(key);
      });
    this.inflight.set(key, p);
    return p;
  }

  /** Drops every entry whose key starts with `prefix` (all entries when omitted). */
  invalidate(prefix?: string): void {
    this.generation++;
    for (const k of Array.from(this.inflight.keys())) if (prefix === undefined || k.startsWith(prefix)) this.inflight.delete(k);
    if (prefix === undefined) {
      this.store.clear();
      return;
    }
    for (const k of Array.from(this.store.keys())) if (k.startsWith(prefix)) this.store.delete(k);
  }
}

/** Every cache created above; all of them key by `${schoolId}:...`. */
const schoolCaches = new Set<TtlCache<unknown>>();

/**
 * Drops one school's entries from every aggregate cache (all schools when
 * `schoolId` is empty — e.g. a Stripe webhook, which has no signed-in school).
 * app.ts calls this after every successful write request, so an admin who
 * records a payment, grades work or changes settings never sees their own
 * change hidden behind a cached aggregate on this instance.
 */
export function invalidateSchoolCaches(schoolId?: string | null): void {
  for (const c of schoolCaches) c.invalidate(schoolId ? `${schoolId}:` : undefined);
}
