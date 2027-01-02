import { pruneCourseLeavers } from "./courseLeavers";
import { endExpired, SHOT_TTL_MS } from "./helpSessions";
import { endAbandonedViews } from "./viewAs";
import { pruneDeletedWork } from "./deletedWork";
import { pruneSchoolRecords } from "./schoolRecords";
import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { HEALTH_KEEP_DAYS, healthJob } from "./healthLog";
import { ANNOUNCEMENT_KEEP_DAYS, finishAnnouncements } from "./platformAnnouncements";
import { dispatchDueReminders } from "./reminderDispatcher";
import { dispatchDueDigests } from "./digestDispatcher";
import { resumeCutDigests } from "./parentDigest";
import { dispatchDueOpenings } from "./availability";
import { dispatchDueSoon } from "./dueSoon";
import { dispatchProgramReminders } from "./programReminders";
import { openDueApplications } from "./scheduledOpenings";
import { dispatchWaitlist, pruneWaitlist } from "./applicationWaitlist";
import { invalidateHiddenIndex } from "./deletedPrograms";
import { repairConfirmedWithoutEntry } from "./zellePayments";
import { finishCutStatuses } from "./tuitionLedger";

/**
 * One entry point for the periodic work: scheduled reminders, scheduled
 * parent digests, "now open" notices for assignments/quizzes whose start
 * date has passed, and the daily retention cleanup.
 *
 * The API runs on a Replit Autoscale deployment, which scales to zero when
 * idle, so an in-process setInterval only fires while an instance happens
 * to be awake. Three triggers therefore share this runner:
 *
 *   1. the in-process timer (every 60s while awake — harmless, cheap);
 *   2. a throttled catch-up tick fired by incoming requests (at most once
 *      per 60s per instance, in the background, never delaying the request);
 *   3. POST /api/internal/run-scheduled, called hourly by a GitHub Actions
 *      cron (ops/supabase-backups/.github/workflows/scheduled-jobs.yml), so
 *      jobs still run when nobody is using the app.
 *
 * Overlap is safe: each reminder is claimed atomically (sent false -> true),
 * each digest slot is claimed atomically (next_run_at compare-and-set, plus
 * the unique digest_runs row), and retention is claimed through
 * claim_scheduled_job() (retention.sql). Within one process a run that is
 * already in flight is shared rather than started twice.
 */

export interface ScheduledRunResult {
  reminders: number;
  digests: number;
  openings: number;
  dueSoon: number;
  programReminders: number;
  applicationsOpened: number;
  waitlistTold: number;
  retention: RetentionCounts | "skipped" | "not_due" | "unavailable";
  ms: number;
}

/** What run_retention_cleanup() counts; the last three are kept for a year (0 until privacy-year.sql has run). */
const RETENTION_COUNTS = ["notifications_deleted", "usage_events_deleted", "assistant_messages_deleted", "audit_addresses_removed", "past_grade_addresses_removed"] as const;
type RetentionCounts = Record<(typeof RETENTION_COUNTS)[number], number>;

const CATCH_UP_MIN_INTERVAL_MS = 60_000;
const RETENTION_INTERVAL = "23 hours"; // daily, with slack for cron jitter

let inflight: Promise<ScheduledRunResult> | null = null;
let lastStartedAt = 0;
let retentionUnavailableLogged = false;

async function runRetentionIfDue(): Promise<ScheduledRunResult["retention"]> {
  const { data: claimed, error } = await supabaseAdmin.rpc("claim_scheduled_job", {
    p_job: "retention",
    p_min_interval: RETENTION_INTERVAL,
  });
  if (error) {
    // retention.sql not applied yet: say so once, keep the other jobs running.
    if (!retentionUnavailableLogged) {
      retentionUnavailableLogged = true;
      logger.warn({ err: error.message }, "[retention] claim_scheduled_job unavailable — run retention.sql to enable cleanup");
    }
    return "unavailable";
  }
  if (claimed !== true) return "not_due";
  const { data, error: runError } = await supabaseAdmin.rpc("run_retention_cleanup");
  if (runError) {
    throw new Error(runError.message);
  }
  const result = (data ?? {}) as Partial<RetentionCounts>;
  const out = Object.fromEntries(RETENTION_COUNTS.map((k) => [k, Number(result[k] ?? 0)])) as RetentionCounts;
  logger.info(out, "[retention] cleanup done");
  await pruneUserActivity();
  return out;
}

