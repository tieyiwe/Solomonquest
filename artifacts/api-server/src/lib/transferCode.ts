import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "crypto";
import { supabaseAdmin } from "./supabase";
import { must } from "./must";
import { logger } from "./logger";

/**
 * A school's transfer code (ownership-transfer.sql, routes/ownership-transfer.ts).
 *
 * The owner gives it, by hand, only to the person they hand the school to;
 * that person types it (with their own password) to accept the transfer.
 * So taking over a school needs the owner's session AND the code the owner
 * shared AND the new owner's own password and confirmed email.
 *
 *  - 10 symbols from a 31-letter alphabet without look-alikes (no 0/O, 1/I/L),
 *    shown XXXX-XXXX-XX: about 49.5 bits, and only five tries per transfer.
 *  - Stored encrypted (AES-256-GCM, a fresh IV each time, the school's id as
 *    associated data so a stored code can't be moved to another school). The
 *    key is TRANSFER_CODE_KEY: 32 random bytes, base64 (`openssl rand -base64
 *    32`) or 64 hex digits. Without it transfers are refused (fail closed).
 *  - Versioned: every new code is version + 1, and an accept counts only for
 *    the version it checked (complete_ownership_transfer), so a code replaced
 *    a moment ago stops working at once, even for a request already running.
 */

export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 10;
const CIPHER_PREFIX = "v1:";

/** Said to the caller (no setting names: lesson "errors that tell a caller how the server is set up"). */
export const TRANSFER_KEY_MISSING = {
  code: "transfer_key_missing",
  error: "School transfers are switched off on this platform for now. Ask the platform team.",
};

export class TransferKeyMissing extends Error {
  constructor() {
    super("TRANSFER_CODE_KEY is not set");
  }
}

let warnedBadKey = false;
/** The 32-byte key, or null when it's missing or malformed (logged once, never shown). */
let warnedMissingKey = false;
export function transferKey(): Buffer | null {
  const raw = (process.env.TRANSFER_CODE_KEY ?? "").trim();
  if (!raw) {
    if (!warnedMissingKey) {
      warnedMissingKey = true;
      logger.error("[transfer-code] TRANSFER_CODE_KEY is not set (openssl rand -base64 32); school transfers are refused until it is");
    }
    return null;
  }
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, "hex");
  else if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) {
    const b = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (b.length === 32) key = b;
  }
  if (!key || key.length !== 32) {
    if (!warnedBadKey) {
      warnedBadKey = true;
      logger.error("[transfer-code] TRANSFER_CODE_KEY must be 32 bytes (openssl rand -base64 32); school transfers are refused until it is fixed");
    }
    return null;
  }
  return key;
}

/** A new code, XXXX-XXXX-XX (unbiased: bytes past the last full alphabet round are skipped). */
export function newTransferCode(): string {
  const n = CODE_ALPHABET.length;
  const limit = 256 - (256 % n);
  let out = "";
  while (out.length < CODE_LENGTH) {
    for (const b of randomBytes(32)) {
      if (b >= limit) continue;
      out += CODE_ALPHABET[b % n];
      if (out.length === CODE_LENGTH) break;
    }
  }
  return formatCode(out);
}

export function formatCode(bare: string): string {
  return `${bare.slice(0, 4)}-${bare.slice(4, 8)}-${bare.slice(8)}`;
}

/** What someone typed, as the bare 10 symbols (spaces, dashes and case ignored), or null. */
export function normalizeTransferCode(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 64) return null;
  const bare = input.toUpperCase().replace(/[\s-]+/g, "");
  if (bare.length !== CODE_LENGTH) return null;
  for (const ch of bare) if (!CODE_ALPHABET.includes(ch)) return null;
  return bare;
}

export function encryptCode(schoolId: string, code: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`school:${schoolId}`));
  const ct = Buffer.concat([cipher.update(code.replace(/-/g, ""), "utf8"), cipher.final()]);
  return CIPHER_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64");
}

