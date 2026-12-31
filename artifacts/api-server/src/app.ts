import { OWN_ORIGINS } from "./lib/appUrl";
import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import pinoHttp from "pino-http";
import compression from "compression";
import { createHash } from "node:crypto";
import { honestFailures } from "./lib/dbFailures";
import { watchPeople } from "./lib/peopleWatch";
import { badInputIsNotAFault } from "./lib/badInput";
import router from "./routes";
import stripeWebhookRouter from "./routes/stripe-webhook";
import { logger } from "./lib/logger";
import { maybeCatchUpScheduledJobs } from "./lib/scheduledJobs";
import { openingsGate } from "./lib/scheduledOpenings";
import { invalidateSchoolCaches } from "./lib/ttlCache";
import { deletedProgramGate } from "./lib/deletedPrograms";
import { verifyAccessToken } from "./lib/verifyToken";
import { assistGuard, viewOnlyGuard } from "./lib/viewSession";
import { isVerifiedSchoolOrigin } from "./lib/customDomainOrigin";
import { canonicalIds } from "./lib/canonicalIds";
import { countServerErrors } from "./lib/healthLog";
import { maintenanceGate } from "./lib/maintenance";
import { onAnswered } from "./lib/onAnswered";
import { plainUrl } from "./lib/plainUrl";
import { isDevelopment } from "./lib/runMode";
import { answersInTheReadersLanguage } from "./i18n/errors";

const isProduction = !isDevelopment;

const app: Express = express();

app.disable("x-powered-by");

// Replit's infrastructure sits in front of this app as a reverse proxy and
// sets X-Forwarded-For. Without trusting it, express-rate-limit throws
// ERR_ERL_UNEXPECTED_X_FORWARDED_FOR on every request, which was crashing
// the health check and causing autoscale to repeatedly kill/restart the
// container.
app.set("trust proxy", 1);

app.use(helmet());
app.use(plainUrl);

const allowedOrigins = [...OWN_ORIGINS, ...(process.env.ALLOWED_ORIGINS ?? "http://localhost:3000").split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean)];
const corsRefused = () => Object.assign(new Error("CORS not allowed"), { status: 403 });
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
      // A school's verified custom domain (lib/customDomainOrigin.ts).
      // 403, not a 500 in the logs for every probe from another origin.
      isVerifiedSchoolOrigin(origin).then(
        (ok) => (ok ? cb(null, true) : cb(corsRefused())),
        () => cb(corsRefused()),
      );
    },
    credentials: true,
  }),
);

