import { createHash, randomUUID } from "node:crypto";

/** The uuid that stands for `name`: the same name always gives the same one, so what is written under it is written once. */
export function namedUuid(name: string): string {
  const h = createHash("sha256").update(name).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * The id of the row one press of a button makes. The page sends the same
 * `requestId` when it sends the same form again after losing the answer, so
 * the second try finds the row (23505) instead of making another.
 */
export function rowIdFor(scope: string, requestId: unknown): string {
  return typeof requestId === "string" && /^[0-9a-f-]{36}$/i.test(requestId) ? namedUuid(`${scope}:${requestId.toLowerCase()}`) : randomUUID();
}
