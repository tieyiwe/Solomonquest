import { Router } from "express";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { supabaseAdmin } from "../lib/supabase";
import { CHAT_LANGS, translateMessages, type ChatLang } from "../lib/chatTranslate";
import { channelOpenTo } from "./chat";

const router = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = { id: string; channel_id: string; content: string; lang?: string | null; deleted_at?: string | null };

async function loadMessages(ids: string[]): Promise<Row[]> {
  const full = await supabaseAdmin
    .from("chat_messages")
    .select("id, channel_id, content, lang, deleted_at")
    .in("id", ids);
  if (!full.error) return (full.data ?? []) as Row[];
  // Before chat-translations.sql / chat-message-delete.sql are run, those columns don't exist.
  const basic = await supabaseAdmin.from("chat_messages").select("id, channel_id, content").in("id", ids);
  return (basic.data ?? []) as Row[];
}

// POST /chat/translate { messageIds: string[], target: "pt" }
// Returns { results: { [id]: { status: "translated", text, sourceLang } | { status: "same" } | { status: "skipped" } }, notice? }
router.post("/chat/translate", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const body = (req.body ?? {}) as { messageIds?: unknown; target?: unknown };
  const target = body.target;
  if (typeof target !== "string" || !(CHAT_LANGS as readonly string[]).includes(target)) {
    res.status(400).json({ error: "Unsupported language" });
    return;
  }
  const ids = Array.isArray(body.messageIds)
    ? [...new Set(body.messageIds.filter((x): x is string => typeof x === "string" && UUID.test(x)))].slice(0, 80)
    : [];
  if (!ids.length) {
    res.json({ results: {} });
    return;
  }

  const rows = await loadMessages(ids);

  // Only translate messages in channels the reader belongs to.
  const channelIds = [...new Set(rows.map((r) => r.channel_id))];
  const { data: memberships } = await supabaseAdmin
    .from("chat_channel_members")
    .select("channel_id, chat_channels(school_id)")
    .eq("user_id", req.userId!)
    .in("channel_id", channelIds);
  // Same rule as the rest of chat: a channel of a school the reader has left is closed to them.
  const viewer = { schoolId: req.schoolId ?? null, role: req.userRole ?? null };
  const allowed = new Set(
    (memberships ?? [])
      .filter((m) => {
        const rel = (m as { chat_channels?: unknown }).chat_channels as { school_id?: string | null } | { school_id?: string | null }[] | null | undefined;
        return channelOpenTo((Array.isArray(rel) ? rel[0]?.school_id : rel?.school_id) ?? null, viewer);
      })
      .map((m) => m.channel_id as string),
  );
  const readable = rows.filter((r) => allowed.has(r.channel_id) && !r.deleted_at);

  const outcome = await translateMessages(
    readable.map((r) => ({ id: r.id, content: r.content, lang: r.lang ?? null })),
    target as ChatLang,
    req.schoolId ?? null,
  );
  res.json(outcome);
});

// PUT /users/me/chat-auto-translate { enabled: boolean }
router.put("/users/me/chat-auto-translate", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const enabled = (req.body as { enabled?: unknown } | undefined)?.enabled;
  if (typeof enabled !== "boolean") {
    res.status(400).json({ error: "enabled must be true or false" });
    return;
  }
  const { error } = await supabaseAdmin.from("profiles").update({ chat_auto_translate: enabled }).eq("id", req.userId!);
  if (error) {
    res.status(202).json({ saved: false });
    return;
  }
  res.json({ saved: true });
});

export default router;
