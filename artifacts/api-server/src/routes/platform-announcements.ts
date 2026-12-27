import { Router, type IRouter, type Request, type Response } from "express";
import { recipientLocale } from "../i18n";
import { logPlatformAction } from "../lib/auditLog";
import { isSmtpConfigured } from "../lib/email";
import { logger } from "../lib/logger";
import { must } from "../lib/must";
import { rowIdFor } from "../lib/namedUuid";
import {
  activeFor,
  BODY_MAX,
  COLS,
  forgetActive,
  isSetupMissing,
  parseLink,
  parseTexts,
  sendInBackground,
  stateOf,
  takeBackNotifications,
  textFor,
  TITLE_MAX,
  type Announcement,
} from "../lib/platformAnnouncements";
import { requireSuperAdmin } from "../lib/platformPermissions";
import { supabaseAdmin } from "../lib/supabase";
import { viewedBy } from "../lib/viewAs";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";

/** Announcements from the platform to schools' owners and admins (lib/platformAnnouncements.ts). Writing them: super admins only. */
const router: IRouter = Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LISTED = 50;
const MAX_SCHOOLS = 1000;
const SETUP = { code: "setup_missing", error: "Announcements aren't set up yet: run platform-controls.sql in Supabase." };

const failed = (res: Response, err: unknown) => {
  logger.error({ err }, "platform announcements failed");
  res.status(500).json({ error: "Internal server error" });
};
const idOf = (req: Request): string | null => {
  const id = String(req.params.id ?? "").toLowerCase();
  return UUID_RE.test(id) ? id : null;
};

// ─── The console ────────────────────────────────────────────────────────────
router.get("/super-admin/platform-announcements", requireAuth, requireSuperAdmin, async (_req, res): Promise<void> => {
  try {
    const { data, error } = await supabaseAdmin.from("platform_announcements").select(COLS).order("created_at", { ascending: false }).limit(LISTED);
    if (isSetupMissing(error)) {
      res.status(503).json(SETUP);
      return;
    }
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as unknown as Announcement[];
    const authors = [...new Set(rows.map((r) => r.created_by).filter((v): v is string => !!v))];
    const schoolIds = [...new Set(rows.flatMap((r) => r.school_ids ?? []))];
    const [counts, people, schools] = await Promise.all([
      rows.length ? supabaseAdmin.rpc("sq_announcement_counts", { p_ids: rows.map((r) => r.id) }).then(must) : [],
      authors.length ? supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", authors).then(must) : [],
      schoolIds.length ? supabaseAdmin.from("schools").select("id, name").in("id", schoolIds).then(must) : [],
    ]);
    const byId = new Map(((counts ?? []) as { announcement_id: string; people: number; seen: number; dismissed: number; emailed: number; email_failed: number }[]).map((c) => [c.announcement_id, c]));
    const nameOf = new Map((people ?? []).map((p) => [p.id as string, [p.first_name, p.last_name].filter(Boolean).join(" ")]));
    const schoolName = new Map((schools ?? []).map((s) => [s.id as string, s.name as string]));
    res.json({
      emailReady: isSmtpConfigured(),
      announcements: rows.map((a) => {
        const c = byId.get(a.id);
        return {
          id: a.id,
          texts: a.texts,
          link: a.link,
          audience: a.audience,
          // null = every school. One that was deleted since has no name.
          schools: a.school_ids?.map((id) => schoolName.get(id) ?? null) ?? null,
          endsAt: a.ends_at,
          byEmail: a.by_email,
          createdAt: a.created_at,
          createdBy: (a.created_by && nameOf.get(a.created_by)) || null,
          withdrawnAt: a.withdrawn_at,
          state: stateOf(a),
          people: Number(c?.people ?? 0),
          seen: Number(c?.seen ?? 0),
          dismissed: Number(c?.dismissed ?? 0),
          emailed: Number(c?.emailed ?? 0),
          emailFailed: Number(c?.email_failed ?? 0),
        };
      }),
    });
  } catch (err) {
    failed(res, err);
  }
});

