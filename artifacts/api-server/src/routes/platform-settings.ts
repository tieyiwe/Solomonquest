import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { isSmtpConfigured, sendTestEmail } from "../lib/email";
import { recipientLocale } from "../i18n";
import { isStripeConfigured } from "../lib/stripe";
import { logger } from "../lib/logger";
import { requirePlatformPermission, requireSuperAdmin } from "../lib/platformPermissions";
import { forgetIdleLockMinutes, IDLE_LOCK_DEFAULT, IDLE_LOCK_MAX, IDLE_LOCK_MIN, isIdleLockMinutes } from "../lib/idleLock";
import { CONTROL_DEFAULTS, CONTROL_RANGES, forgetControls, LIVE, parseControl, type ControlKey } from "../lib/platformControls";

/**
 * What each setting does, and why old values don't count: lib/platformControls.ts.
 *
 *  - Platform Settings: also for supervisors with platform_settings.manage,
 *    except maintenance mode, which closes the platform to them too.
 *  - Advanced Settings: super admins only, never grantable.
 */
const router: IRouter = Router();

const PLATFORM_KEYS: ControlKey[] = ["maxSchoolsPerAdmin", "maxStudentsPerSchool", "maxCoursesPerSchool", "maxInvitationsPerDay", "allowSchoolRegistration", "maintenanceMode"];
const ADVANCED_KEYS: ControlKey[] = ["passwordMinLength", "maxUploadSizeMb", "aiMessagesPer10Min", "aiPersonSharePercent", "peopleAlertFrom", "defaultEnabledFeatures", "supportEmail"];
const IDLE = "sessionTimeoutMinutes";

type Row = { key: string; value: unknown; updated_by: string | null; updated_at: string | null };

/** The database gives an object's fields back in an order of its own. */
const same = (a: unknown, b: unknown): boolean => {
  const flat = (v: unknown) => JSON.stringify(v && typeof v === "object" ? Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)) : v);
  return flat(a) === flat(b);
};

/** The rows of these settings: what counts, who set it and when, and what was saved before the setting did anything. */
async function load(keys: ControlKey[]) {
  const names = keys.flatMap((k) => [k as string, LIVE + k]);
  const { data, error } = await supabaseAdmin.from("platform_settings").select("key, value, updated_by, updated_at").in("key", [...names, ...(keys === ADVANCED_KEYS ? [IDLE] : [])]);
  if (error) throw new Error(error.message);
  const rows = new Map(((data ?? []) as Row[]).map((r) => [r.key, r]));
  const people = [...new Set([...rows.values()].map((r) => r.updated_by).filter((v): v is string => !!v))];
  const peopleNames = new Map<string, string>();
  if (people.length) {
    const { data: who } = await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", people);
    for (const p of who ?? []) peopleNames.set(p.id as string, [p.first_name, p.last_name].filter(Boolean).join(" "));
  }
  const values: Record<string, unknown> = {};
  const meta: Record<string, { at: string | null; by: string | null }> = {};
  const leftovers: Record<string, unknown> = {};
  for (const key of keys) {
    const live = rows.get(LIVE + key);
    const now = live ? parseControl(key, live.value) : undefined;
    values[key] = now ?? CONTROL_DEFAULTS[key];
    if (live && now !== undefined) meta[key] = { at: live.updated_at, by: live.updated_by ? peopleNames.get(live.updated_by) || null : null };
    // Saved back when nothing read it: shown, never used.
    const old = live ? undefined : rows.get(key);
    if (old && !same(old.value, CONTROL_DEFAULTS[key])) leftovers[key] = old.value;
  }
  return { values, meta, leftovers, rows };
}

const failed = (res: Response, err: unknown) => {
  logger.error({ err }, "platform settings failed");
  res.status(500).json({ error: "Internal server error" });
};

async function save(req: AuthenticatedRequest, res: Response, key: string, stored: string, value: unknown, action: string): Promise<boolean> {
  const { data: before } = await supabaseAdmin.from("platform_settings").select("value").eq("key", stored).maybeSingle();
  const { error } = await supabaseAdmin
    .from("platform_settings")
    .upsert({ key: stored, value, updated_by: req.userId, updated_at: new Date().toISOString() });
  if (error) {
    failed(res, new Error(error.message));
    return false;
  }
  const { error: logError } = await supabaseAdmin.from("platform_audit_log").insert({
    actor_id: req.userId ?? null,
    action,
    target_type: "platform",
    target_id: key,
    target_name: key,
    details: { value, before: before?.value ?? null },
  });
  if (logError) logger.warn({ err: logError.message }, "platform settings audit row failed");
  return true;
}