// Rate-limit keys. A whole school often shares one public IP (a computer
// lab, the school Wi-Fi behind NAT), and one page load is ~10 API calls, so
// a per-IP budget locked a class out within minutes. Signed-in requests are
// therefore counted per account (the token's `sub`, read without verifying:
// this only picks the counter, requireAuth still checks the token), and
// anonymous ones per IP. A forged `sub` buys nothing but a 401, and
// apiIpCeiling below still caps any single IP.
//
// The counter is the `sub` plus a digest of the token's signature: a token
// forged with someone else's user id (ids show up in chat, forum and class
// lists) lands on its own counter, so it can't use up the real person's
// budget and lock them out. Each real session token has one counter; the
// per-IP ceiling bounds anyone minting many.
function bearerSubject(req: Request): string | null {
  const h = req.headers.authorization;
  if (!h || !h.startsWith("Bearer ")) return null;
  const parts = h.slice(7).split(".");
  if (parts.length !== 3 || parts[1].length > 4096 || parts[2].length > 1024) return null;
  try {
    const sub = (JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { sub?: unknown }).sub;
    if (typeof sub !== "string" || sub.length === 0 || sub.length > 64) return null;
    return `${sub}:${createHash("sha256").update(parts[2]).digest("base64url").slice(0, 16)}`;
  } catch {
    return null;
  }
}
const userOrIp = (req: Request): string => {
  const sub = bearerSubject(req);
  return sub ? `user:${sub}` : `ip:${req.ip}`;
};
// The small per-account budgets below (accepting invitations, sending
// email, applications, file conversion, translation) are counted per
// VERIFIED account across all of its sessions: an unverifiable token counts
// against its IP instead, so nobody can spend someone else's budget. These
// paths are rare, so the extra token check costs little.
const verifiedUserOrIp = async (req: Request): Promise<string> => {
  const h = req.headers.authorization;
  if (h && h.startsWith("Bearer ") && bearerSubject(req)) {
    const verified = await verifyAccessToken(h.slice(7)).catch(() => null);
    if (verified) return `user:${verified.id}`;
  }
  return `ip:${req.ip}`;
};
const rateLimitedJson = { error: "Too many requests. Please wait a few minutes and try again." };
const apiLimiter = rateLimit({ windowMs: 1 * 60 * 1000, max: 300, keyGenerator: userOrIp, message: rateLimitedJson });
// Everything from one IP, whoever is signed in: bounds a single source
// (and anyone minting fake `sub`s) while leaving room for a busy school
// network. API_RATE_LIMIT_PER_IP raises it for a very large school.
const apiIpCeiling = rateLimit({ windowMs: 1 * 60 * 1000, max: Number(process.env.API_RATE_LIMIT_PER_IP) || 3000, message: rateLimitedJson });
// Public certificate lookups: same reasoning as transcript verification.
const certificateVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: { error: "Too many verification attempts, please try again later" },
});
// Account-changing self-service writes (accept an invitation, join a school,
// start a view-as session): a person does these a handful of times, so a
// tight per-account budget costs nobody anything and slows token guessing
// (per account, not per IP: a class accepting invites together in the
// school's computer lab shares one IP).
const accountChangeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, keyGenerator: verifiedUserOrIp, message: { error: "Too many requests. Please wait a few minutes and try again." } });
const ACCOUNT_CHANGE_PATHS = [
  /^\/invitations\/accept\/[^/]+\/?$/,
  /^\/users\/me\/join-school\/?$/,
  /^\/admin\/impersonate\/[^/]+\/?$/,
  // "View school (read only)" sessions (lib/viewSession.ts).
  /^\/super-admin\/schools\/[^/]+\/view\/?$/,
  // Handing a school over (routes/ownership-transfer.ts): revealing or
  // replacing the transfer code, starting, cancelling, accepting. The
  // password and code checks have their own limits on top of this.
  /^\/schools\/[^/]+\/transfer-code\/(reveal|regenerate)\/?$/,
  /^\/schools\/[^/]+\/ownership-transfer(\/(cancel|override))?\/?$/,
  /^\/ownership-transfers\/[^/]+\/accept\/?$/,
];
// The public transcript-verify endpoint (no auth) takes a transcript share
// code (8 symbols from 32 = 40 bits, see lib/transcriptShares.ts). This
// per-IP limit keeps guessing a live code out of reach while still letting
// an admissions office check a batch of transcripts.
const transcriptVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: "Too many verification attempts, please try again later" },
});

