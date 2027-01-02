/**
 * "Are you sure?" from code that isn't a component (a save the server refuses
 * until the person has agreed). <AskFirstHost /> in App.tsx shows it; the
 * promise is their answer. Not asked (no page to ask on) is a no.
 */
export interface Question { title: string; body: string; confirm: string; answer: (yes: boolean) => void }

let show: ((q: Question) => void) | null = null;

export function onAsk(fn: (q: Question) => void): () => void {
  show = fn;
  return () => { if (show === fn) show = null; };
}

export function askFirst(q: Omit<Question, "answer">): Promise<boolean> {
  return new Promise((resolve) => (show ? show({ ...q, answer: resolve }) : resolve(false)));
}
