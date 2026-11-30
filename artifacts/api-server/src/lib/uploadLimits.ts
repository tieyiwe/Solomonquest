import multer from "multer";
import type { RequestHandler } from "express";

/**
 * Size limit for files uploaded through the API (assignment submissions and
 * chat attachments). Kept at 10 MB to slow Supabase Storage growth; the
 * browser checks the same limit first (src/lib/uploadPolicy.ts).
 */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_MAX_LABEL = "10 MB";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: ATTACHMENT_MAX_BYTES } });

/**
 * multer's single-file parser, but an oversized file answers
 * 413 { error: "Files can be at most 10 MB" } instead of falling through to
 * the global error handler as an opaque 500 "File too large".
 */
export function singleAttachment(field: string): RequestHandler {
  const handler = upload.single(field);
  return (req, res, next) => {
    handler(req, res, (err?: unknown) => {
      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        res.status(413).json({ error: `Files can be at most ${ATTACHMENT_MAX_LABEL}` });
        return;
      }
      next(err as Error | undefined);
    });
  };
}
