import type { FeatureKey } from "./featureFlags";
import { outsideRequest } from "./dbFailures";
import { logger } from "./logger";
import { supabaseAdmin } from "./supabase";

/**
 * THE PLATFORM'S SETTINGS (console: Platform Settings, Advanced Settings)
 * ======================================================================
 * For a long time these were saved and nothing read them. Whatever was saved
 * then ("maintenance: on", "at most 50 students") must not come into force by
 * a deploy, so what counts is stored under a name of its own ("live:<key>")
 * in platform_settings: only what is saved again from the console since then.
 * An old value is shown next to its setting (`leftovers`, routes/platform-settings.ts) and does
 * nothing. The idle lock (lib/idleLock.ts) came first and keeps its old name.
 *
 * Read on nearly every request, so they are remembered for CONTROLS_TTL_MS by
 * each instance: a change is everywhere within that time. When they can't be
 * read, the last known ones are used for a while, then the defaults: the
 * platform as it always was. Never an outage, and never a closed door.
 */
export const LIVE = "live:";
const CONTROLS_TTL_MS = 20_000;
const KEEP_KNOWN_MS = 10 * 60_000;
const READ_TIMEOUT_MS = 2_500;
const RETRY_MS = 3_000;

export const FEATURE_KEYS: FeatureKey[] = ["chat", "video_calls", "forum", "ai_agent", "custom_domain", "notes", "tuition"];
export const MAINTENANCE_MESSAGE_MAX = 500;
/** The rule every account already has (web: lib/passwordRules.ts): it can be made longer, never shorter. */
export const PASSWORD_MIN = 8;

export interface Controls {
  maintenanceMode: { mode: boolean; message: string };
  allowSchoolRegistration: boolean;
  /** 0 = no limit, like the two below. */
  maxSchoolsPerAdmin: number;
  maxStudentsPerSchool: number;
  maxCoursesPerSchool: number;
  /** Invitation e-mails one school sends in a day (UTC); 0 = no limit. */
  maxInvitationsPerDay: number;
  passwordMinLength: number;
  maxUploadSizeMb: number;
  aiMessagesPer10Min: number;
  /** The most of a school's daily assistant and translation allowance one person may use, in percent; 100 = all of it. */
  aiPersonSharePercent: number;
  defaultEnabledFeatures: Record<string, boolean>;
  supportEmail: string;
  /** From how many different people's data one account opens in a day somebody is told (lib/peopleWatch.ts); 0 = never. */
  peopleAlertFrom: number;
}
export type ControlKey = keyof Controls;

export const CONTROL_DEFAULTS: Controls = {
  maintenanceMode: { mode: false, message: "" },
  allowSchoolRegistration: true,
  maxSchoolsPerAdmin: 0,
  maxStudentsPerSchool: 0,
  maxCoursesPerSchool: 0,
  maxInvitationsPerDay: 3000,
  passwordMinLength: PASSWORD_MIN,
  maxUploadSizeMb: 10,
  aiMessagesPer10Min: 15,
  aiPersonSharePercent: 25,
  defaultEnabledFeatures: Object.fromEntries(FEATURE_KEYS.map((k) => [k, true])),
  supportEmail: "",
  peopleAlertFrom: 100,
};

/** Lowest and highest value of each number; 0 is allowed too where it means "no limit". */
export const CONTROL_RANGES = {
  maxSchoolsPerAdmin: { min: 1, max: 100, zero: true },
  maxStudentsPerSchool: { min: 1, max: 1_000_000, zero: true },
  maxCoursesPerSchool: { min: 1, max: 100_000, zero: true },
  maxInvitationsPerDay: { min: 1, max: 100_000, zero: true },
  passwordMinLength: { min: PASSWORD_MIN, max: 32, zero: false },
  // Files pass through the server's memory: 10 MB is the most it takes (lib/uploadLimits.ts).
  maxUploadSizeMb: { min: 1, max: 10, zero: false },
  aiMessagesPer10Min: { min: 1, max: 100, zero: false },
  aiPersonSharePercent: { min: 5, max: 100, zero: false },
  peopleAlertFrom: { min: 20, max: 10_000, zero: true },
} as const;

const isNumberKey = (k: ControlKey): k is keyof typeof CONTROL_RANGES => k in CONTROL_RANGES;
const EMAIL_RX = /^[^\s@<>"',;:()[\]\\]+@[^\s@<>"',;:()[\]\\]+\.[^\s@<>"',;:()[\]\\]+$/;

