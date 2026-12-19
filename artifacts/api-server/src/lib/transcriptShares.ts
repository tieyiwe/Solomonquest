/**
 * Transcript share codes (transcript-shares.sql).
 *
 * A student (or an admin of their school) creates a share code and hands it
 * to whoever needs to see the transcript — a university, an employer. The
 * public verify page takes only that code. Codes are random, expire, can be
 * revoked, and only their hash is stored.
 */
import { createHash, randomInt } from "node:crypto";

/**
 * 32 symbols, without the look-alikes 0/O and 1/I. 8 symbols = 40 bits of
 * entropy; with the per-IP rate limit on POST /transcripts/verify, guessing
 * a live code is out of reach.
 */
export const SHARE_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const SHARE_CODE_LENGTH = 8;

export const SHARE_DEFAULT_DAYS = 30;
export const SHARE_MAX_DAYS = 365;
export const SHARE_LABEL_MAX = 120;
/** Live (unexpired, unrevoked) shares one student may hold at a time. */
export const SHARE_MAX_ACTIVE = 25;

/** A new random code, grouped for reading: "K7P2-XM9Q". */
export function generateShareCode(): string {
  let raw = "";
  for (let i = 0; i < SHARE_CODE_LENGTH; i++) raw += SHARE_CODE_ALPHABET[randomInt(SHARE_CODE_ALPHABET.length)];
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/**
 * The canonical form of a code as typed: upper case, dashes/spaces dropped.
 * Null when it can't be a code (wrong length or characters), so obviously
 * bad input never reaches the database.
 */
export function normalizeShareCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const s = input.toUpperCase().replace(/[\s\-_.]/g, "");
  if (s.length !== SHARE_CODE_LENGTH) return null;
  for (const ch of s) if (!SHARE_CODE_ALPHABET.includes(ch)) return null;
  return s;
}

/**
 * What is stored. A plain SHA-256: the code only guards data held in the
 * same database, so a keyed hash would add nothing for someone who can read
 * the table, while the codes stay useless to anyone reading a backup or log
 * of this column alone.
 */
export function hashShareCode(normalized: string): string {
  return createHash("sha256").update(`sq-transcript-share:${normalized}`).digest("hex");
}

/** Requested lifetime in whole days, clamped to 1..365; default 30. */
export function shareLifetimeDays(input: unknown): number | null {
  if (input === undefined || input === null || input === "") return SHARE_DEFAULT_DAYS;
  const n = typeof input === "number" ? input : typeof input === "string" ? Number(input) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > SHARE_MAX_DAYS) return null;
  return n;
}
