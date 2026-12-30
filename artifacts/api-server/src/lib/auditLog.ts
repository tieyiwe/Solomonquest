import { supabaseAdmin } from "./supabase";
import { getCachedProfile } from "./profileCache";
import { assistOf, helpOf, viewAsOf, actingRoleOf } from "./assistContext";

interface LogPlatformActionParams {
  action: string;
  performedBy: string | undefined;
  targetType?: string;
  targetId?: string;
  targetName?: string;
  metadata?: Record<string, unknown>;
  /**
   * The school the action happened in (audit-log-school.sql). Left out: the
   * school the performer is working in right now, which is where every
   * request of theirs runs. null: no school's business (a platform action,
   * switching school); only the platform console lists it.
   */
  schoolId?: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** audit-log-school.sql not run yet: the row is still written, without its school. */
export function missingAuditSchoolColumn(err: { code?: string; message?: string } | null | undefined): boolean {
  return !!err && (err.code === "PGRST204" || err.code === "42703") && /school_id/.test(err.message ?? "");
}

/**
 * The school a performer's action belongs to: the one they are working in
 * (requireAuth has just read it into the profile cache; else the profile).
 * Platform staff act in no school, except a super admin in School assist
 * (lib/assistContext.ts): the school they are assisting.
 */
export async function auditSchoolOf(userId: string | undefined | null): Promise<string | null> {
  if (!userId) return null;
  const assist = assistOf(userId) ?? helpOf(userId);
  if (assist) return assist.schoolId;
  const cached = getCachedProfile(userId);
  if (cached) return cached.role === "super_admin" || cached.role === "platform_supervisor" ? null : cached.schoolId;
  const { data } = await supabaseAdmin.from("profiles").select("role, school_id").eq("id", userId).maybeSingle();
  if (!data || data.role === "super_admin" || data.role === "platform_supervisor") return null;
  return (data.school_id as string | null) ?? null;
}

/** Inserts audit rows with their school; without the column (SQL not run yet), without it. */
export async function insertAuditRow(input: Record<string, unknown> & { school_id?: string | null }): Promise<{ message: string } | null> {
  // Done through School assist: say so on the row, so the school (and the
  // console) can tell platform help from its own admins' changes.
  const assist = assistOf(input.performed_by as string | null | undefined);
  // Done by a helper in a help session: with the helper's id.
  const help = helpOf((input.performed_by ?? input.actor_id) as string | null | undefined);
  // Done during "View as": which view, so the log can name the person at the keyboard.
  const view = viewAsOf((input.performed_by ?? input.actor_id) as string | null | undefined);
  const role = actingRoleOf((input.performed_by ?? input.actor_id) as string | null | undefined);
  const through = assist ? { school_assist: assist.sessionId } : help ? { help_session: help.sessionId, helped_by: help.helperId } : view ? { view_as: view.viewId } : null;
  const mark = through || role ? { ...(role ? { as_role: role } : {}), ...through } : null;
  const meta = input.metadata;
  const row = mark && (meta === null || meta === undefined || (typeof meta === "object" && !Array.isArray(meta)))
    ? { ...input, metadata: { ...((meta as Record<string, unknown> | null | undefined) ?? {}), ...mark } }
    : input;
  const { error } = await supabaseAdmin.from("platform_audit_log").insert(row);
  if (!error) return null;
  if (missingAuditSchoolColumn(error)) {
    const { school_id: _s, ...rest } = row;
    const { error: again } = await supabaseAdmin.from("platform_audit_log").insert(rest);
    return again ? { message: again.message } : null;
  }
  return { message: error.message };
}

/**
 * Server-side audit trail write. Unlike the client-driven POST
 * /activity-log (which only fires if the browser actually makes the call),
 * this runs inside the route handler itself so a sensitive action is always
 * recorded regardless of what the client does. Never throws — a logging
 * failure should never fail the action it's describing.
 */
export async function logPlatformAction(params: LogPlatformActionParams): Promise<void> {
  try {
    const schoolId = params.schoolId !== undefined ? params.schoolId : await auditSchoolOf(params.performedBy);
    const err = await insertAuditRow({
      action: params.action,
      performed_by: params.performedBy ?? null,
      target_type: params.targetType ?? null,
      target_id: params.targetId ?? null,
      target_name: params.targetName ?? null,
      metadata: params.metadata ?? null,
      school_id: schoolId && UUID.test(schoolId) ? schoolId : null,
    });
    if (err) console.warn("[audit-log] failed to record action:", params.action, err.message);
  } catch (err) {
    console.warn("[audit-log] failed to record action:", params.action, err);
  }
}
