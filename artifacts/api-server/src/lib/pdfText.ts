/**
 * The text of a PDF, read on a thread of its own.
 *
 * Reading one is all CPU, and on the server's only thread nothing else is
 * answered meanwhile, for any school: a file of a few kilobytes can name the
 * same packed page thousands of times and take minutes. So it gets its own
 * thread, with a time limit, a memory limit and a limit on the text, and only
 * a few are read at once.
 */
import { Worker } from "node:worker_threads";

const maxMs = () => Number(process.env.PDF_CONVERT_MAX_MS) || 30_000;
const MAX_MEMORY_MB = 512;
const MAX_TEXT_CHARS = 1_000_000;
const AT_ONCE = 2;

export class PdfRefused extends Error {
  constructor(public code: "pdf_too_big" | "pdf_busy" | "pdf_unreadable", message: string) {
    super(message);
  }
}
const UNREADABLE = "This PDF could not be read. It may be damaged or protected by a password.";
const tooBig = () => new PdfRefused("pdf_too_big", "This PDF is too large to convert. Try a shorter one, or split it.");

// Page by page, so one with too much text stops at once. Plain JavaScript: it runs as it stands.
const WORKER = `
const { workerData, parentPort } = require("node:worker_threads");
(async () => {
  const { PDFParse } = await import(workerData.lib);
  const parser = new PDFParse({ data: workerData.data });
  let text = "", total = 1;
  for (let page = 1; page <= total; page++) {
    const r = await parser.getText({ partial: [page] });
    total = r.total;
    text += r.text;
    if (text.length > workerData.maxChars) return { tooBig: true };
  }
  return { text, total };
})().then((r) => parentPort.postMessage(r), (e) => parentPort.postMessage({ error: String((e && e.message) || e) }));
`;

let running = 0;

export async function pdfText(data: Buffer): Promise<{ text: string; pages: number }> {
  if (running >= AT_ONCE) throw new PdfRefused("pdf_busy", "Other files are being converted right now. Please try again in a minute.");
  running++;
  let worker: Worker | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    // In here: a thread that can't be started gives its place back too.
    const w = (worker = new Worker(WORKER, {
      eval: true,
      workerData: { lib: import.meta.resolve("pdf-parse"), data: new Uint8Array(data), maxChars: MAX_TEXT_CHARS },
      resourceLimits: { maxOldGenerationSizeMb: MAX_MEMORY_MB },
      // It needs none of the server's keys.
      env: {},
    }));
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(tooBig()), maxMs());
      w.once("message", (m: { text?: string; total?: number; tooBig?: boolean; error?: string }) => {
        if (m.tooBig) reject(tooBig());
        else if (m.error !== undefined) reject(new PdfRefused("pdf_unreadable", UNREADABLE));
        else resolve({ text: m.text ?? "", pages: m.total ?? 0 });
      });
      w.once("error", (err: Error & { code?: string }) => reject(err.code === "ERR_WORKER_OUT_OF_MEMORY" ? tooBig() : err));
      w.once("exit", () => reject(new PdfRefused("pdf_unreadable", UNREADABLE)));
    });
  } finally {
    clearTimeout(timer);
    // Its place is free once it has really stopped.
    void Promise.resolve(worker?.terminate()).catch(() => {}).then(() => { running--; });
  }
}
