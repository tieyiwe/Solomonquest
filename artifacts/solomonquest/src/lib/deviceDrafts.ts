/**
 * Unsent answers kept on this device (localStorage), per account.
 *
 * A school computer or a family phone is shared: a draft kept under the
 * assignment's id alone was pre-filled into the next student's answer box
 * when a classmate signed in on the same browser. Drafts are therefore keyed
 * by the signed-in account, and the old unkeyed ones are never read and are
 * removed at sign-out.
 */
const PREFIX = "sq_draft:assignment:";

const keyFor = (userId: string, assignmentId: string) => `${PREFIX}${userId}:${assignmentId}`;

export function readAssignmentDraft(userId: string | null, assignmentId: string): string {
  if (!userId) return "";
  try {
    return localStorage.getItem(keyFor(userId, assignmentId)) ?? "";
  } catch {
    return "";
  }
}

export function writeAssignmentDraft(userId: string | null, assignmentId: string, text: string): void {
  if (!userId) return;
  try {
    if (text.trim()) localStorage.setItem(keyFor(userId, assignmentId), text);
    else localStorage.removeItem(keyFor(userId, assignmentId));
  } catch {
    /* storage unavailable: no draft kept */
  }
}

/** Removes drafts written before they were kept per account (`sq_draft:assignment:<assignment id>`). */
export function removeUnownedDrafts(): void {
  try {
    const stale: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PREFIX) && !k.slice(PREFIX.length).includes(":")) stale.push(k);
    }
    for (const k of stale) localStorage.removeItem(k);
  } catch {
    /* storage unavailable */
  }
}
