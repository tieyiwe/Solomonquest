import { Fragment, type ReactNode } from "react";
import { t, type TParams } from "@/i18n";

/**
 * Translate a sentence that has React elements inside it (links, bold names…).
 * Plain values go in `params` as usual; elements go in `nodes` and replace
 * their `{{placeholder}}`:
 *   tRich("layout.viewingAs", { name: <strong>{n}</strong> }, { role })
 */
export function tRich(key: string, nodes: Record<string, ReactNode>, params?: TParams): ReactNode {
  const text = t(key, params);
  const parts = text.split(/(\{\{\s*\w+\s*\}\})/g);
  return parts.map((part, i) => {
    const m = /^\{\{\s*(\w+)\s*\}\}$/.exec(part);
    if (m && m[1] in nodes) return <Fragment key={i}>{nodes[m[1]]}</Fragment>;
    return part ? <Fragment key={i}>{part}</Fragment> : null;
  });
}
