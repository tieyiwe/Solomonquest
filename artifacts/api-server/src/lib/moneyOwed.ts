import type { Response } from "express";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { must } from "./must";

/**
 * What is still owed between a school and people (sq_money_owed,
 * school-money-records.sql). Nothing is deleted for good while money is open:
 *   balance    a student still owes the school
 *   credit     a student paid more than they were billed
 *   held       a deposit or course payment the school holds, not used yet
 *   refund     money the school has to give back
 *   dispute    a bank has a payment under dispute
 *   unchecked  someone says they sent a payment, nobody has checked it
 * A school may be deleted while students owe IT; an account may not.
 */
export type OwedKind = "balance" | "credit" | "held" | "refund" | "dispute" | "unchecked";
interface OwedRow { school_id: string; kind: OwedKind; person: string; amount_cents: number; currency: string }
export interface Owed { kind: OwedKind; currency: string; count: number; cents?: number; people?: string[]; schoolId?: string; schoolName?: string }

const missing = (e: { code?: string } | null) => !!e && (e.code === "PGRST202" || e.code === "42883");

function sum(rows: OwedRow[], key: (r: OwedRow) => string, people: boolean, amounts = true): Owed[] {
  const by = new Map<string, Owed>();
  for (const r of rows) {
    const o = by.get(key(r)) ?? { kind: r.kind, currency: r.currency.toUpperCase(), count: 0, ...(amounts ? { cents: 0 } : {}), ...(people ? { people: [] } : {}) };
    o.count++;
    if (o.cents !== undefined) o.cents += Number(r.amount_cents);
    if (o.people && o.people.length < 5 && !o.people.includes(r.person)) o.people.push(r.person);
    by.set(key(r), o);
  }
  return [...by.values()];
}

/** What stops this school from being deleted. `details`: names and amounts (its own admins and super admins only). Throws when it can't be read. */
export async function owedBySchool(schoolId: string, details: boolean): Promise<Owed[]> {
  const { data, error } = await supabaseAdmin.rpc("sq_money_owed", { p_school: schoolId }).neq("kind", "balance").limit(1000);
  if (missing(error)) return []; // school-money-records.sql not run yet: as before
  if (error) throw new Error(error.message);
  return sum((data ?? []) as OwedRow[], (r) => `${r.kind} ${r.currency}`, details, details);
}

/** What is open between this person and any school, per school. Throws when it can't be read. */
export async function owedByPerson(userId: string): Promise<Owed[]> {
  const { data, error } = await supabaseAdmin.rpc("sq_money_owed", { p_user: userId }).limit(1000);
  if (missing(error)) return [];
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as OwedRow[];
  const ids = [...new Set(rows.map((r) => r.school_id))];
  const names = new Map((ids.length ? must(await supabaseAdmin.from("schools").select("id, name").in("id", ids)) ?? [] : []).map((s) => [s.id as string, s.name as string]));
  return ids.flatMap((id) => sum(rows.filter((r) => r.school_id === id), (r) => `${r.kind} ${r.currency}`, false).map((o) => ({ ...o, schoolId: id, schoolName: names.get(id) ?? "" })));
}

/** Answers 409 with what is owed (503 when it can't be read) and says true, or false when nothing is in the way. */
export async function refuseSchoolOwesMoney(res: Response, schoolId: string, details: boolean): Promise<boolean> {
  try {
    const owed = await owedBySchool(schoolId, details);
    if (!owed.length) return false;
    res.status(409).json({ code: "money_owed", owed, error: "This school still owes or holds money. Settle it first, then delete the school." });
  } catch (err) {
    logger.error({ err: (err as Error)?.message, schoolId }, "couldn't check what a school owes before deleting it");
    res.status(503).json({ code: "money_unknown", error: "Couldn't check whether this school still owes money. Nothing was changed." });
  }
  return true;
}