/**
 * The clean-ups only the API does (the database's own run_db_maintenance(),
 * called hourly by the GitHub Action, doesn't know them). They used to run
 * inside the shared "retention" slot: whenever the Action took the day's slot
 * first, the change log (promised: 90 days) and the sent-notice keys weren't
 * pruned that day. Their own daily slot now.
 */
async function runApiCleanupIfDue(): Promise<void> {
  const { data: claimed, error } = await supabaseAdmin.rpc("claim_scheduled_job", {
    p_job: "retention_api",
    p_min_interval: RETENTION_INTERVAL,
  });
  if (error || claimed !== true) return;
  await pruneNotificationEvents();
  await pruneChangeLog();
  await pruneHelp();
  await pruneDeletedWork();
  await pruneSchoolRecords();
  const waitlist = await pruneWaitlist();
  if (waitlist) logger.warn({ err: waitlist.message }, "[retention] application_waitlist cleanup skipped");
  const leavers = await pruneCourseLeavers();
  if (leavers) logger.warn({ err: leavers.message }, "[retention] course_leavers cleanup skipped");
  await pruneHealthLog();
  await pruneAnnouncements();
  await pruneDailyCounts();
}

/** What was used and opened per day (daily-limits.sql): only today's counts. A missing table is fine. */
async function pruneDailyCounts(): Promise<void> {
  const old = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  for (const table of ["daily_use", "people_reads"]) {
    const { error } = await supabaseAdmin.from(table).delete().lt("day", old);
    if (error) logger.warn({ err: error.message }, `[retention] ${table} cleanup skipped`);
  }
}

/** platform_health_log and platform_announcements (platform-controls.sql); missing tables are fine. */
async function pruneHealthLog(): Promise<void> {
  const { error } = await supabaseAdmin.from("platform_health_log").delete().lt("hour", new Date(Date.now() - HEALTH_KEEP_DAYS * 86_400_000).toISOString());
  if (error) logger.warn({ err: error.message }, "[retention] platform_health_log cleanup skipped");
}
async function pruneAnnouncements(): Promise<void> {
  const { error } = await supabaseAdmin.from("platform_announcements").delete().lt("created_at", new Date(Date.now() - ANNOUNCEMENT_KEEP_DAYS * 86_400_000).toISOString());
  if (error) logger.warn({ err: error.message }, "[retention] platform_announcements cleanup skipped");
}

/** user_activity_days keeps 13 months (user-activity.sql); a missing table is fine. */
async function pruneUserActivity(): Promise<void> {
  try {
    const cutoff = new Date();
    cutoff.setUTCMonth(cutoff.getUTCMonth() - 13);
    const { error } = await supabaseAdmin
      .from("user_activity_days")
      .delete()
      .lt("day", cutoff.toISOString().slice(0, 10));
    if (error) logger.warn({ err: error.message }, "[retention] user_activity_days cleanup skipped");
  } catch (err) {
    logger.warn({ err }, "[retention] user_activity_days cleanup failed");
  }
}

/** school_change_log keeps 90 days (school-live-view.sql); a missing table is fine. */
async function pruneChangeLog(): Promise<void> {
  const { error } = await supabaseAdmin
    .from("school_change_log")
    .delete()
    .lt("created_at", new Date(Date.now() - 90 * 86_400_000).toISOString());
  if (error) logger.warn({ err: error.message }, "[retention] school_change_log cleanup skipped");
}