async function change(req: AuthenticatedRequest, res: Response, keys: ControlKey[], action: string): Promise<void> {
  const { key, value } = (req.body ?? {}) as { key?: unknown; value?: unknown };
  if (typeof key !== "string" || !(keys as string[]).includes(key)) {
    res.status(400).json({ error: `key must be one of: ${keys.join(", ")}`, code: "unknown_setting" });
    return;
  }
  const kept = parseControl(key as ControlKey, value);
  if (kept === undefined) {
    const r = CONTROL_RANGES[key as keyof typeof CONTROL_RANGES];
    res.status(400).json({
      code: "setting_invalid",
      key,
      ...(r ? { min: r.min, max: r.max, zero: r.zero } : {}),
      error: r ? `Enter a whole number from ${r.min} to ${r.max}${r.zero ? ", or 0 for no limit" : ""}.` : "That value can't be used for this setting.",
    });
    return;
  }
  if (!(await save(req, res, key, LIVE + key, kept, action))) return;
  forgetControls();
  res.json({ key, value: kept });
}

// ─── Platform Settings ──────────────────────────────────────────────────────
router.get("/super-admin/platform-settings", requireAuth, requirePlatformPermission("platform_settings.manage"), async (_req, res): Promise<void> => {
  try {
    const { values, meta, leftovers } = await load(PLATFORM_KEYS);
    res.json({ ...values, meta, leftovers });
  } catch (err) {
    failed(res, err);
  }
});

router.put("/super-admin/platform-settings", requireAuth, requirePlatformPermission("platform_settings.manage"), async (req: AuthenticatedRequest, res): Promise<void> => {
  if ((req.body as { key?: unknown } | undefined)?.key === "maintenanceMode" && req.userRole !== "super_admin") {
    res.status(403).json({ error: "Only a super admin can change this setting.", code: "platform_permission_required" });
    return;
  }
  await change(req, res, PLATFORM_KEYS, "platform_setting_updated");
});

// ─── Advanced Settings ──────────────────────────────────────────────────────
router.get("/super-admin/advanced-settings", requireAuth, requireSuperAdmin, async (_req, res): Promise<void> => {
  try {
    const { values, meta, leftovers, rows } = await load(ADVANCED_KEYS);
    const idle = rows.get(IDLE)?.value;
    res.json({
      ...values,
      [IDLE]: isIdleLockMinutes(idle) ? idle : IDLE_LOCK_DEFAULT,
      meta,
      leftovers,
      integrations: { smtpConfigured: isSmtpConfigured(), stripeConfigured: isStripeConfigured() },
    });
  } catch (err) {
    failed(res, err);
  }
});

router.put("/super-admin/advanced-settings", requireAuth, requireSuperAdmin, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { key, value } = (req.body ?? {}) as { key?: unknown; value?: unknown };
  if (key !== IDLE) {
    await change(req, res, ADVANCED_KEYS, "advanced_setting_updated");
    return;
  }
  if (!isIdleLockMinutes(value)) {
    res.status(400).json({ error: `Enter 0 (never) or a whole number of minutes from ${IDLE_LOCK_MIN} to ${IDLE_LOCK_MAX}.`, code: "idle_lock_range" });
    return;
  }
  if (!(await save(req, res, IDLE, IDLE, value, "advanced_setting_updated"))) return;
  forgetIdleLockMinutes();
  res.json({ key, value });
});

// ─── POST /super-admin/advanced-settings/test-email ─────────────────────────
router.post(
  "/super-admin/advanced-settings/test-email",
  requireAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    const { to } = req.body as { to?: string };
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      res.status(400).json({ error: "A valid 'to' email address is required" });
      return;
    }
    try {
      await sendTestEmail(to, await recipientLocale(req.userId));
      res.json({ sent: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to send test email" });
    }
  }
);

export default router;
