import { createHash } from "node:crypto";

/** The uuid that stands for `name`: the same name always gives the same one, so what is written under it is written once. */
export function namedUuid(name: string): string {
  const h = createHash("sha256").update(name).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