/**
 * Every run, not once a day: a picture of a helper's screen left behind
 * (both closed their browsers) is somebody's grades or payments, and a
 * session whose time is up blocks both people until it is closed.
 */
async function sweepHelp(): Promise<void> {
  const cutoff = new Date(Date.now() - 2 * 60_000).toISOString();
  const { data, error } = await supabaseAdmin.from("help_frames").select("session_id").lt("created_at", cutoff).limit(1000);
  if (error) return; // help-sessions.sql not run yet
  await endExpired();
  const ids = [...new Set((data ?? []).map((r) => r.session_id as string))];
  if (!ids.length) return;
  // A helper who is there but hasn't moved for a while still has their last picture on show.
  const { data: live, error: e2 } = await supabaseAdmin.from("help_sessions").select("id").in("id", ids).eq("status", "active").gt("helper_seen_at", cutoff);
  if (e2) throw new Error(e2.message);
  const showing = new Set((live ?? []).map((r) => r.id as string));
  const left = ids.filter((id) => !showing.has(id));
  if (left.length) await supabaseAdmin.from("help_frames").delete().in("session_id", left).lt("created_at", cutoff);
}

/**
 * Help sessions (help-sessions.sql). A screenshot goes after 7 days, what
 * was written after 90 days. The log (who asked, who helped, what was changed, solved or not)
 * stays 13 months.
 */
async function pruneHelp(): Promise<void> {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const old = ago(90 * 86_400_000);
  const steps = [
    await supabaseAdmin.from("help_shots").delete().lt("created_at", ago(SHOT_TTL_MS)),
    await supabaseAdmin.from("help_sessions").update({ topic: null }).lt("created_at", old).not("topic", "is", null),
    await supabaseAdmin.from("help_sessions").delete().lt("created_at", ago(400 * 86_400_000)),
  ];
  for (const s of steps) if (s.error) logger.warn({ err: s.error.message }, "[retention] help sessions cleanup skipped");
}

/** Exactly-once claims for notifications (notifications-delivery.sql); a missing function is fine. */
async function pruneNotificationEvents(): Promise<void> {
  const { error } = await supabaseAdmin.rpc("prune_notification_events", { p_older_than_days: 120 });
  if (error) logger.warn({ err: error.message }, "[retention] notification_events cleanup skipped");
}

// Deleted programs whose 10 days are over (program-soft-delete.sql). The
// hourly GitHub Action also does this through run_db_maintenance(); here it
// runs at most every 10 minutes while an instance is awake.
const PURGE_INTERVAL_MS = 10 * 60_000;
let lastPurgeAt = 0;
let purgeUnavailableLogged = false;
async function purgeDeletedProgramsIfDue(): Promise<number> {
  if (Date.now() - lastPurgeAt < PURGE_INTERVAL_MS) return 0;
  lastPurgeAt = Date.now();
  const { data, error } = await supabaseAdmin.rpc("purge_deleted_programs");
  if (error) {
    if (!purgeUnavailableLogged) {
      purgeUnavailableLogged = true;
      logger.warn({ err: error.message }, "[programs] purge_deleted_programs unavailable — run program-soft-delete.sql");
    }
    return 0;
  }
  const purged = Number((data as { purged?: number } | null)?.purged ?? 0);
  if (purged > 0) {
    invalidateHiddenIndex();
    logger.info({ purged }, "[programs] deleted programs purged");
  }
  return purged;
}

