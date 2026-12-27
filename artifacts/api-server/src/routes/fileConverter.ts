import { Router, type IRouter } from "express";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType } from "docx";
import { PDFParse } from "pdf-parse";

// pdf-parse v2 is class-based (the v1 `pdfParse(buffer)` function is gone).
async function pdfParse(buf: Buffer): Promise<{ text: string; numpages: number }> {
  const parser = new PDFParse({ data: buf });
  try {
    const r = await parser.getText();
    return { text: r.text, numpages: r.total };
  } finally {
    await parser.destroy().catch(() => {});
  }
}
import multer from "multer";
import { FILE_NAMES, tidyFileName } from "../lib/uploadLimits";

const router: IRouter = Router();
const upload = multer({ ...FILE_NAMES, storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

// POST /convert/pdf-to-docx
// Accepts a PDF file, returns a DOCX file download
router.post(
  "/convert/pdf-to-docx",
  requireAuth,
  upload.single("file"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const role = req.userRole;
    if (role !== "teacher" && role !== "admin" && role !== "super_admin") {
      res.status(403).json({ error: "Only teachers and admins can convert files" });
      return;
    }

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
      const parsed = await pdfParse(req.file.buffer);
      const rawText = parsed.text || "";

      // Split into lines, create paragraphs
      const lines = rawText.split("\n");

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
                    text: `Pages: ${parsed.numpages} · Converted on ${new Date().toLocaleDateString()}`,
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
    } catch (err: any) {
      res.status(500).json({ error: "Failed to convert PDF: " + (err.message ?? "Unknown error") });
    }
  }
);

export default router;
