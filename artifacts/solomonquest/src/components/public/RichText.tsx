import { Fragment, type ReactNode } from "react";

/**
 * Renders a translated sentence that has inline markup, so the words around a
 * link or a bold name can move freely in each language:
 *
 *   rich(t("public.home.faq.lead"), { link: (s) => <Link href="/help">{s}</Link> })
 *   // "Something else on your mind? The <link>help center</link> has…"
 *
 * Tags are `<name>…</name>` (no attributes, no nesting). A tag with no renderer
 * shows its text as is.
 */
export function rich(text: string, tags: Record<string, (chunk: string) => ReactNode>): ReactNode {
  const out: ReactNode[] = [];
  const re = /<(\w+)>([\s\S]*?)<\/\1>/g;
  let last = 0;
  let i = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const render = tags[m[1]];
    out.push(<Fragment key={i++}>{render ? render(m[2]) : m[2]}</Fragment>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}