// Tighter per-IP limits for writes that send email to arbitrary addresses,
// create accounts/records for other people, or are CPU-heavy. The general
// 300/min limiter above is far too loose for these (500-row invite batches,
// password-reset emails, application spam to a school's admin, PDF parsing).
// Each group has its own counter; only these paths and write methods count.
function limitWrites(limiter: ReturnType<typeof rateLimit>, paths: RegExp[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
    // Express matches a route in any letter case: so must this list
    // (/Guest-Applications/Send-Code is the same route, and was not limited).
    const path = req.path.toLowerCase();
    if (!paths.some((rx) => rx.test(path))) return next();
    return limiter(req, res, next);
  };
}
const tooMany = { error: "Too many requests. Please wait a few minutes and try again." };
const emailSendingLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, keyGenerator: verifiedUserOrIp, message: tooMany });
const publicSubmissionLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 20, keyGenerator: verifiedUserOrIp, message: tooMany });
const heavyWorkLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, keyGenerator: verifiedUserOrIp, message: tooMany });
// Chat translation: a screenful per request; generous for scrolling, but caps paid model calls.
const chatTranslateLimiter = rateLimit({ windowMs: 60 * 1000, max: 40, keyGenerator: verifiedUserOrIp, message: tooMany });
const EMAIL_SENDING_PATHS = [
  /^\/invitations(\/bulk)?\/?$/,
  /^\/invitations\/[^/]+\/send\/?$/,
  /^\/bulk\/invitations\/send\/?$/,
  /^\/bulk-import\/[^/]+\/commit\/?$/,
  /^\/users\/[^/]+\/reset-password\/?$/,
  /^\/accounting\/reminders\/send\/?$/,
  /^\/tuition\/receipts\/[^/]+\/email\/?$/,
  /^\/admissions\/(settings|waitlist)\/test-email\/?$/,
  // Resending the congratulations email / making a fresh account link.
  /^\/applications\/[^/]+\/resend-congratulations\/?$/,
  /^\/applications\/[^/]+\/account-link\/?$/,
  /^\/transcripts\/release\/?$/,
  /^\/giving\/sponsorships\/[^/]+(\/email)?\/?$/,
  /^\/agent\/execute-action\/?$/,
  // Each one goes to a whole class or school.
  /^\/announcements\/?$/,
  /^\/reminders\/?$/,
];
// Enrolling in a stand-alone course from the school page (standalone-enrollment.sql) counts like applying.
const PUBLIC_SUBMISSION_PATHS = [/^\/applications\/?$/, /^\/guest-applications\/?$/, /^\/school-requests\/?$/, /^\/guest-enrollments\/?$/, /^\/standalone-enrollments\/?$/, /^\/schools\/[^/]+\/donations\/?$/];
// "Tell me when applications open": an open day or a computer lab signs up from one connection.
const waitlistLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 40, message: tooMany });
// Applying without an account (routes/applications.ts, apply-first-join.sql).
// Per IP here; the per-email limits (one code a minute, five an hour, five
// tries per code) are kept in the database so every instance shares them.
const guestCodeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, message: tooMany });
// "Forgot password?": per IP, room for a class in one computer lab (routes/forgot-password.ts has the limit per address).
const forgotPasswordLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, message: tooMany });
// "You already have an account" (routes/sign-up-notice.ts): asked once after each sign-up; the limits per address and per place are there.
const signUpNoticeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, message: tooMany });
const resetLinkLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, message: tooMany });
const guestVerifyLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, message: tooMany });
const guestStatusLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 120, message: tooMany });
const HEAVY_WORK_PATHS = [/^\/convert\//];
// Files go to storage (10 MB each): without its own limit one student could
// send 300 a minute. 30 in 15 minutes is far more than handing in needs.
const uploadLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, keyGenerator: verifiedUserOrIp, message: tooMany });
const UPLOAD_PATHS = [/^\/assignments\/[^/]+\/submissions\/upload\/?$/i];
// A file in a conversation goes the same way (memory, a scan, storage), and
// had only the general limit: 300 files of 10 MB a minute from one member, in
// any conversation they are in. Counted apart from homework.
const chatUploadLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 40, keyGenerator: verifiedUserOrIp, message: tooMany });
const CHAT_UPLOAD_PATHS = [/^\/chat\/channels\/[^/]+\/attachments\/?$/i];
// Writing to other people: every text is stored for years, up to 20,000
// characters each, and most send a notice and an e-mail. With only the
// general 300 a minute, one member could store gigabytes a day at the
// school's cost and write to everybody in it within minutes.
const chatPostLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 240, keyGenerator: verifiedUserOrIp, message: tooMany });
const CHAT_POST_PATHS = [/^\/chat\/channels\/[^/]+\/messages\/?$/, /^\/chat\/messages\/[^/]+\/?$/];
const postingLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, keyGenerator: verifiedUserOrIp, message: tooMany });
const POSTING_PATHS = [/^\/messages\/?$/, /^\/forum\/topics\/?$/, /^\/forum\/topics\/[^/]+\/comments\/?$/];

