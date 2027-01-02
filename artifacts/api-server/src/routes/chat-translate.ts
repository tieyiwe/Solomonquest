import { Router } from "express";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { requireSchoolFeature } from "../lib/featureFlags";
import { supabaseAdmin } from "../lib/supabase";
import { CHAT_LANGS, translateMessages, type ChatLang } from "../lib/chatTranslate";
import { assertChannelMember } from "./chat";
import { directHides, writtenAfter } from "../lib/chatHidden";

const router = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = { id: string; channel_id: string; content: string; created_at: string; lang?: string | null; deleted_at?: string | null };

async function loadMessages(ids: string[]): Promise<Row[]> {
  const full = await supabaseAdmin
    .from("chat_messages")
    .select("id, channel_id, content, created_at, lang, deleted_at")
    .in("id", ids);
  if (!full.error) return (full.data ?? []) as Row[];
  // Before chat-translations.sql / chat-message-delete.sql are run, those columns don't exist.
  const basic = await supabaseAdmin.from("chat_messages").select("id, channel_id, content, created_at").in("id", ids);
  return (basic.data ?? []) as Row[];
}

// POST /chat/translate { messageIds: string[], target: "pt" }
// Returns { results: { [id]: { status: "translated", text, sourceLang } | { status: "same" } | { status: "skipped" } }, notice? }
// The school's chat flag (platform console) closes this with the rest of chat:
// it answered with message text while every /chat route refused.
router.post("/chat/translate", requireAuth, requireSchoolFeature("chat"), async (req: AuthenticatedRequest, res): Promise<void> => {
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

  // Only translate messages in channels the reader may read: the same rule
  // as the rest of chat (member, the channel's school is the reader's, a
  // program channel only while they take the program).
  const channelIds = [...new Set(rows.map((r) => r.channel_id))];
  const open = await Promise.all(channelIds.map((id) => assertChannelMember(id, req.userId!)));
  const allowed = new Set(channelIds.filter((_, i) => open[i]));
  // ...and not what they deleted for themselves with the conversation.
  const hides = await directHides(req.userId!, channelIds);
  const readable = rows.filter((r) => allowed.has(r.channel_id) && !r.deleted_at && writtenAfter(r.created_at, hides.get(r.channel_id)?.clearedAt ?? null));

  const outcome = await translateMessages(
    readable.map((r) => ({ id: r.id, content: r.content, lang: r.lang ?? null })),
    target as ChatLang,
    req.schoolId ?? null,
    req.userId ?? null,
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
