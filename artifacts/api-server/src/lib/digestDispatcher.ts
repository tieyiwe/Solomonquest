import { supabaseAdmin } from "./supabase";
import { logger } from "./logger";
import { executeRun, mapSettingsRow, scheduleFor } from "./parentDigest";

/**
 * Sends scheduled parent digests. Runs every minute next to the reminder
 * dispatcher. For each enabled school whose next_run_at is due it:
 *
 *   1. computes the following slot from the schedule (timezone/DST aware);
 *   2. records a digest_runs row (unique per school + scheduled slot), so when
 *      two server instances see the same due row only one of them sends;
 *   3. moves the slot on —
 *        update school_digest_settings set next_run_at = <next>
 *        where school_id = $1 and next_run_at = <the value it read>
 *      — and delivers the run.
 *
 * Disabled schools, manual-only schedules and suspended schools are skipped.
 */
const BATCH = 20;
/** A run that failed before anything went out is tried again for this long. */
const RETRY_MS = 6 * 3_600_000;

export async function dispatchDueDigests(now = new Date()): Promise<number> {
  const { data: due, error } = await supabaseAdmin
    .from("school_digest_settings")
    .select("*")
    .eq("enabled", true)
    .neq("frequency", "manual")
    .not("next_run_at", "is", null)
    .lte("next_run_at", now.toISOString())
    .order("next_run_at", { ascending: true })
    .limit(BATCH);
  if (error) {
    // parent-digest.sql not applied yet: nothing to send.
    if (!/school_digest_settings/.test(error.message ?? "")) logger.error({ err: error }, "[digest] failed to load due digests");
    return 0;
  }

  let started = 0;
  for (const row of due ?? []) {
    const settings = mapSettingsRow(row);
    const slot = row.next_run_at as string;
    const next = scheduleFor(settings, now, new Date(slot));

    // Asked before the slot is taken: without an answer the next tick tries again.
    const { data: school, error: schoolError } = await supabaseAdmin.from("schools").select("is_active").eq("id", settings.schoolId).maybeSingle();
    if (schoolError) continue;

    const take = () => supabaseAdmin
      .from("school_digest_settings")
      .update({ next_run_at: next, last_run_at: now.toISOString() })
      .eq("school_id", settings.schoolId)
      .eq("next_run_at", slot)
      .select("school_id")
      .maybeSingle();

    if (school && school.is_active === false) {
      await take();
      continue;
    }

    // The run first (one per slot), the slot after it. The other way round, a
    // server that stopped in between left no run at all, and the parents
    // without a digest until next week. A run is finished later (resumeCutDigests).
    const { data: run, error: runError } = await supabaseAdmin
      .from("digest_runs")
      .insert({ school_id: settings.schoolId, trigger: "scheduled", scheduled_for: slot, status: "running" })
      .select("id")
      .single();
    if (runError || !run) {
      logger.warn({ err: runError, schoolId: settings.schoolId }, "[digest] could not record scheduled run (already sent?)");
      // Another server is at it, or was, and stopped: then the slot is still to be moved on.
      if (runError?.code === "23505") {
        const { data: theirs } = await supabaseAdmin.from("digest_runs").select("started_at").eq("school_id", settings.schoolId).eq("trigger", "scheduled").eq("scheduled_for", slot).maybeSingle();
        if (theirs && now.getTime() - Date.parse(theirs.started_at as string) > 10 * 60_000) await take();
      }
      continue;
    }
    let { data: claimed, error: takeError } = await take();
    if (takeError) {
      // No answer: the slot may have moved on all the same, so it is looked up.
      // Not known either: the run stays, and is finished later (resumeCutDigests).
      const now = await supabaseAdmin.from("school_digest_settings").select("school_id, next_run_at").eq("school_id", settings.schoolId).maybeSingle();
      if (now.error) continue;
      const at = (now.data?.next_run_at as string | null | undefined) ?? null;
      claimed = now.data && (at ? Date.parse(at) : null) === (next ? Date.parse(String(next)) : null) ? { school_id: settings.schoolId } : null;
    }
    if (!claimed) {
      // Changed or switched off just now: the next tick decides.
      await supabaseAdmin.from("digest_runs").delete().eq("id", run.id as string);
      continue;
    }
    started++;
    // Await so one instance works through due schools one at a time.
    const outcome = await executeRun(run.id as string, settings.schoolId, settings);
    // The database didn't answer while it was being written: nobody got
    // anything, and nobody would until next week. The slot is given back.
    if (outcome === "not started" && now.getTime() - new Date(slot).getTime() < RETRY_MS) {
      const { error: undo } = await supabaseAdmin.from("digest_runs").delete().eq("id", run.id as string);
      if (!undo) await supabaseAdmin.from("school_digest_settings").update({ next_run_at: slot, last_run_at: row.last_run_at ?? null }).eq("school_id", settings.schoolId).eq("next_run_at", next as string);
    }
  }
  return started;
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

export function startDigestDispatcher(intervalMs = 60_000): void {
  if (timer) return;
  const tick = () => {
    // A long run (big school, slow SMTP) must not overlap the next tick.
    if (running) return;
    running = true;
    dispatchDueDigests()
      .catch((err) => logger.error({ err }, "[digest] dispatch tick failed"))
      .finally(() => {
        running = false;
      });
  };
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  tick();
}