// Request logging. Every log line is paid CPU + log volume on a
// usage-billed deployment, so: health checks are never logged, and in
// production successful requests are logged at `debug` (hidden at the
// default `info` level; set LOG_LEVEL=debug to see them) while 4xx stay
// `warn` and 5xx / thrown errors stay `error`. Bodies are never logged.
app.use(
  pinoHttp({
    logger,
    autoLogging: {
      ignore: (req) => {
        const url = req.url ?? "";
        return url === "/api/healthz" || url.startsWith("/api/healthz?") || url === "/api" || url === "/api/";
      },
    },
    customLogLevel: (_req, res, err) => {
      if (err || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return isProduction ? "debug" : "info";
    },
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

// Compression (gzip/deflate) of responses over ~1 KB: outbound data
// is billed per GB, and list endpoints compress ~5-10x. Skipped for the
// Stripe webhook (tiny ack responses; its raw body handling stays
// untouched), Server-Sent Events / streamed responses (compression would
// buffer them) and anything the client asked not to compress.
app.use(
  compression({
    threshold: 1024,
    filter: (req, res) => {
      if (req.path.startsWith("/api/stripe/webhook")) return false;
      const type = String(res.getHeader("Content-Type") ?? "");
      if (type.includes("text/event-stream")) return false;
      if (req.headers["x-no-compression"]) return false;
      return compression.filter(req, res);
    },
  }),
);

// Throttled catch-up for scheduled jobs (reminders, digests, retention):
// an autoscale instance that just woke for this request runs anything that
// came due while it slept. Background, at most once a minute, never blocks.
app.use((req, _res, next) => {
  if (req.path !== "/api/healthz" && !req.path.startsWith("/api/internal/")) maybeCatchUpScheduledJobs();
  next();
});

// Aggregate caches (lib/ttlCache.ts: balances, pending certificates,
// at-risk) are per school and live 60s. Any successful write invalidates
// the writer's school (a super admin's or a Stripe webhook's: every school),
// so nobody sees their own change hidden behind a cached aggregate.
app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
    onAnswered(res, () => {
      if (res.statusCode >= 400) return;
      // The presence heartbeat changes no school data.
      if (req.originalUrl.startsWith("/api/users/me/online")) return;
      const { schoolId, userRole } = req as Request & { schoolId?: string | null; userRole?: string | null };
      if (req.originalUrl.startsWith("/api/stripe/webhook") || userRole === "super_admin" || userRole === "platform_supervisor") invalidateSchoolCaches();
      else if (schoolId) invalidateSchoolCaches(schoolId);
    });
  }
  next();
});

// What goes wrong is said in the language of the page (i18n/errors.ts). First,
// so that every guard, limit and route below answers through it.
app.use("/api", answersInTheReadersLanguage);

// "View school (read only)" (lib/viewSession.ts): a request from a viewing
// tab (X-View-Session header) that could change anything is refused here,
// before any router, whatever access the account has otherwise.
app.use("/api", viewOnlyGuard);
// School assist (X-Assist-Session header): changes go through, except those on
// the super admin's own account.
app.use("/api", assistGuard);

// Mounted before express.json(): Stripe webhook signature verification
// needs the raw request body, not the parsed-and-restringified JSON every
// other route gets below.
app.use("/api", stripeWebhookRouter);

// Before the bodies are read: reading them (up to 8 MB) is the work a flood
// makes, and one refused for its body was never counted.
app.use("/api", apiIpCeiling);

// NUL can't be stored in a Postgres text/jsonb value (22P05 "unsupported
// Unicode escape sequence" -> 500), so it is dropped from every string.
// The past-grades CSV import sends up to 10,000 rows in one request (checked
// as a whole so duplicates across the file are caught): a larger limit for
// that path only. Every other route keeps 2 MB below.
// Half of a character pair (a lone surrogate: an emoji cut in two by a text
// box's length limit, or sent on purpose) can't be stored either: PostgREST
// answers "Empty or invalid json", which every route passed on as a 500. It
// becomes the replacement character, in values and in field names.
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const storable = (s: string): string =>
  UNSTORABLE.test(s) ? s.replace(/\u0000/g, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD") : s;
// The names every object has already. No field of ours is called that, and
// { "toString": 1 } where a text belongs made String(value) throw: a 500.
const TAKEN_NAMES = new Set(["__proto__", "constructor", "prototype", "toString", "valueOf", "toJSON"]);
const storableJson = (_key: string, value: unknown): unknown => {
  if (typeof value === "string") return storable(value);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.some((k) => UNSTORABLE.test(k) || TAKEN_NAMES.has(k))) {
      return Object.fromEntries(keys.filter((k) => !TAKEN_NAMES.has(k)).map((k) => [storable(k), (value as Record<string, unknown>)[k]]));
    }
  }
  return value;
};
app.use("/api/bulk-import/prior-grades", express.json({ limit: "8mb", reviver: storableJson }));
app.use(express.json({ limit: "2mb", reviver: storableJson }));
app.use(express.urlencoded({ extended: true }));
// Express leaves req.body undefined when nothing it reads was sent (no body,
// or one marked text/plain): 150 routes take fields out of it at once, and
// each answered 500 "Cannot destructure property ... of 'req.body'" to
// anyone, signed in or not, and was counted as a server fault on the Health
// page. An empty body is an empty object; every route then says what is missing.
app.use((req, _res, next) => {
  if (req.body === undefined || req.body === null) req.body = {};
  next();
});

