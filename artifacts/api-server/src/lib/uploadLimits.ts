import multer from "multer";
import type { RequestHandler } from "express";
import { controls } from "./platformControls";

/**
 * Size limit for files uploaded through the API (assignment submissions and
 * chat attachments). At most 10 MB, to slow Supabase Storage growth and
 * because each passes through memory; Advanced Settings can make it less.
 * The browser checks the same limit first (src/lib/uploadPolicy.ts).
 */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

/**
 * How multer reads a file's name. Browsers send it as UTF-8; multer takes it
 * for Latin-1 unless told: "Redação.pdf" was kept, shown and e-mailed as
 * "RedaÃ§Ã£o.pdf".
 */
export const FILE_NAMES = { defParamCharset: "utf8" } as const;
const NAME_MAX = 150;
/** The name as people may see it: accents in one piece (a Mac sends them apart), nothing invisible that turns the text around, not endless. */
export function tidyFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = name.normalize("NFC").replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim() || "file";
  const all = [...clean];
  if (all.length <= NAME_MAX) return clean;
  const ext = /\.[^.\s]{1,10}$/.exec(clean)?.[0] ?? "";
  return all.slice(0, NAME_MAX - ext.length - 1).join("") + "…" + ext;
}

const parsers = new Map<number, multer.Multer>();
function parserFor(mb: number): multer.Multer {
  let p = parsers.get(mb);
  if (!p) parsers.set(mb, (p = multer({ ...FILE_NAMES, storage: multer.memoryStorage(), limits: { fileSize: mb * 1024 * 1024 } })));
  return p;
}

/**
 * multer's single-file parser, but an oversized file answers
 * 413 { error: "Files can be at most 10 MB" } instead of falling through to
 * the global error handler as an opaque 500 "File too large".
 */
export function singleAttachment(field: string): RequestHandler {
  return (req, res, next) => {
    controls().then(({ maxUploadSizeMb: mb }) => {
      parserFor(mb).single(field)(req, res, (err?: unknown) => {
        if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
          res.status(413).json({ error: `Files can be at most ${mb} MB`, code: "file_too_big", maxMb: mb });
          return;
        }
        if (req.file) req.file.originalname = tidyFileName(req.file.originalname);
        next(err as Error | undefined);
      });
    }, next);
  };
}
