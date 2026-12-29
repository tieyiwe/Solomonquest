import { Router, type IRouter, type NextFunction, type Response } from "express";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType } from "docx";
import multer from "multer";
import { FILE_NAMES, tidyFileName } from "../lib/uploadLimits";
import { PdfRefused, pdfText } from "../lib/pdfText";
import { logger } from "../lib/logger";

const router: IRouter = Router();
const upload = multer({ ...FILE_NAMES, storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

// The Word file is made on the server's own thread: more lines than a long book are refused.
const MAX_LINES = 20_000;

/** Before the file is taken in: 20 MB from anybody signed in was read into memory first. */
function convertersOnly(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const role = req.userRole;
  if (role !== "teacher" && role !== "admin" && role !== "super_admin") {
    res.status(403).json({ error: "Only teachers and admins can convert files" });
    return;
  }
  next();
}

// POST /convert/pdf-to-docx
// Accepts a PDF file, returns a DOCX file download
router.post(
  "/convert/pdf-to-docx",
  requireAuth,
  convertersOnly,
  upload.single("file"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    if (!req.file) {
      res.status(400).json({ error: "No file uploaded" });
      return;
    }

    // The mimetype is whatever the client claimed; also require the PDF
    // magic bytes so arbitrary uploads never reach the parser.
    if (
      req.file.mimetype !== "application/pdf" ||
      req.file.buffer.subarray(0, 5).toString("latin1") !== "%PDF-"
    ) {
      res.status(400).json({ error: "Only PDF files are supported" });
      return;
    }

    try {
      const parsed = await pdfText(req.file.buffer);
      const rawText = parsed.text;

      // Split into lines, create paragraphs
      const lines = rawText.split("\n");
      if (lines.length > MAX_LINES) throw new PdfRefused("pdf_too_big", "This PDF is too large to convert. Try a shorter one, or split it.");

      const docParagraphs = lines.map((line) => {
        const trimmed = line.trim();
        if (!trimmed) {
          return new Paragraph({ children: [new TextRun("")], spacing: { after: 80 } });
        }
        return new Paragraph({
          children: [new TextRun({ text: trimmed, size: 24 })],
          spacing: { after: 80 },
          alignment: AlignmentType.LEFT,
        });
      });

      const originalName = tidyFileName(req.file.originalname).replace(/\.pdf$/i, "");

      const doc = new Document({
        sections: [
          {
            properties: {},
            children: [
              new Paragraph({
                text: `Converted from: ${originalName}`,
                heading: HeadingLevel.HEADING_3,
                spacing: { after: 200 },
              }),
              new Paragraph({
                children: [
                  new TextRun({
                    text: `Pages: ${parsed.pages} · Converted on ${new Date().toLocaleDateString()}`,
                    italics: true,
                    size: 20,
                    color: "888888",
                  }),
                ],
                spacing: { after: 400 },
              }),
              ...docParagraphs,
            ],
          },
        ],
      });

      const buffer = await Packer.toBuffer(doc);
      const filename = `${originalName}.docx`;
      // The raw upload name went straight into the header: Node throws on
      // any non-Latin-1 character (so "Résumé.pdf" 500'd after the work was
      // done) and a quote broke the header value. Send an ASCII fallback
      // plus the RFC 5987 UTF-8 form.
      const asciiName = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");

      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`
      );
      res.send(buffer);
    } catch (err) {
      if (err instanceof PdfRefused) {
        res.status(err.code === "pdf_busy" ? 503 : 400).json({ error: err.message, code: err.code });
        return;
      }
      logger.error({ err }, "pdf conversion failed");
      res.status(500).json({ error: "The PDF could not be converted. Please try again." });
    }
  }
);

export default router;
