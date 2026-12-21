/**
 * Unsent answers kept on this device (localStorage), per account.
 *
 * A school computer or a family phone is shared: a draft kept under the
 * assignment's id alone was pre-filled into the next student's answer box
 * when a classmate signed in on the same browser. Drafts are therefore keyed
 * by the signed-in account, and all of them are removed as soon as nobody is
 * signed in on this browser (removeAllDrafts).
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

/**
 * Removes every unsent draft kept on this device. Called whenever nobody is
 * signed in here: an explicit sign-out, a sign-out or expiry seen from
 * another tab, a session that could not be renewed, or opening the app
 * with no session. Nothing of the last person stays on a shared computer
 * (their own drafts included: the owner chose that over keeping them).
 */
export function removeAllDrafts(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PREFIX)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    /* storage unavailable */
  }
}