async function runOnce(): Promise<ScheduledRunResult> {
  const t0 = Date.now();
  // Applications whose chosen time has come, before anything slower; then the people waiting for them.
  const applicationsOpened = await healthJob("application_openings", openDueApplications, 0);
  const waitlistTold = await healthJob("application_waitlist", dispatchWaitlist, 0);
  // First: what is started below isn't taken for one that was cut off.
  const digestsResumed = await healthJob("digests_repair", resumeCutDigests, 0);
  const [reminders, digests, openings] = await Promise.all([
    healthJob("reminders", dispatchDueReminders, 0),
    healthJob("digests", dispatchDueDigests, 0),
    healthJob("openings", dispatchDueOpenings, 0),
  ]);
  // After the "now open" notices, so an assignment opening and falling due
  // the same day is announced before it is reminded.
  const dueSoon = await healthJob("due_soon", dispatchDueSoon, 0);
  const programReminders = await healthJob("program_reminders", dispatchProgramReminders, 0);
  // A Zelle payment marked confirmed whose ledger entry was never written (lib/zellePayments.ts).
  await healthJob("zelle_repair", repairConfirmedWithoutEntry, undefined as unknown);
  // A payment written just before a restart, whose installment never said so (lib/tuitionLedger.ts).
  await healthJob("statuses_repair", finishCutStatuses, 0);
  // A deposit to give back after a decline a restart cut off (lib/admissionPayments.ts).
  await healthJob("refunds_repair", async () => (await import("./admissionPayments")).finishCutRefunds(), 0);
  // An approval or enrolment a restart cut off half-way (routes/applications.ts).
  await healthJob("approvals_repair", async () => (await (await import("./standaloneEnrollment")).finishPaidEnrollments()) + (await (await import("../routes/applications")).finishCutApprovals()), 0);
  // Receipts and refund letters a restart cut off, once the repairs above have settled what they say (lib/moneyLetters.ts).
  await healthJob("letters_repair", async () => (await import("./moneyLetters")).sendDueLetters(), 0);
  // Parents named in an import, whose child joined just as the server stopped (routes/invitations.ts).
  await healthJob("import_parents", async () => (await import("../routes/invitations")).finishImportedParents(), 0);
  await healthJob("deleted_programs", purgeDeletedProgramsIfDue, 0);
  const retention = await healthJob<ScheduledRunResult["retention"]>("retention", runRetentionIfDue, "unavailable");
  await healthJob("help_sweep", sweepHelp, undefined);
  await healthJob("view_ends", endAbandonedViews, undefined);
  await healthJob("cleanup", runApiCleanupIfDue, undefined);
  // Announcements whose sending stopped half-way (a server that went to sleep).
  await healthJob("announcements", finishAnnouncements, undefined);
  return { reminders, digests: digests + digestsResumed, openings, dueSoon, programReminders, applicationsOpened, waitlistTold, retention, ms: Date.now() - t0 };
}

/** Runs every scheduled job once. Concurrent callers in this process share one run. */
export function runScheduledJobs(): Promise<ScheduledRunResult> {
  if (inflight) return inflight;
  lastStartedAt = Date.now();
  inflight = runOnce().finally(() => {
    inflight = null;
  });
  return inflight;
}

/**
 * Request-triggered catch-up: when an instance wakes for a request after
 * sleeping, due reminders/digests go out within seconds instead of waiting
 * for the next timer tick. Fire-and-forget; at most once per minute.
 */
export function maybeCatchUpScheduledJobs(): void {
  if (inflight || Date.now() - lastStartedAt < CATCH_UP_MIN_INTERVAL_MS) return;
  runScheduledJobs().catch((err) => logger.error({ err }, "[scheduled] catch-up failed"));
}

let timer: ReturnType<typeof setInterval> | null = null;

/** In-process timer (replaces the separate reminder/digest timers). */
export function startScheduledJobs(intervalMs = 60_000): void {
  if (timer) return;
  const tick = () => {
    // A long digest run must not stack up, and a catch-up run that just
    // happened covers this tick.
    if (inflight || Date.now() - lastStartedAt < intervalMs * 0.9) return;
    runScheduledJobs().catch((err) => logger.error({ err }, "[scheduled] tick failed"));
  };
  timer = setInterval(tick, intervalMs);
  // Don't keep the process alive just for this timer.
  timer.unref?.();
  tick();
}