router.post("/super-admin/platform-announcements", requireAuth, requireSuperAdmin, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    const b = (req.body ?? {}) as { texts?: unknown; link?: unknown; audience?: unknown; schoolIds?: unknown; endsAt?: unknown; byEmail?: unknown; requestId?: unknown };
    const bad = (code: string, error: string) => void res.status(400).json({ code, error });
    const texts = parseTexts(b.texts);
    if (!texts) return bad("texts_invalid", `Write a title (up to ${TITLE_MAX} characters) and a text (up to ${BODY_MAX}) in each language you use, at least one.`);
    const link = parseLink(b.link);
    if (link === undefined) return bad("link_invalid", "The link must start with https:// or be a page of SolomonQuest such as /help.");
    if (b.audience !== "owners" && b.audience !== "admins") return bad("audience_invalid", "Choose who it is for: owners, or owners and admins.");
    let schoolIds: string[] | null = null;
    if (b.schoolIds !== undefined && b.schoolIds !== null) {
      const given = Array.isArray(b.schoolIds) ? [...new Set(b.schoolIds.map((v) => String(v).toLowerCase()))] : [];
      if (!given.length || given.length > MAX_SCHOOLS || given.some((v) => !UUID_RE.test(v))) return bad("schools_invalid", "Choose at least one school.");
      const found = must(await supabaseAdmin.from("schools").select("id").in("id", given).is("deleted_at", null));
      if ((found ?? []).length !== given.length) return bad("schools_invalid", "One of these schools no longer exists. Reload and choose again.");
      schoolIds = given;
    }
    let endsAt: string | null = null;
    if (b.endsAt !== undefined && b.endsAt !== null && b.endsAt !== "") {
      const at = typeof b.endsAt === "string" ? Date.parse(b.endsAt) : NaN;
      if (!Number.isFinite(at) || at <= Date.now() || at > Date.now() + 366 * 86_400_000) return bad("ends_invalid", "The end date must be in the future, within a year.");
      endsAt = new Date(at).toISOString();
    }
    const byEmail = b.byEmail === true;
    if (byEmail && !isSmtpConfigured()) return bad("email_not_ready", "E-mail isn't set up on this server. Send it without e-mail.");

    // The same press again (a double click, a lost answer) finds the first one.
    const id = rowIdFor(`platform-announcement:${req.userId}`, b.requestId);
    const { error } = await supabaseAdmin
      .from("platform_announcements")
      .insert({ id, texts, link, audience: b.audience, school_ids: schoolIds, ends_at: endsAt, by_email: byEmail, created_by: req.userId });
    if (isSetupMissing(error)) {
      res.status(503).json(SETUP);
      return;
    }
    const again = error?.code === "23505";
    if (error && !again) throw new Error(error.message);
    forgetActive();
    if (!again) {
      await logPlatformAction({
        action: "platform_announcement.sent",
        performedBy: req.userId,
        targetType: "announcement",
        targetId: id,
        targetName: textFor(texts, "en").title,
        metadata: { audience: b.audience, schools: schoolIds?.length ?? "all", languages: Object.keys(texts), by_email: byEmail, ends_at: endsAt },
        schoolId: null,
      });
    }
    sendInBackground(id);
    res.status(again ? 200 : 201).json({ id });
  } catch (err) {
    failed(res, err);
  }
});

router.post("/super-admin/platform-announcements/:id/withdraw", requireAuth, requireSuperAdmin, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    const id = idOf(req);
    const { data, error } = id
      ? await supabaseAdmin.from("platform_announcements").select(COLS).eq("id", id).maybeSingle()
      : { data: null, error: null };
    if (isSetupMissing(error)) {
      res.status(503).json(SETUP);
      return;
    }
    if (error) throw new Error(error.message);
    if (!id || !data) {
      res.status(404).json({ error: "Announcement not found" });
      return;
    }
    const mine = must(
      await supabaseAdmin.from("platform_announcements").update({ withdrawn_at: new Date().toISOString(), withdrawn_by: req.userId }).eq("id", id).is("withdrawn_at", null).select("id"),
    );
    forgetActive();
    // Also on a second press: the first may have stopped here.
    await takeBackNotifications(id);
    if (mine?.length) {
      await logPlatformAction({
        action: "platform_announcement.withdrawn",
        performedBy: req.userId,
        targetType: "announcement",
        targetId: id,
        targetName: textFor((data as unknown as Announcement).texts, "en").title,
        schoolId: null,
      });
    }
    res.json({ id, withdrawn: true });
  } catch (err) {
    failed(res, err);
  }
});

// ─── The schools' dashboards ────────────────────────────────────────────────
/** An admin on their own visit: not platform staff looking around in the school, and not a helper. */
const ownVisit = (req: AuthenticatedRequest): boolean => req.userRole === "admin" && !!req.schoolId && !req.viewSession && !req.assistSession && !req.helpSession;

router.get("/platform-announcements", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!ownVisit(req)) {
    res.json([]);
    return;
  }
  try {
    const mine = await activeFor(req.userId!, req.schoolId!);
    if (!mine.length) {
      res.json([]);
      return;
    }
    const asked = String(req.query.locale ?? "");
    const locale = /^(en|pt|fr|es|sw)$/.test(asked) ? (asked as "en") : await recipientLocale(req.userId);
    res.json(mine.map(({ a, seen }) => ({ id: a.id, ...textFor(a.texts, locale), link: a.link, createdAt: a.created_at, seen })));
  } catch (err) {
    failed(res, err);
  }
});

/** It was on their screen; with { dismissed: true }: they put it away. */
router.post("/platform-announcements/:id/seen", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  try {
    if (!ownVisit(req)) {
      res.status(403).json({ error: "Only a school's own admins get these" });
      return;
    }
    const id = idOf(req);
    // Someone looking at the app as this person has not made them see it.
    if (await viewedBy(req).catch(() => "admin")) {
      res.json({ recorded: false });
      return;
    }
    const mine = id ? (await activeFor(req.userId!, req.schoolId!)).find((x) => x.a.id === id) : undefined;
    if (!id || !mine) {
      // Withdrawn, over, or put away already (in another tab): nothing left to do.
      res.json({ recorded: false });
      return;
    }
    const at = new Date().toISOString();
    const dismissed = (req.body as { dismissed?: unknown } | undefined)?.dismissed === true;
    const table = () => supabaseAdmin.from("platform_announcement_people");
    // Not told when it was sent (made an admin since): they count from now, and get no late notification.
    must(await table().upsert({ announcement_id: id, user_id: req.userId, school_id: req.schoolId, notified_at: at, seen_at: at }, { onConflict: "announcement_id,user_id", ignoreDuplicates: true }));
    must(await table().update({ seen_at: at }).eq("announcement_id", id).eq("user_id", req.userId!).is("seen_at", null));
    if (dismissed) must(await table().update({ dismissed_at: at }).eq("announcement_id", id).eq("user_id", req.userId!).is("dismissed_at", null));
    res.json({ recorded: true });
  } catch (err) {
    failed(res, err);
  }
});

export default router;
