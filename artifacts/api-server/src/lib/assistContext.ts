import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The School assist session the current request runs in (lib/viewSession.ts),
 * for code that only knows WHO acted, not through which tab: the audit log
 * (lib/auditLog.ts) writes a super admin's change into the log of the school
 * they are assisting instead of leaving it out of every school's.
 * Set by middlewares/auth.ts for the rest of the request.
 */
export interface AssistContext {
  sessionId: string;
  userId: string;
  schoolId: string;
}

const storage = new AsyncLocalStorage<AssistContext>();

export function runInAssist(ctx: AssistContext, fn: () => void): void {
  storage.run(ctx, fn);
}

/** The assist session `userId` is acting in right now, or null. */
export function assistOf(userId: string | null | undefined): AssistContext | null {
  const ctx = storage.getStore();
  return ctx && userId && ctx.userId === userId ? ctx : null;
}

/**
 * The help session the current request runs in (lib/helpSessions.ts): the
 * audit log names the helper on what is written in the other person's name.
 */
export interface HelpingContext {
  sessionId: string;
  helpedId: string;
  helperId: string;
  schoolId: string;
}

const helping = new AsyncLocalStorage<HelpingContext>();

export function runInHelp(ctx: HelpingContext, fn: () => void): void {
  helping.run(ctx, fn);
}

/** The help session in which someone acts as `userId` right now, or null. */
export function helpOf(userId: string | null | undefined): HelpingContext | null {
  const ctx = helping.getStore();
  return ctx && userId && ctx.helpedId === userId ? ctx : null;
}

/**
 * The "View as" (or Test Mode) sign-in the current request comes from
 * (lib/viewAs.ts): the audit log says that someone else was at the keyboard.
 */
export interface ViewingContext {
  /** Its id in view_as_sessions. */
  viewId: string;
  /** Whose account. */
  viewedId: string;
}

const viewing = new AsyncLocalStorage<ViewingContext>();

export function runInViewAs(ctx: ViewingContext, fn: () => void): void {
  viewing.run(ctx, fn);
}

/** The view in which someone acts as `userId` right now, or null. */
export function viewAsOf(userId: string | null | undefined): ViewingContext | null {
  const ctx = viewing.getStore();
  return ctx && userId && ctx.viewedId === userId ? ctx : null;
}

/**
 * The role the person is using in this request (several-roles.sql: one person
 * can have several in a school). The audit log keeps it on every row
 * (metadata.as_role): "the admin", not "the student" the same person also is.
 */
export interface RoleContext {
  userId: string;
  role: string;
  /** They have the student role here too: what they take, they take as a student. */
  studiesAsStudent?: boolean;
}

const acting = new AsyncLocalStorage<RoleContext>();

export function runAsRole(ctx: RoleContext, fn: () => void): void {
  acting.run(ctx, fn);
}

/** The role `userId` is acting in right now, or null. */
export function actingRoleOf(userId: string | null | undefined): string | null {
  const ctx = acting.getStore();
  return ctx && userId && ctx.userId === userId ? ctx.role : null;
}

/** Nobody's id. */
const NOBODY = "00000000-0000-0000-0000-000000000000";

/**
 * Whose classes `userId` may open as a learner in this request: their own, or
 * nobody's when they have the student role here and are using another one.
 * Otherwise what the school switched off for students would open again the
 * moment they switch to staff, and hand-ins would mix with their work.
 * (Staff without the student role take courses as staff, as before.)
 */
export function learnerIdOf(userId: string | null | undefined): string {
  const ctx = acting.getStore();
  if (ctx?.studiesAsStudent && ctx.role !== "student" && ctx.userId === userId) return NOBODY;
  return userId || NOBODY;
}