// One spelling for every id (lib/canonicalIds.ts): an id in capitals or
// without hyphens is the same row to the database, and must be the same id
// to every check the routes and gates make on its text.
app.use("/api", canonicalIds);

// API responses carry personal data and must never be kept by the browser's
// HTTP cache or a shared proxy (a shared school computer after sign-out).
// Routes that want caching (none today) can override this header.
app.use("/api", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

app.use("/api/transcripts/verify", transcriptVerifyLimiter);
app.use("/api/certificates/verify", certificateVerifyLimiter);
app.use("/api/chat/translate", chatTranslateLimiter);
app.use("/api", apiLimiter);
app.use("/api", limitWrites(emailSendingLimiter, EMAIL_SENDING_PATHS));
app.use("/api", limitWrites(publicSubmissionLimiter, PUBLIC_SUBMISSION_PATHS));
app.use("/api", limitWrites(waitlistLimiter, [/^\/schools\/[^/]+\/waitlist\/?$/]));
app.use("/api", limitWrites(heavyWorkLimiter, HEAVY_WORK_PATHS));
app.use("/api", limitWrites(uploadLimiter, UPLOAD_PATHS));
app.use("/api", limitWrites(chatUploadLimiter, CHAT_UPLOAD_PATHS));
app.use("/api", limitWrites(chatPostLimiter, CHAT_POST_PATHS));
app.use("/api", limitWrites(postingLimiter, POSTING_PATHS));
app.use("/api", limitWrites(accountChangeLimiter, ACCOUNT_CHANGE_PATHS));
// The same per-IP limit for a school request's email code (routes/school-requests.ts).
app.use("/api", limitWrites(guestCodeLimiter, [/^\/guest-applications\/send-code\/?$/, /^\/school-requests\/send-code\/?$/, /^\/me\/email-verification\/send-code\/?$/]));
app.use("/api", limitWrites(forgotPasswordLimiter, [/^\/auth\/forgot-password\/?$/]));
app.use("/api", limitWrites(signUpNoticeLimiter, [/^\/auth\/sign-up-notice\/?$/]));
app.use("/api", limitWrites(resetLinkLimiter, [/^\/auth\/reset-link\/?$/]));
app.use("/api", limitWrites(guestVerifyLimiter, [/^\/guest-applications\/verify-code\/?$/]));
app.use("/api", limitWrites(guestStatusLimiter, [/^\/guest-applications\/(status|fee-checkout(\/confirm)?|admission-payment\/(checkout|confirm|terms))\/?$/, /^\/schools\/[^/]+\/donations\/confirm\/?$/]));

// In production, never hand a raw database / PostgREST error to the client:
// ~260 routes answer `{ error: error.message }`, which exposes table,
// column and constraint names. Such messages are logged and replaced;
// the routes' own human-written messages are left alone.
const RAW_DB_ERROR =
  /relation "|column "|violates (unique|foreign key|check|not-null)|duplicate key value|syntax error at or near|invalid input (syntax|value) for|PGRST\d|schema cache|permission denied for|could not find the .* (column|table|relation)|JSON object requested|Results contain \d+ rows/i;
// Server faults the many `catch (err) { res.status(500).json({ error:
// err.message }) }` blocks pass through: JavaScript runtime errors (they
// name internal variables) and network failures (they can carry the
// database host or an internal URL). Only checked on 5xx, so validation
// messages are never touched.
const RAW_RUNTIME_ERROR =
  /Cannot (read|set) propert|is not a function|is not defined|is not iterable|is not a constructor|undefined|Unexpected token|Maximum call stack|fetch failed|socket hang up|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|https?:\/\/|\.supabase\.co|\bat .+:\d+:\d+/i;
app.use("/api", (req, res, next) => {
  if (!isProduction) return next();
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    const err = (body as { error?: unknown } | null)?.error;
    if (
      res.statusCode >= 400 &&
      typeof err === "string" &&
      (RAW_DB_ERROR.test(err) || (res.statusCode >= 500 && RAW_RUNTIME_ERROR.test(err)))
    ) {
      logger.error({ path: req.path, status: res.statusCode, dbError: err }, "Internal error withheld from response");
      return json({ ...(body as object), error: res.statusCode >= 500 ? "Something went wrong. Please try again." : "That request could not be completed." });
    }
    return json(body);
  };
  next();
});

