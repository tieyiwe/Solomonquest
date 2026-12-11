import { Fragment, type ReactNode } from "react";

/**
 * Renders a translated sentence that contains simple tags, e.g.
 * `"<b>{{count}}</b> students will be reminded."` with `{ b: (s) => <strong>{s}</strong> }`.
 * Keeps word order in the translation's hands instead of gluing English fragments.
 */
export function Rich({ text, tags }: { text: string; tags: Record<string, (children: ReactNode) => ReactNode> }) {
  const out: ReactNode[] = [];
  const re = /<(\w+)>(.*?)<\/\1>/gs;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const render = tags[m[1]];
    out.push(<Fragment key={i++}>{render ? render(m[2]) : m[2]}</Fragment>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}
