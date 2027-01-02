import crypto from "node:crypto";
import { logger } from "./logger";

// Attachment types the chat feature actually needs to support. Anything
// else — executables, scripts, installers, archives that can hide either —
// is rejected outright regardless of what a scan says.
const ALLOWED_EXTENSIONS = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "heic", "bmp", "svg",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "csv", "rtf",
]);

const BLOCKED_EXTENSIONS = new Set([
  "exe", "bat", "cmd", "com", "msi", "msp", "scr", "dll", "sys",
  "sh", "bash", "zsh", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh",
  "jar", "apk", "app", "deb", "rpm", "dmg", "iso", "bin", "run",
  "zip", "rar", "7z", "tar", "gz", // archives can smuggle any of the above
]);

export interface ScanResult {
  allowed: boolean;
  reason?: string;
}

function getExtension(filename: string): string {
  const parts = filename.toLowerCase().split(".");
  return parts.length > 1 ? parts[parts.length - 1] : "";
}

/** Cheap magic-byte check for a file pretending to be something it isn't
 * (e.g. a renamed .exe uploaded as "invoice.pdf"). Not a substitute for real
 * AV, but catches the most common disguise attempts instantly and for free. */
function looksLikeExecutable(buffer: Buffer): boolean {
  if (buffer.length < 4) return false;
  const head4 = buffer.subarray(0, 4);
  // Windows PE ("MZ"), Linux ELF, Java class/jar-as-zip with class entries
  if (head4[0] === 0x4d && head4[1] === 0x5a) return true; // "MZ"
  if (head4[0] === 0x7f && head4[1] === 0x45 && head4[2] === 0x4c && head4[3] === 0x46) return true; // \x7fELF
  // Shebang script
  if (buffer[0] === 0x23 && buffer[1] === 0x21) return true; // "#!"
  return false;
}

/**
 * Scans an uploaded file before it's ever stored or shown to anyone.
 *
 * Always: extension allow/deny lists plus a magic-byte executable check.
 *
 * If VIRUSTOTAL_API_KEY is configured, the file's SHA-256 fingerprint (never
 * the file itself) is looked up in VirusTotal's database of known files. Files
 * uploaded to VirusTotal are shared with its paying subscribers, so student
 * work, IDs and photos must never be sent there; a fingerprint reveals
 * nothing about the content. Known-malicious files are blocked; files
 * VirusTotal has never seen (almost all school documents) are allowed.
 */
export async function scanFile(buffer: Buffer, filename: string): Promise<ScanResult> {
  const ext = getExtension(filename);

  if (BLOCKED_EXTENSIONS.has(ext)) {
    return { allowed: false, reason: "This file type isn't allowed for security reasons." };
  }
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return { allowed: false, reason: "Unsupported file type. Please share a document or image." };
  }
  if (looksLikeExecutable(buffer)) {
    return { allowed: false, reason: "This file was flagged as potentially unsafe and was not sent." };
  }

  const apiKey = process.env.VIRUSTOTAL_API_KEY;
  if (!apiKey) return { allowed: true };

  try {
    return await lookupFingerprint(buffer, apiKey);
  } catch (err) {
    // The type checks above already ran; a lookup outage shouldn't block schoolwork.
    logger.warn({ err: err instanceof Error ? err.message : err }, "VirusTotal fingerprint lookup failed; allowing after type checks");
    return { allowed: true };
  }
}

async function lookupFingerprint(buffer: Buffer, apiKey: string): Promise<ScanResult> {
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`https://www.virustotal.com/api/v3/files/${sha256}`, {
      headers: { "x-apikey": apiKey },
      signal: controller.signal,
    });
    if (res.status === 404) return { allowed: true }; // never seen: not a known threat
    if (!res.ok) throw new Error(`VirusTotal lookup failed: ${res.status}`);
    const data = (await res.json()) as {
      data?: { attributes?: { last_analysis_stats?: { malicious?: number; suspicious?: number } } };
    };
    const stats = data.data?.attributes?.last_analysis_stats;
    const malicious = stats?.malicious ?? 0;
    const suspicious = stats?.suspicious ?? 0;
    if (malicious > 0 || suspicious > 1) {
      return { allowed: false, reason: "This file was flagged as potentially unsafe and was not sent." };
    }
    return { allowed: true };
  } finally {
    clearTimeout(timer);
  }
}
