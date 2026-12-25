/**
 * The built-in school covers: pictures drawn from code
 * (scripts/covers/make.mjs) and served with the app from /covers, so choosing
 * one stores only its path. `<id>-s.webp` is the small version for the picker.
 * API: lib/coverLibrary.ts accepts the same paths.
 */
export const COVER_IDS = [
  "dawn-mountains",
  "golden-harvest",
  "grand-library",
  "campus-columns",
  "book-of-light",
  "nations-globe",
  "stained-glass",
  "graduation-sky",
  "paper-waves",
  "emerald-deco",
  "star-atlas",
  "quiet-gradient",
] as const;
export type CoverId = (typeof COVER_IDS)[number];

export const coverPath = (id: CoverId) => `/covers/${id}.webp`;
export const coverThumb = (id: CoverId) => `/covers/${id}-s.webp`;
export const isLibraryCover = (v: unknown): v is string => typeof v === "string" && /^\/covers\/[a-z]+(-[a-z]+)*\.webp$/.test(v);
/** "dawn-mountains" -> admin.branding.covers.dawnMountains */
export const coverNameKey = (id: CoverId) => `admin.branding.covers.${id.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())}`;
