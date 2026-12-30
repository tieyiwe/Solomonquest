import { heldRolesTable } from "./memberships";
import { supabaseAdmin } from "./supabase";
import { must } from "./must";
import { logger } from "./logger";
import { owedByPerson, type Owed } from "./moneyOwed";

/** A super admin's delete takes an account out of every school: which ones, and what stands in the way. */
export interface AccountSchool { id: string; name: string; roles: string[]; owner: boolean; archived: boolean }

/** Throws when it can't be read: a delete must never go on without knowing. */
export async function accountInSchools(userId: string): Promise<{ schools: AccountSchool[]; owed: Owed[] }> {
  const [memberships, profile, owned, owed] = await Promise.all([
    supabaseAdmin.from(await heldRolesTable()).select("school_id, role").eq("user_id", userId),
    supabaseAdmin.from("profiles").select("school_id, role").eq("id", userId).maybeSingle(),
    supabaseAdmin.from("schools").select("id").eq("owner_id", userId),
    owedByPerson(userId),
  ]);
  const roles = new Map<string, Set<string>>();
  const add = (school: unknown, role: unknown) => {
    if (typeof school !== "string" || !school) return;
    const at = roles.get(school) ?? new Set<string>();
    if (typeof role === "string" && role) at.add(role);
    roles.set(school, at);
  };
  for (const m of must(memberships) ?? []) add(m.school_id, m.role);
  // The school they work in now, for an account older than memberships.
  const p = must(profile);
  if (p && !roles.has(p.school_id as string)) add(p.school_id, p.role);
  const mine = new Set((must(owned) ?? []).map((s) => s.id as string));
  for (const id of mine) add(id, null);
  const ids = [...roles.keys()];
  const rows = ids.length ? must(await supabaseAdmin.from("schools").select("id, name, deleted_at").in("id", ids).order("name")) ?? [] : [];
  return {
    schools: rows.map((s) => ({ id: s.id as string, name: s.name as string, roles: [...(roles.get(s.id as string) ?? [])], owner: mine.has(s.id as string), archived: !!s.deleted_at })),
    owed,
  };
}

/** Deletes it. The database looks at the money once more, in the same transaction (school-money-records.sql). */
export async function purgeAccount(userId: string): Promise<{ message?: string; code?: string; details?: string } | null> {
  const { error } = await supabaseAdmin.rpc("purge_account", { p_user: userId });
  if (error && (error.code === "PGRST202" || error.code === "42883") && /purge_account/.test(error.message ?? "")) {
    return (await supabaseAdmin.rpc("purge_user", { p_user: userId })).error;
  }
  return error;
}

/**
 * What an account that is gone leaves under its address, not its id: the
 * invitation it once accepted (name, address, the parents' addresses; only
 * never-accepted ones expire) and the codes mailed to it. Open invitations
 * are closed (closeOpenInvitations) and go with the retention job.
 */
export async function forgetAddress(email: string | null | undefined): Promise<void> {
  const to = (email ?? "").trim().toLowerCase();
  if (!to) return;
  const results = await Promise.all([
    supabaseAdmin.from("invitations").delete().eq("email", to).eq("status", "accepted"),
    supabaseAdmin.from("application_email_codes").delete().eq("email", to),
  ]);
  for (const { error } of results) if (error) logger.warn({ err: error.message }, "[delete] what was kept under the address could not all be removed");
}
