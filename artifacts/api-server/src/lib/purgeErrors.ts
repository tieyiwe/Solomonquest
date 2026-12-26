/**
 * Turns an error from the purge_user / purge_school RPCs into an answer.
 *
 * Before, any database error containing "does not exist" (a missing column or
 * table touched while deleting, a trigger, ...) was reported as "Run
 * purge-tools.sql first", which hid the real cause. Only a missing purge
 * function itself means that now. Any other database error gets an honest
 * generic answer; its exact text goes to the server log only (production
 * never sends raw database errors to the browser, see app.ts), where callers
 * log it with `reason`.
 */
export interface PurgeErrorAnswer {
  status: number;
  error: string;
  code: "setup_missing" | "owns_school" | "platform_admin" | "money_owed" | "blocked_by_database";
  reason?: string;
}

type DbError = { message?: string | null; code?: string | null; details?: string | null; hint?: string | null };

export function isMissingPurgeFunction(err: DbError, fn: "purge_user" | "purge_school"): boolean {
  const msg = String(err.message ?? "");
  if (err.code === "PGRST202") return true; // PostgREST: function not in the schema cache
  // Postgres 42883 "function public.purge_user(uuid) does not exist" — about the purge function itself only.
  return new RegExp(`function (public\\.)?${fn}\\s*\\(`, "i").test(msg) && /does not exist/i.test(msg);
}

/** First line of the database message, without anything that looks like data values. */
export function purgeReason(err: DbError): string {
  const first = String(err.message ?? "").split("\n")[0].trim();
  return first.slice(0, 240) || "unknown database error";
}

export function describePurgeError(err: DbError, fn: "purge_user" | "purge_school", what: "user" | "school"): PurgeErrorAnswer {
  const msg = String(err.message ?? "");
  if (isMissingPurgeFunction(err, fn)) {
    return { status: 503, code: "setup_missing", error: "Run purge-tools.sql in the Supabase SQL editor first." };
  }
  if (/owns a school|owns_school/i.test(msg)) {
    return { status: 409, code: "owns_school", error: "This person owns a school. Transfer ownership first." };
  }
  if (/platform admins cannot be deleted/i.test(msg)) {
    return { status: 409, code: "platform_admin", error: "Platform admins can't be deleted here." };
  }
  // school-money-records.sql: money is owed or held (lib/moneyOwed.ts says what).
  if (/money_owed/i.test(msg)) {
    return {
      status: 409,
      code: "money_owed",
      error: what === "school" ? "This school still owes or holds money. Settle it first, then delete the school." : "Money is still owed between this person and a school. Settle it first, then delete the account.",
    };
  }
  return {
    status: 500,
    code: "blocked_by_database",
    reason: purgeReason(err),
    error: `The database refused to delete this ${what}, so nothing was changed. The exact reason is in the server logs.`,
  };
}
