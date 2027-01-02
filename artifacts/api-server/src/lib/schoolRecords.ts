import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { METHOD_LABEL, toCsvCell, type PaymentMethod } from "./tuitionLedgerCore";

/**
 * The books of a school deleted for good (school-money-records.sql): kept by
 * purge_school in the same transaction, for its former owner and super admins.
 */
/** How long they are kept: then the scheduled work deletes them. */
export const SCHOOL_RECORDS_YEARS = 7;

export const BOOK_SECTIONS = ["payments", "charges", "fees", "admission", "donations", "expenses", "balances", "disputes"] as const;
export type BookSection = (typeof BOOK_SECTIONS)[number];
export const isBookSection = (s: unknown): s is BookSection => (BOOK_SECTIONS as readonly unknown[]).includes(s);

/** Column title and the field it shows. A field ending in "ents" is money, in cents. */
const COLUMNS: Record<BookSection, [string, string][]> = {
  payments: [["Date", "date"], ["Receipt", "receipt"], ["Name", "name"], ["Type", "type"], ["Label", "label"], ["Method", "method"], ["Reference", "reference"], ["Currency", "currency"], ["Amount", "cents"], ["Status", "status"], ["Void reason", "voidReason"]],
  charges: [["Date", "date"], ["Name", "name"], ["For", "for"], ["Currency", "currency"], ["Amount", "cents"], ["Installments", "installments"], ["Status", "status"]],
  fees: [["Date", "date"], ["Name", "name"], ["For", "for"], ["Method", "method"], ["Reference", "reference"], ["Currency", "currency"], ["Amount", "cents"], ["Refunded", "refundedCents"]],
  admission: [["Date", "date"], ["Paid by", "name"], ["Student", "student"], ["Method", "method"], ["Reference", "reference"], ["Currency", "currency"], ["Amount", "cents"], ["Refunded", "refundedCents"], ["Status", "status"]],
  donations: [["Date", "date"], ["Name", "name"], ["Method", "method"], ["Reference", "reference"], ["Currency", "currency"], ["Amount", "cents"], ["Refunded", "refundedCents"], ["Status", "status"]],
  expenses: [["Date", "date"], ["Category", "for"], ["Description", "label"], ["Currency", "currency"], ["Amount", "cents"]],
  balances: [["Name", "name"], ["Currency", "currency"], ["Billed", "billedCents"], ["Paid", "paidCents"], ["Discounts", "discountCents"], ["Still owed", "cents"]],
  disputes: [["Date", "date"], ["Name", "name"], ["For", "for"], ["Reason", "label"], ["Currency", "currency"], ["Amount", "cents"], ["Status", "status"]],
};

export type BookRow = Record<string, unknown>;

export function booksCsv(section: BookSection, rows: BookRow[]): string {
  const cols = COLUMNS[section];
  const cell = (row: BookRow, f: string) => {
    const v = row[f];
    if (v === null || v === undefined) return "";
    if (/cents$/i.test(f)) return (Number(v) / 100).toFixed(2);
    if (f === "method") return METHOD_LABEL[(v === "stripe" || v === "card" ? "online" : v) as PaymentMethod] ?? String(v);
    return v as string | number;
  };
  // With a mark at the start, so Excel reads the accents in names.
  return "\ufeff" + [cols.map((c) => c[0]), ...rows.map((r) => cols.map(([, f]) => cell(r, f)))].map((r) => r.map(toCsvCell).join(",")).join("\r\n");
}

const PAGE = 1000;
/** All rows of a section, however many: `page` reads one part of them. */
async function all(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<BookRow[]> {
  const out: BookRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as { row: BookRow }[];
    out.push(...rows.map((r) => r.row));
    if (rows.length < PAGE) return out;
  }
}

/** A living (or archived) school's books, as they would be kept. Null: school-money-records.sql hasn't run. */
export async function liveBooks(schoolId: string, section: BookSection): Promise<BookRow[] | null> {
  try {
    return await all((from, to) => supabaseAdmin.rpc("sq_school_books", { p_school: schoolId, p_section: section }).order("n").range(from, to));
  } catch (err) {
    if (/sq_school_books/.test((err as Error).message) && /schema cache|does not exist|could not find/i.test((err as Error).message)) return null;
    throw err;
  }
}

export const keptBooks = (recordId: string, section: BookSection): Promise<BookRow[]> =>
  all((from, to) => supabaseAdmin.from("school_money_record_rows").select("row").eq("record_id", recordId).eq("section", section).order("n").range(from, to));

/** Records of a school deleted before this moment are over (seven years ago; on 29 February, from the 28th). */
export function schoolRecordsOver(now = new Date()): string {
  const before = new Date(now);
  before.setUTCFullYear(before.getUTCFullYear() - SCHOOL_RECORDS_YEARS);
  // 29 February in a year without one becomes 1 March: records of that day went a day early.
  if (before.getUTCDate() !== now.getUTCDate()) before.setUTCDate(0);
  return before.toISOString();
}

/** Deletes the records kept for SCHOOL_RECORDS_YEARS (the daily clean-up; a missing table is fine). */
export async function pruneSchoolRecords(): Promise<void> {
  const { error } = await supabaseAdmin.from("school_money_records").delete().lt("deleted_at", schoolRecordsOver());
  if (error) logger.warn({ err: error.message }, "[retention] school money records cleanup skipped");
}
