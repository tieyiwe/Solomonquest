import { useCallback, useRef } from "react";

/**
 * For reads that follow a choice (a filter, a day, a person). On a slow
 * connection the answer to an earlier choice can arrive after the answer to
 * the last one, and then the page showed one thing under the name of another:
 * Monday's roll under Tuesday, one student's account opened as another's.
 *
 *   const latest = useLatest();
 *   const load = async () => {
 *     const stillWanted = latest();
 *     const answer = await …;
 *     if (!stillWanted()) return;   // something else was chosen meanwhile
 */
export function useLatest(): () => () => boolean {
  const turn = useRef(0);
  return useCallback(() => {
    const mine = ++turn.current;
    return () => mine === turn.current;
  }, []);
}
