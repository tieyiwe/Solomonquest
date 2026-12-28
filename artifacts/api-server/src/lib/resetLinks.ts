import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * The link in a "Forgot password?" e-mail works for ten minutes. How long
 * the sign-in service's own links last is one setting for all of them, and
 * the set-up link of a newly admitted student needs longer. So the e-mail
 * carries the service's one-time token locked in ours: only this server can
 * open it, and it doesn't after ten minutes. Still once only: the service
 * ends its token when it is used, or when a newer one is made.
 */
export const RESET_LINK_MINUTES = 10;

let key: Buffer | null = null;
function lockKey(): Buffer {
  if (!key) {
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SVC_KEY;
    // Without it nothing works anyway: a key nobody else knows.
    key = serviceKey ? Buffer.from(hkdfSync("sha256", serviceKey, "", "reset-links:v1", 32)) : randomBytes(32);
  }
  return key;
}

export function lockResetToken(hashedToken: string, now = Date.now()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", lockKey(), iv);
  const text = JSON.stringify([now + RESET_LINK_MINUTES * 60_000, hashedToken]);
  const ct = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64url");
}

/** The sign-in service's token, or null: too late, or not one of ours. */
export function openResetToken(value: unknown, now = Date.now()): string | null {
  if (typeof value !== "string" || value.length < 40 || value.length > 1000) return null;
  try {
    const buf = Buffer.from(value, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", lockKey(), buf.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(buf.subarray(12, 28));
    const [until, token] = JSON.parse(Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8")) as [number, string];
    return now < until ? token : null;
  } catch {
    return null;
  }
}
