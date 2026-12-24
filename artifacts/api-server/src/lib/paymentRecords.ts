import { supabaseAdmin } from "./supabase";

/**
 * What deleting an account would take out of a school's books: payments and
 * refunds on their tuition account (not voided ones), and application fees
 * they paid (the P&L reads a fee from the application, which goes with the
 * account). `schoolId` null counts every school: the platform's delete
 * empties them all.
 *
 * A count that failed is never "nothing": that would delete the books
 * without asking. Only a database without the table or column (its SQL file
 * not run yet) has nothing to ask about.
 */
export async function paymentRecordsOf(
  userId: string,
  schoolId: string | null
): Promise<{ ok: true; count: number; schoolIds: string[] } | { ok: false; error: string }> {
  const notThere = (e: { code?: string } | null) => !!e && ["42P01", "PGRST205", "42703", "PGRST204"].includes(e.code ?? "");
  let ledger = supabaseAdmin.from("tuition_ledger_entries").select("school_id").eq("student_id", userId).in("kind", ["payment", "refund"]).is("voided_at", null).limit(5000);
  let fees = supabaseAdmin.from("student_applications").select("school_id").eq("applicant_id", userId).eq("fee_status", "paid").gt("fee_amount_cents", 0).limit(5000);
  if (schoolId) {
    ledger = ledger.eq("school_id", schoolId);
    fees = fees.eq("school_id", schoolId);
  }
  const [l, f] = await Promise.all([ledger, fees]);
  for (const r of [l, f]) {
    if (r.error && !notThere(r.error)) return { ok: false, error: r.error.message };
    if (!r.error && !Array.isArray(r.data)) return { ok: false, error: "no answer" };
  }
  const rows = [...(l.error ? [] : l.data ?? []), ...(f.error ? [] : f.data ?? [])] as { school_id: string | null }[];
  return { ok: true, count: rows.length, schoolIds: Array.from(new Set(rows.map((r) => r.school_id).filter((s): s is string => !!s))) };
}
