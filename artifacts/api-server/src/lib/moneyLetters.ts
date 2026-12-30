import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { again, must, notThere } from "./must";

/**
 * Receipts and refund letters that survive a restart (receipt-emails.sql).
 *
 * The letter is noted as 'due' in the very write that records the money, and
 * taken ('sent:<a name of its own>') just before it goes out: whoever takes it
 * sends it, once. The hourly work sends what is still due (sendDueLetters). A
 * server that stops between the taking and the mail loses that one letter:
 * better than writing to somebody twice about money.
 */
export const DUE = "due";
type Letter = { table: "tuition_ledger_entries"; column: "receipt_mail"; id: string } | { table: "admission_payments"; column: "received_mail" | "returned_mail"; id: string };

/** The write was refused because receipt-emails.sql hasn't run: nothing was written. */
export const noMailColumn = (err: { code?: string; message?: string } | null | undefined): boolean => notThere(err?.code) && /_mail\b/.test(err?.message ?? "");

/** Taken with the answer lost, and not known since. */
const unsure = new Map<string, Letter & { mine: string }>();

const markOf = async (l: Letter): Promise<unknown> => {
  const row = must(await supabaseAdmin.from(l.table).select("*").eq("id", l.id).maybeSingle()) as Record<string, unknown> | null;
  return row?.[l.column];
};

/** Is this letter ours to send now? `mark` as read with the record; without one there is nothing to take (as before). */
export async function takeLetter(l: Letter, mark: string | null | undefined): Promise<boolean> {
  if (mark == null) return true;
  if (mark !== DUE) return false;
  const mine = `sent:${randomUUID()}`;
  const { data, error } = await supabaseAdmin.from(l.table).update({ [l.column]: mine }).eq("id", l.id).eq(l.column, DUE).select("id").maybeSingle();
  if (!error) return !!data;
  // It can be done, and only the answer lost.
  try {
    return (await again(() => markOf(l))) === mine;
  } catch (err) {
    unsure.set(mine, { ...l, mine });
    throw err;
  }
}

/** Nobody to write to: not asked again. */
export async function noLetter(l: Letter): Promise<void> {
  await supabaseAdmin.from(l.table).update({ [l.column]: "none" }).eq("id", l.id).eq(l.column, DUE);
}

/** Letters whose taking was never answered are due again, if they were taken at all. */
export async function giveBackUnsure(): Promise<void> {
  for (const [key, l] of unsure) {
    const { error } = await supabaseAdmin.from(l.table).update({ [l.column]: DUE }).eq("id", l.id).eq(l.column, l.mine);
    if (error) return;
    unsure.delete(key);
  }
}

/** Left for whoever recorded the money; after three days it is history. */
const WAIT_MS = 10 * 60_000, KEEP_MS = 3 * 86_400_000;

/** The hourly job: letters whose server stopped before they went out. */
export async function sendDueLetters(now = Date.now()): Promise<number> {
  const { isSmtpConfigured } = await import("./email");
  if (!isSmtpConfigured()) return 0;
  await giveBackUnsure();
  const from = new Date(now - KEEP_MS).toISOString(), to = new Date(now - WAIT_MS).toISOString();
  const [receipts, deposits] = await Promise.all([
    supabaseAdmin.from("tuition_ledger_entries").select("*").eq("receipt_mail", DUE).is("voided_at", null).gte("recorded_at", from).lte("recorded_at", to).order("recorded_at", { ascending: false }).limit(200),
    supabaseAdmin.from("admission_payments").select("*").or(`and(received_mail.eq.${DUE},paid_at.gte.${from},paid_at.lte.${to}),and(returned_mail.eq.${DUE},updated_at.gte.${from},updated_at.lte.${to})`).order("updated_at", { ascending: false }).limit(200),
  ]);
  if (notThere((receipts.error ?? deposits.error)?.code)) return 0;
  const { sendPaymentConfirmation } = await import("./paymentConfirmation");
  const { sendDepositLetters } = await import("./admissionPayments");
  let sent = 0;
  for (const e of must(receipts) ?? []) if (await sendPaymentConfirmation(e)) sent++;
  for (const p of must(deposits) ?? []) sent += await sendDepositLetters(p);
  if (sent) logger.warn({ sent }, "[letters] receipts or refund letters a restart had cut off were sent");
  return sent;
}
