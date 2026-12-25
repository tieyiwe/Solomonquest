/**
 * The built-in school covers are files of the web app itself
 * (artifacts/solomonquest/public/covers), stored as a path rather than a web
 * address: they use no storage and work on a school's own domain too.
 */
export const isLibraryCover = (v: unknown): v is string => typeof v === "string" && /^\/covers\/[a-z]+(-[a-z]+)*\.webp$/.test(v) && v.length <= 80;