/** The bare code, or null when it can't be decrypted (another key, another school, damaged). */
export function decryptCode(schoolId: string, stored: string, key: Buffer): string | null {
  try {
    if (!stored.startsWith(CIPHER_PREFIX)) return null;
    const buf = Buffer.from(stored.slice(CIPHER_PREFIX.length), "base64");
    if (buf.length < 12 + 16 + CODE_LENGTH) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
    decipher.setAAD(Buffer.from(`school:${schoolId}`));
    decipher.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

interface CodeRow {
  school_id: string;
  code_cipher: string;
  version: number;
  created_at: string;
  spent_at: string | null;
  revealed_at: string | null;
}

export interface CodeInfo {
  exists: boolean;
  createdAt: string | null;
  revealedAt: string | null;
}

async function readRow(schoolId: string): Promise<CodeRow | null> {
  const { data, error } = await supabaseAdmin
    .from("school_transfer_codes")
    .select("school_id, code_cipher, version, created_at, spent_at, revealed_at")
    .eq("school_id", schoolId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as CodeRow | null) ?? null;
}

/** Whether the school has a live code (not spent), without decrypting it. */
export async function codeInfo(schoolId: string): Promise<CodeInfo> {
  const row = await readRow(schoolId);
  if (!row || row.spent_at) return { exists: false, createdAt: null, revealedAt: null };
  return { exists: true, createdAt: row.created_at, revealedAt: row.revealed_at };
}

/**
 * Replaces the school's code with a new one (version + 1) and returns it.
 * `onlyIfMissing`: keep a live code that is already there (first use).
 */
async function writeCode(schoolId: string, actor: string | null, onlyIfMissing: boolean): Promise<{ code: string; version: number; created: boolean }> {
  const key = transferKey();
  if (!key) throw new TransferKeyMissing();
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await readRow(schoolId);
    if (row && !row.spent_at && onlyIfMissing) {
      const code = decryptCode(schoolId, row.code_cipher, key);
      if (code) return { code: formatCode(code), version: row.version, created: false };
      // Unreadable (the key changed): replace it below.
      logger.warn({ schoolId }, "[transfer-code] stored code can't be decrypted with the current key; making a new one");
    }
    const code = newTransferCode();
    const cipher = encryptCode(schoolId, code, key);
    const now = new Date().toISOString();
    if (!row) {
      const { error } = await supabaseAdmin
        .from("school_transfer_codes")
        .insert({ school_id: schoolId, code_cipher: cipher, version: 1, created_at: now, created_by: actor, spent_at: null, revealed_at: null });
      if (!error) return { code, version: 1, created: true };
      if (error.code !== "23505") throw new Error(error.message);
      continue; // someone made one at the same moment: read it again
    }
    // Compare-and-set on the version: two new codes at once can't both win,
    // and a code replaced in between is never handed out as current.
    const { data, error } = await supabaseAdmin
      .from("school_transfer_codes")
      .update({ code_cipher: cipher, version: row.version + 1, created_at: now, created_by: actor, spent_at: null, revealed_at: null })
      .eq("school_id", schoolId)
      .eq("version", row.version)
      .select("version")
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (data) return { code, version: row.version + 1, created: true };
  }
  throw new Error("Could not store a new transfer code (busy); try again.");
}

/** The current code, made now when there is none (first use, or after a completed transfer). */
export function currentOrNewCode(schoolId: string, actor: string | null) {
  return writeCode(schoolId, actor, true);
}

/** A new code; the old one stops working at once. */
export function regenerateCode(schoolId: string, actor: string | null) {
  return writeCode(schoolId, actor, false);
}

export async function markRevealed(schoolId: string, version: number): Promise<void> {
  // Before the code is shown, and never shown when it can't be noted: the owner's card says when it was last seen.
  must(await supabaseAdmin.from("school_transfer_codes").update({ revealed_at: new Date().toISOString() }).eq("school_id", schoolId).eq("version", version));
}

/**
 * Checks a typed code against the school's live code. `version` is what the
 * accept must present to complete_ownership_transfer.
 */
export async function checkCode(schoolId: string, typed: unknown): Promise<{ ok: true; version: number } | { ok: false }> {
  const key = transferKey();
  if (!key) throw new TransferKeyMissing();
  const bare = normalizeTransferCode(typed);
  const row = await readRow(schoolId);
  if (!bare || !row || row.spent_at) return { ok: false };
  const stored = decryptCode(schoolId, row.code_cipher, key);
  if (!stored || stored.length !== bare.length) return { ok: false };
  return timingSafeEqual(Buffer.from(stored), Buffer.from(bare)) ? { ok: true, version: row.version } : { ok: false };
}
