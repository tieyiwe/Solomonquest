import type { NextFunction, Request, Response } from "express";

/**
 * One spelling for every id.
 *
 * Postgres reads a uuid written in capitals, without hyphens, with a hyphen
 * after any four digits, or in braces, as the same id, so `.eq("id", X)`
 * finds the row whichever way X is written. A check made in JavaScript on
 * the text does not: `id === school.owner_id`, `id === req.userId`,
 * `hiddenIds.has(id)` all answered "someone else" for the owner's (or the
 * caller's own, or a deleted program's) id in capitals, and the route then
 * went on to change that very row.
 *
 * So every id is rewritten to the form the database returns (lower case,
 * 8-4-4-4-12) before any route or gate sees it: in the path, in the query
 * string and anywhere in a JSON body. Mounted in app.ts after body parsing.
 */
const UUID_ANY = /^\{?((?:[0-9a-f]{4}-?){7}[0-9a-f]{4})\}?$/i;
const CANONICAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The id as the database writes it, or the value unchanged when it isn't a uuid. */
export function canonicalId<T>(value: T): T | string {
  if (typeof value !== "string" || value.length < 32 || value.length > 45 || CANONICAL.test(value)) return value;
  const m = UUID_ANY.exec(value);
  if (!m || (value.startsWith("{") !== value.endsWith("}"))) return value;
  const hex = m[1].replace(/-/g, "").toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// What a person typed and must arrive as typed, even when it happens to look
// like an id (a password of 32 hex digits, an answer to a quiz question).
const AS_TYPED = /pass|secret|token|code|answer|response|value|content|text|body|message|title|name|subject|description|note/i;

// A key that names an id (message_id, contentIds) is always an id, whatever else is in its name.
const IS_ID_KEY = /(?:^|_|[a-z])ids?$/i;

function canonicalPart(raw: string): string {
  if (raw.length < 32) return raw;
  let decoded = raw;
  if (raw.includes("%")) {
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  const id = canonicalId(decoded);
  return id === decoded ? raw : id;
}

/** A request URL with every id in its path and query string in the database's form. */
export function canonicalUrl(url: string): string {
  const q = url.indexOf("?");
  const path = (q < 0 ? url : url.slice(0, q)).split("/").map(canonicalPart).join("/");
  if (q < 0) return path;
  // Values only (after "=", between commas): a parameter's name is left alone.
  const query = url
    .slice(q + 1)
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=");
      if (eq < 0) return pair;
      return pair.slice(0, eq + 1) + pair.slice(eq + 1).split(/(,|%2C)/i).map(canonicalPart).join("");
    })
    .join("&");
  return `${path}?${query}`;
}

// No id is this long: cut, it still matches nothing, and it no longer makes
// the database's address too long to answer (a 500, with an empty message).
const LONGEST_ID = 200;
const cutId = (value: unknown): unknown =>
  typeof value === "string" && value.length > LONGEST_ID ? value.slice(0, LONGEST_ID) : Array.isArray(value) ? value.map((v) => (Array.isArray(v) ? v : cutId(v))) : value;

function canonicalBody(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return canonicalId(value);
  if (depth > 8 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = canonicalBody(value[i], depth + 1);
    return value;
  }
  const o = value as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    const isId = IS_ID_KEY.test(k);
    if (isId || !AS_TYPED.test(k)) o[k] = canonicalBody(isId ? cutId(o[k]) : o[k], depth + 1);
  }
  return o;
}

export function canonicalIds(req: Request, _res: Response, next: NextFunction): void {
  const url = canonicalUrl(req.url);
  if (url !== req.url) {
    req.url = url;
    req.originalUrl = canonicalUrl(req.originalUrl);
  }
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) canonicalBody(req.body);
  next();
}