// A database that didn't answer is a 500, never "not found" or "refused" (lib/dbFailures.ts).
app.use("/api", honestFailures);

// One account opening unusually many people's data: the owner is told, nothing is refused (lib/peopleWatch.ts).
app.use("/api", watchPeople);

// ...but a value the database can't read is a 400, and a row that isn't there a 404 (lib/badInput.ts).
app.use("/api", badInputIsNotAFault);

// Server errors, counted for the console's Health page (lib/healthLog.ts).
app.use("/api", countServerErrors);

// Maintenance mode (Platform Settings): super admins and a few others only (lib/maintenance.ts).
app.use("/api", maintenanceGate);

// Applications whose chosen time has come are open for the very request that asks (lib/scheduledOpenings.ts).
app.use("/api", openingsGate);

// Programs in "Deleted programs" (10-day bin): their courses and everything
// in them are refused and scrubbed from lists for everyone, in one place
// (lib/deletedPrograms.ts). Money and admissions records stay visible.
app.use("/api", deletedProgramGate);

app.use("/api", router);

// Global error handler — without this, any uncaught error (including CORS
// rejections, which the `cors` package surfaces by calling next(err)) falls
// through to Express's default HTML error page instead of JSON. Every
// frontend fetch call expects JSON, so an HTML response manifests as
// "Unexpected token '<', <!DOCTYPE...' is not valid JSON" — a misleading
// error that looks like a network/parsing bug but is actually this.
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  logger.error({ err }, "Unhandled error");
  if (res.headersSent) return;
  const status = Number(err?.status ?? err?.statusCode) || 500;
  // Client errors (bad JSON, body too large) keep their message; an
  // unexpected 5xx in production says nothing about the internals.
  const message = status < 500 || !isProduction ? err?.message ?? "Internal server error" : "Internal server error";
  res.status(status).json({ error: message });
});

export default app;
