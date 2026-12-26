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

const parsers = new Map<number, multer.Multer>();
function parserFor(mb: number): multer.Multer {
  let p = parsers.get(mb);
  if (!p) parsers.set(mb, (p = multer({ storage: multer.memoryStorage(), limits: { fileSize: mb * 1024 * 1024 } })));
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
        next(err as Error | undefined);
      });
    }, next);
  };
}