/** The value as it is kept, or undefined when it isn't one this setting takes. */
export function parseControl<K extends ControlKey>(key: K, value: unknown): Controls[K] | undefined {
  const as = (v: unknown) => v as Controls[K];
  if (isNumberKey(key)) {
    const r = CONTROL_RANGES[key];
    if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
    return (value === 0 && r.zero) || (value >= r.min && value <= r.max) ? as(value) : undefined;
  }
  if (key === "allowSchoolRegistration") return typeof value === "boolean" ? as(value) : undefined;
  if (key === "supportEmail") {
    if (typeof value !== "string") return undefined;
    const v = value.trim();
    return v === "" || (v.length <= 254 && EMAIL_RX.test(v)) ? as(v) : undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (key === "maintenanceMode") {
    const { mode, message = "" } = value as { mode?: unknown; message?: unknown };
    if (typeof mode !== "boolean" || typeof message !== "string" || message.trim().length > MAINTENANCE_MESSAGE_MAX) return undefined;
    return as({ mode, message: message.trim() });
  }
  if (key === "defaultEnabledFeatures") {
    const given = value as Record<string, unknown>;
    if (Object.entries(given).some(([k, v]) => !(FEATURE_KEYS as string[]).includes(k) || typeof v !== "boolean")) return undefined;
    return as({ ...CONTROL_DEFAULTS.defaultEnabledFeatures, ...given });
  }
  return undefined;
}

export interface ControlsNow {
  controls: Controls;
  /** Since when the maintenance switch is as it is. */
  maintenanceSince: string | null;
}

let known: (ControlsNow & { at: number }) | null = null;
let reading: Promise<ControlsNow | null> | null = null;
let changes = 0;
let failedAt = 0;

/** After a change made by this instance. */
export function forgetControls(): void {
  changes++;
  known = null;
  reading = null;
  failedAt = 0;
}

async function read(): Promise<ControlsNow | null> {
  const mark = changes;
  // Not one of the request's own reads: when it fails, the request goes on.
  const { data, error } = await outsideRequest(() =>
    supabaseAdmin.from("platform_settings").select("key, value, updated_at").like("key", `${LIVE}%`).abortSignal(AbortSignal.timeout(READ_TIMEOUT_MS)).then((r) => r),
  );
  if (error) {
    logger.warn({ err: error.message }, "[settings] platform settings could not be read; the last known ones (or the defaults) are used");
    return null;
  }
  const controls: Controls = { ...CONTROL_DEFAULTS };
  let maintenanceSince: string | null = null;
  for (const row of (data ?? []) as { key: string; value: unknown; updated_at: string | null }[]) {
    const key = row.key.slice(LIVE.length) as ControlKey;
    if (!(key in CONTROL_DEFAULTS)) continue;
    const v = parseControl(key, row.value);
    if (v === undefined) continue;
    (controls as unknown as Record<string, unknown>)[key] = v;
    if (key === "maintenanceMode") maintenanceSince = row.updated_at;
  }
  const now = { controls, maintenanceSince };
  if (mark === changes) known = { ...now, at: Date.now() };
  return now;
}

export async function controlsNow(): Promise<ControlsNow> {
  if (known && Date.now() - known.at < CONTROLS_TTL_MS) return known;
  // Just failed: not asked again by every request meanwhile.
  if (Date.now() - failedAt < RETRY_MS) return lastResort();
  const mine = (reading ??= read()
    .catch((err: unknown) => {
      logger.warn({ err }, "[settings] platform settings could not be read");
      return null;
    })
    .finally(() => {
      reading = null;
    }));
  const fresh = await mine;
  if (fresh) return fresh;
  failedAt = Date.now();
  return lastResort();
}

const lastResort = (): ControlsNow => (known && Date.now() - known.at < KEEP_KNOWN_MS ? known : { controls: CONTROL_DEFAULTS, maintenanceSince: null });

export async function controls(): Promise<Controls> {
  return (await controlsNow()).controls;
}

/** What a new school starts with (Advanced Settings). Nothing to write while every module is on, as before. */
export async function newSchoolFeatures(): Promise<{ enabled_features?: Record<string, boolean> }> {
  const f = (await controls()).defaultEnabledFeatures;
  return Object.values(f).some((v) => !v) ? { enabled_features: f } : {};
}
