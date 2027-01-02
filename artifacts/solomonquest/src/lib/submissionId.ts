import { useRef } from "react";

/**
 * One id per filled-in form: the same while the same thing is sent again
 * (its answer was lost), a new one once something is changed or `done()` is
 * called. The server makes one row per id.
 */
export function useSubmissionId() {
  const last = useRef<{ content: string; id: string } | null>(null);
  return {
    idFor: (content: unknown) => {
      const key = JSON.stringify(content);
      if (last.current?.content !== key) last.current = { content: key, id: crypto.randomUUID() };
      return last.current.id;
    },
    done: () => { last.current = null; },
  };
}
