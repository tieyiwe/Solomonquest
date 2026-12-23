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
