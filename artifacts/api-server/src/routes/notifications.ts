import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { roleFeatureAllowed } from "../lib/roleFeatures";
import { inSchool as messagesHere } from "./messages";

const router: IRouter = Router();

// A new internal message is counted (and listed) once, under the bell's
// Messages tab (internal_messages). Its notification row still exists for
// the Notifications page, the student badge and e-mail, but the bell's
// Notifications count and list leave it out: one message used to count twice.
const MESSAGE_TYPE = "new_message";

const fullText = (metadata: unknown): string | null => {
  const full = (metadata as { fullText?: unknown } | null)?.fullText;
  return typeof full === "string" && full ? full : null;
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function missingSchoolColumn(err: { code?: string; message?: string } | null): boolean {
  return !!err && /school_id/.test(err.message ?? "") && (err.code === "42703" || /does not exist|schema cache/i.test(err.message ?? ""));
}

router.get("/notifications", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  // ?limit= (1-50, default 50): the bell dropdown only shows 20.
  const parsed = parseInt(String(req.query.limit ?? ""), 10);
  const limit = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 50) : 50;
  const skipMessages = req.query.messages === "0";
  const build = (cols: string) => {
    let q = supabaseAdmin
      .from("notifications")
      .select(cols)
      .eq("user_id", req.userId ?? "");
    if (skipMessages) q = q.or(`type.is.null,type.neq.${MESSAGE_TYPE}`);
    return q.order("created_at", { ascending: false }).limit(limit);
  };
  const base = "id, type, title, body, message, link, metadata, is_read, created_at";
  let { data, error } = await build(`${base}, school_id`);
  // notifications-delivery.sql not run yet: no school on the rows.
  if (error && missingSchoolColumn(error)) ({ data, error } = await build(base));

  if (error) {
    req.log?.error?.({ err: error.message }, "notifications list failed");
    res.status(500).json({ error: "Could not load notifications" });
    return;
  }

  const rows = (data ?? []) as unknown as Record<string, unknown>[];
  // Which school each one is from: the column, else metadata.schoolId (rows
  // written before notifications-delivery.sql, lib/notificationSchool.ts).
  const schoolOf = (n: Record<string, unknown>): string | null => {
    const v = n.school_id ?? (n.metadata as Record<string, unknown> | null)?.schoolId;
    return typeof v === "string" && UUID_RE.test(v) ? v : null;
  };
  const schoolIds = [...new Set(rows.map(schoolOf).filter((v): v is string => !!v))];
  const names = new Map<string, string>();
  if (schoolIds.length) {
    const { data: schools } = await supabaseAdmin.from("schools").select("id, name").in("id", schoolIds);
    for (const s of schools ?? []) names.set(s.id as string, (s.name as string | null) ?? "");
  }

  const notifications = rows.map((n) => ({
    id: n.id,
    type: n.type ?? "info",
    message: n.title ? `${n.title}${n.body ? ` — ${n.body}` : ""}` : (n.message as string | null) ?? "",
    title: n.title ?? null,
    // All of an announcement's words when read in full; the list and the e-mail carry the start of it.
    body: fullText(n.metadata) ?? n.body ?? null,
    link: n.link ?? (n.metadata as Record<string, unknown> | null)?.link ?? null,
    read: n.is_read ?? false,
    created_at: n.created_at,
    schoolId: schoolOf(n),
    schoolName: schoolOf(n) ? names.get(schoolOf(n)!) ?? null : null,
    // Aliases matching the generated client's Notification type
    // (useListNotifications) — StudentLayout's unread badge reads isRead,
    // so it counted every notification as unread.
    isRead: n.is_read ?? false,
    createdAt: n.created_at,
  }));

  res.json(notifications);
});

router.get("/notifications/unread-count", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const userId = req.userId ?? "";

  const [notifResult, msgResult] = await Promise.all([
    supabaseAdmin
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("is_read", false)
      .or(`type.is.null,type.neq.${MESSAGE_TYPE}`),
    // The same messages the inbox shows: this school's, not deleted.
    messagesHere(
      supabaseAdmin
        .from("internal_messages")
        .select("id", { count: "exact", head: true })
        .eq("to_user_id", userId)
        .eq("is_read", false)
        .not("deleted_by", "cs", `["${userId}"]`),
      req,
    ),
  ]);

  if (notifResult.error || msgResult.error) {
    req.log?.error?.({ err: (notifResult.error ?? msgResult.error)?.message }, "unread count failed");
    res.status(500).json({ error: "Could not load the unread count" });
    return;
  }

  const notifications = notifResult.count ?? 0;
  // Role Permissions: messages switched off for this role aren't counted (they can't be opened).
  const messagesOn = await roleFeatureAllowed(req.schoolId, req.userRole, "messages", req.userId).catch(() => false);
  const messages = messagesOn ? msgResult.count ?? 0 : 0;

  res.json({ notifications, messages, total: notifications + messages });
});

router.put("/notifications/:id/read", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  // Not an id at all: no such notification.
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    res.status(404).json({ error: "Notification not found" });
    return;
  }

  const { error } = await supabaseAdmin
    .from("notifications")
    .update({ is_read: true })
    .eq("id", id)
    .eq("user_id", req.userId ?? "");

  if (error) {
    req.log?.error?.({ err: error.message }, "mark notification read failed");
    res.status(500).json({ error: "Could not mark the notification read" });
    return;
  }

  res.json({ success: true });
});

router.put("/notifications/read-all", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const { error } = await supabaseAdmin
    .from("notifications")
    .update({ is_read: true })
    .eq("user_id", req.userId ?? "")
    .eq("is_read", false);

  if (error) {
    req.log?.error?.({ err: error.message }, "mark all notifications read failed");
    res.status(500).json({ error: "Could not mark notifications read" });
    return;
  }

  res.json({ success: true });
});

// PATCH /notifications/:id/read: removed (alias; the web app uses PUT).

// POST /notifications/read-all: removed (alias; the web app uses PUT).

export default router;
