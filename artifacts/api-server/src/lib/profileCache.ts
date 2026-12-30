/**
 * requireAuth runs on nearly every authenticated API request in the app and
 * was doing a `profiles` role/school_id lookup every single time — by far
 * the highest-frequency query pattern in the codebase. A user's role and
 * school essentially never change mid-session, so a short TTL cache turns
 * most requests into a pure in-memory hit instead of a DB round-trip, while
 * still bounding staleness to a few seconds if it does change (and callers
 * that change it explicitly invalidate below, so that path is immediate).
 */
export interface CachedProfile {
  role: string | null;
  schoolId: string | null;
  // Whether this user's school is currently active (super-admin suspension
  // toggle). null means "no school" (e.g. super_admin) — always treated as
  // allowed. requireAuth uses this to lock out every user of a suspended
  // school without touching each route individually.
  schoolActive: boolean | null;
  // profiles.is_suspended (super-admin "Suspend user"). requireAuth rejects
  // a suspended account outright.
  suspended: boolean;
  // Suspended by the school they are in (lib/memberSuspensions.ts), and only there.
  suspendedHere: boolean;
  // Every role they have in that school (several-roles.sql); `role` is the one in use.
  roles: string[];
  expiresAt: number;
}

const TTL_MS = 30_000;
const cache = new Map<string, CachedProfile>();

/**
 * A profile read that was under way while the person switched schools (or was
 * suspended, removed, given another role) holds the OLD answer: stored after
 * the invalidation, it stood for another 30 seconds, and "Your schools"
 * named the school just left as the active one. So a reader notes how many
 * invalidations there have been before it asks the database, and stores
 * nothing when there was another one meanwhile (anyone's: they are rare, and
 * not storing only costs the next request a lookup). The other short caches
 * (roleFeatures, featureFlags, viewSession) do the same.
 */
let invalidations = 0;
/** Take one before reading the profile from the database. */
export const profileReadMark = (): number => invalidations;

export function getCachedProfile(userId: string): CachedProfile | null {
  const entry = cache.get(userId);
  if (!entry || entry.expiresAt < Date.now()) {
    if (entry) cache.delete(userId);
    return null;
  }
  return entry;
}

/** Remembers what was read, unless something changed since `mark`. Returns the answer either way. */
export function setCachedProfile(
  userId: string,
  role: string | null,
  schoolId: string | null,
  schoolActive: boolean | null,
  suspended: boolean,
  mark: number,
  suspendedHere = false,
  roles: string[] = role ? [role] : [],
): CachedProfile {
  const entry = { role, schoolId, schoolActive, suspended, suspendedHere, roles, expiresAt: Date.now() + TTL_MS };
  if (mark === invalidations) cache.set(userId, entry);
  return entry;
}

export function invalidateCachedProfile(userId: string): void {
  invalidations++;
  cache.delete(userId);
}

/** Forces every currently-cached user of a school to re-fetch on their next
 *  request — used when a school is suspended/reactivated so the lockout
 *  (or its lift) takes effect immediately instead of waiting out the TTL. */
export function invalidateCachedProfilesForSchool(schoolId: string): void {
  invalidations++;
  for (const [userId, entry] of cache.entries()) {
    if (entry.schoolId === schoolId) cache.delete(userId);
  }
}
