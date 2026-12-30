import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { must } from "./must";
import { dayIn, schoolZone } from "./schoolDay";
import { buildFlexibleInstallmentRow, buildInstallmentRows } from "./programTuition";

/**
 * A charge is written in two steps: the charge, then its installments. When
 * the second one failed and taking the first back failed too (or the answer
 * was lost), a charge without installments stayed: it reads as "nothing left
 * to pay", and every later try found it and left it alone, so the student was
 * never billed. Whoever finds a charge that exists calls this first: the
 * missing installments are written now. (Two at once: the database keeps one
 * row per charge and number.) Throws when it can't tell or can't write.
 */
export async function finishCharge(paymentId: string): Promise<void> {
  const charge = must(await supabaseAdmin
    .from("tuition_payments")
    .select("id, school_id, amount_cents, payment_method, installment_count, status, created_at, tuition_plans(*), tuition_installments(id)")
    .eq("id", paymentId)
    .maybeSingle()) as Record<string, unknown> | null;
  if (!charge || charge.status !== "pending" || ((charge.tuition_installments as unknown[] | null) ?? []).length > 0) return;
  const amount = Number(charge.amount_cents ?? 0);
  if (!(amount > 0)) return;
  const plan = charge.tuition_plans as { balance_due_date?: string | null } | null;
  const rows = charge.payment_method === "flexible"
    ? [buildFlexibleInstallmentRow(paymentId, amount, plan?.balance_due_date)]
    : buildInstallmentRows(paymentId, amount, charge.payment_method === "installments" ? Number(charge.installment_count ?? 1) : 1, dayIn(await schoolZone(charge.school_id as string), String(charge.created_at)));
  const { error } = await supabaseAdmin.from("tuition_installments").insert(rows);
  if (error && error.code !== "23505") throw new Error(error.message);
  logger.warn({ paymentId, installments: rows.length }, "[tuition] a charge had no installments: written now");
}
