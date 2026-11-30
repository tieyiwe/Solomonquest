import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import pinoHttp from "pino-http";
import compression from "compression";
import router from "./routes";
import stripeWebhookRouter from "./routes/stripe-webhook";
import { logger } from "./lib/logger";
import { maybeCatchUpScheduledJobs } from "./lib/scheduledJobs";
import { invalidateSchoolCaches } from "./lib/ttlCache";

const isProduction = process.env.NODE_ENV === "production";

const app: Express = express();

app.disable("x-powered-by");

// Replit's infrastructure sits in front of this app as a reverse proxy and
// sets X-Forwarded-For. Without trusting it, express-rate-limit throws
// ERR_ERL_UNEXPECTED_X_FORWARDED_FOR on every request, which was crashing
// the health check and causing autoscale to repeatedly kill/restart the
// container.
app.set("trust proxy", 1);

app.use(helmet());

const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? "http://localhost:3000").split(",");
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin || allowedOrigins.includes(origin)) cb(null, true);
      else cb(new Error("CORS not allowed"));
    },
    credentials: true,
  }),
);

const apiLimiter = rateLimit({ windowMs: 1 * 60 * 1000, max: 300 });
// The public transcript-verify endpoint (email + unique_student_id, no auth)
// is otherwise an enumeration surface — unique_student_id formats tend to be
// low-entropy/sequential, so a generous per-minute limit still blocks brute
// forcing a student's transcript given a known school email.
const transcriptVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: "Too many verification attempts, please try again later" },
});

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
    res.on("finish", () => {
      if (res.statusCode >= 400) return;
      const { schoolId, userRole } = req as Request & { schoolId?: string | null; userRole?: string | null };
      if (req.originalUrl.startsWith("/api/stripe/webhook") || userRole === "super_admin") invalidateSchoolCaches();
      else if (schoolId) invalidateSchoolCaches(schoolId);
    });
  }
  next();
});

// Mounted before express.json(): Stripe webhook signature verification
// needs the raw request body, not the parsed-and-restringified JSON every
// other route gets below.
app.use("/api", stripeWebhookRouter);

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

app.use("/api/transcripts/verify", transcriptVerifyLimiter);
app.use("/api", apiLimiter);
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
  res.status(err?.status ?? 500).json({ error: err?.message ?? "Internal server error" });
});

export default app;
