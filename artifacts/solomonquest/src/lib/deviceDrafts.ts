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

// Other things typed and kept on this device until the server has them:
// a quiz attempt's answers (StudentQuizTake) and, before they were kept per
// teacher, unsent attendance marks (TeacherAttendance).
const QUIZ_ANSWERS = "sq_quiz_answers:";
const ATTENDANCE = "sq_att_pending:";
// How far someone got in a video that must be watched to the end (RequiredVideoPlayer).
const VIDEO_POSITION = "sq_video_pos:";
export const videoPositionKey = (userId: string | null, video: string) => `${VIDEO_POSITION}${userId ?? "nobody"}:${video}`;
// A form left half-filled when the school was changed in another tab, per account and school (lib/formKeeper.ts).
export const KEPT_FORMS = "sq_kept_forms:";
/** `sq_att_pending:<course>:<date>`: the old key, owned by nobody. */
const isUnownedAttendance = (k: string) => k.startsWith(ATTENDANCE) && k.slice(ATTENDANCE.length).split(":").length < 3;

/**
 * Removes every unsent draft kept on this device. Called whenever nobody is
 * signed in here: an explicit sign-out, a sign-out or expiry seen from
 * another tab, a session that could not be renewed, or opening the app
 * with no session. Nothing of the last person stays on a shared computer
 * (their own drafts included: the owner chose that over keeping them):
 * assignment answers, a quiz's answers, how far a video was watched and half-filled forms. Unsent attendance marks stay, each
 * under the teacher who made them (they are a class's record, and are sent
 * the next time that teacher opens the roll).
 */
export function removeAllDrafts(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(PREFIX) || k.startsWith(QUIZ_ANSWERS) || k.startsWith(VIDEO_POSITION) || k.startsWith(KEPT_FORMS) || isUnownedAttendance(k))) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    /* storage unavailable */
  }
}
