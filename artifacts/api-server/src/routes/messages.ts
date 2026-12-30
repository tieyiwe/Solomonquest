import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { msg as localized } from "../i18n";
import { dispatch } from "../lib/notifications";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { schoolRoleOf, tenantLookupFailed } from "../lib/tenant";
import { isViewOnly } from "../lib/viewSession";

const MAX_SUBJECT_CHARS = 300;
const MAX_BODY_CHARS = 20000;

const router: IRouter = Router();

/** The lists come 200 at a time: ?offset=200 is the next page (an older message could be neither listed nor found). */
const PAGE = 200;
const offsetOf = (req: AuthenticatedRequest): number => {
  const n = Number(req.query.offset);
  return Number.isInteger(n) && n > 0 && n < 1_000_000 ? n : 0;
};

/**
 * Messages belong to the school they were sent in (school_id, the sender's
 * active school). Someone in several schools reads, answers and deletes each
 * school's messages while working in it; messages from the platform team
 * (no school) show in every school. A super admin isn't tied to a school.
 */
export function inSchool<Q extends { or: (filter: string) => Q }>(query: Q, req: AuthenticatedRequest): Q {
  if (req.userRole === "super_admin") return query;
  const sid = req.schoolId && /^[0-9a-f-]{36}$/i.test(req.schoolId) ? req.schoolId : "00000000-0000-0000-0000-000000000000";
  return query.or(`school_id.eq.${sid},school_id.is.null`);
}
const messageInSchool = (msg: { school_id?: unknown }, req: AuthenticatedRequest) =>
  req.userRole === "super_admin" || msg.school_id == null || msg.school_id === req.schoolId;

// ─── GET /messages/unread-count ───────────────────────────────────────────────
// Must be defined before /messages/:id to avoid "unread-count" being caught as an id

router.get(
  "/messages/unread-count",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { count, error } = await inSchool(
      supabaseAdmin
        .from("internal_messages")
        .select("id", { count: "exact", head: true })
        .eq("to_user_id", req.userId ?? "")
        .eq("is_read", false)
        .not("deleted_by", "cs", `["${req.userId}"]`),
      req,
    );

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    res.json({ count: count ?? 0 });
  }
);

// ─── GET /messages/sent ───────────────────────────────────────────────────────

router.get(
  "/messages/sent",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const userId = req.userId ?? "";

    const { data, error } = await inSchool(
      supabaseAdmin
      .from("internal_messages")
      .select(
        `
        id,
        subject,
        body,
        is_read,
        created_at,
        thread_id,
        parent_id,
        to_user_id,
        profiles!internal_messages_to_user_id_fkey (
          id,
          first_name,
          last_name,
          avatar_url,
          internal_email
        )
      `
      )
      .eq("from_user_id", userId)
      .is("parent_id", null)
      .not("deleted_by", "cs", `["${userId}"]`),
      req,
    )
      .order("created_at", { ascending: false })
      .order("id")
      .range(offsetOf(req), offsetOf(req) + PAGE - 1);

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    const messageIds = (data ?? []).map((m: Record<string, unknown>) => m.id as string);
    const threadCounts = await fetchThreadCounts(messageIds);

    const result = (data ?? []).map((m: Record<string, unknown>) => {
      const profile = m.profiles as Record<string, unknown> | null;
      return {
        id: m.id,
        subject: m.subject,
        body_preview: typeof m.body === "string" ? m.body.slice(0, 120) : "",
        to_user: profile
          ? {
              id: profile.id,
              name: `${profile.first_name ?? ""} ${profile.last_name ?? ""}`.trim(),
              avatar_url: profile.avatar_url ?? null,
              internal_email: profile.internal_email ?? null,
            }
          : null,
        is_read: m.is_read,
        created_at: m.created_at,
        thread_count: threadCounts[m.id as string] ?? 0,
      };
    });

    res.json(result);
  }
);

// ─── GET /messages/inbox ──────────────────────────────────────────────────────

router.get(
  "/messages/inbox",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const userId = req.userId ?? "";
    const folder = (req.query.folder as string) ?? "inbox";

    let query = supabaseAdmin
      .from("internal_messages")
      .select(
        `
        id,
        subject,
        body,
        is_read,
        created_at,
        thread_id,
        parent_id,
        from_user_id,
        profiles!internal_messages_from_user_id_fkey (
          id,
          first_name,
          last_name,
          avatar_url,
          internal_email
        )
      `
      )
      .is("parent_id", null)
      .not("deleted_by", "cs", `["${userId}"]`)
      .order("created_at", { ascending: false })
      .order("id");

    if (folder === "sent") {
      query = query.eq("from_user_id", userId);
    } else if (folder === "unread") {
      query = query.eq("to_user_id", userId).eq("is_read", false);
    } else {
      // inbox (default)
      query = query.eq("to_user_id", userId);
    }

    const { data, error } = await inSchool(query, req).range(offsetOf(req), offsetOf(req) + PAGE - 1);

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    const messageIds = (data ?? []).map((m: Record<string, unknown>) => m.id as string);
    const threadCounts = await fetchThreadCounts(messageIds);

    const result = (data ?? []).map((m: Record<string, unknown>) => {
      const profile = m.profiles as Record<string, unknown> | null;
      return {
        id: m.id,
        subject: m.subject,
        body_preview: typeof m.body === "string" ? m.body.slice(0, 120) : "",
        from_user: profile
          ? {
              id: profile.id,
              name: `${profile.first_name ?? ""} ${profile.last_name ?? ""}`.trim(),
              avatar_url: profile.avatar_url ?? null,
              internal_email: profile.internal_email ?? null,
            }
          : null,
        is_read: m.is_read,
        created_at: m.created_at,
        thread_count: threadCounts[m.id as string] ?? 0,
      };
    });

    res.json(result);
  }
);

// ─── GET /messages/:id ────────────────────────────────────────────────────────

router.get(
  "/messages/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const userId = req.userId ?? "";
    const messageId = req.params.id;

    const { data: message, error } = await supabaseAdmin
      .from("internal_messages")
      .select(
        `
        id,
        subject,
        body,
        is_read,
        read_at,
        created_at,
        thread_id,
        parent_id,
        from_user_id,
        to_user_id,
        deleted_by,
        school_id,
        from_profile:profiles!internal_messages_from_user_id_fkey (
          id,
          first_name,
          last_name,
          avatar_url,
          internal_email
        ),
        to_profile:profiles!internal_messages_to_user_id_fkey (
          id,
          first_name,
          last_name,
          avatar_url,
          internal_email
        )
      `
      )
      .eq("id", messageId)
      .maybeSingle();

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    if (!message || !messageInSchool(message as { school_id?: unknown }, req)) {
      res.status(404).json({ error: "Message not found" });
      return;
    }

    const msg = message as Record<string, unknown>;

    // Verify caller is sender or recipient
    if (msg.from_user_id !== userId && msg.to_user_id !== userId) {
      res.status(403).json({ error: "Access denied" });
      return;
    }

    // Check if deleted for this user
    const deletedBy = (msg.deleted_by as string[]) ?? [];
    if (deletedBy.includes(userId)) {
      res.status(404).json({ error: "Message not found" });
      return;
    }

    // Mark as read if recipient (not from a read-only "View school" tab, which changes nothing).
    if (msg.to_user_id === userId && !msg.is_read && !isViewOnly(req) && !req.helpSession) {
      await supabaseAdmin
        .from("internal_messages")
        .update({ is_read: true, read_at: new Date().toISOString() })
        .eq("id", messageId);
    }
    // Reading a message from someone reads the notification about their
    // messages too (it stayed unread in the bell and the student badge after
    // the message was opened).
    if (msg.to_user_id === userId) {
      await supabaseAdmin
        .from("notifications")
        .update({ is_read: true })
        .eq("user_id", userId)
        .eq("type", "new_message")
        .eq("is_read", false)
        .eq("metadata->>collapseKey", `messages_from:${msg.from_user_id as string}`);
    }

    // Fetch thread replies (direct children of this message)
    const { data: replies } = await supabaseAdmin
      .from("internal_messages")
      .select(
        `
        id,
        subject,
        body,
        is_read,
        created_at,
        from_user_id,
        profiles!internal_messages_from_user_id_fkey (
          id,
          first_name,
          last_name,
          avatar_url,
          internal_email
        )
      `
      )
      .eq("parent_id", messageId)
      .not("deleted_by", "cs", `["${userId}"]`)
      .order("created_at", { ascending: true });

    const fromProfile = msg.from_profile as Record<string, unknown> | null;
    const toProfile = msg.to_profile as Record<string, unknown> | null;

    // The answers in it that were written to the reader are read with it: they
    // are in no list of their own, so the unread count stayed up for good.
    if (!isViewOnly(req) && !req.helpSession && (replies ?? []).some((r) => !r.is_read && r.from_user_id !== userId)) {
      await supabaseAdmin
        .from("internal_messages")
        .update({ is_read: true, read_at: new Date().toISOString() })
        .in("id", (replies ?? []).map((r) => r.id as string))
        .eq("to_user_id", userId)
        .eq("is_read", false);
    }

    const thread = (replies ?? []).map((r: Record<string, unknown>) => {
      const rProfile = r.profiles as Record<string, unknown> | null;
      return {
        id: r.id,
        subject: r.subject,
        body: r.body,
        is_read: r.is_read,
        created_at: r.created_at,
        from_user: rProfile
          ? {
              id: rProfile.id,
              name: `${rProfile.first_name ?? ""} ${rProfile.last_name ?? ""}`.trim(),
              avatar_url: rProfile.avatar_url ?? null,
              internal_email: rProfile.internal_email ?? null,
            }
          : null,
      };
    });

    res.json({
      id: msg.id,
      subject: msg.subject,
      body: msg.body,
      is_read: msg.is_read,
      read_at: msg.read_at,
      created_at: msg.created_at,
      thread_id: msg.thread_id,
      parent_id: msg.parent_id,
      from_user: fromProfile
        ? {
            id: fromProfile.id,
            name: `${fromProfile.first_name ?? ""} ${fromProfile.last_name ?? ""}`.trim(),
            avatar_url: fromProfile.avatar_url ?? null,
            internal_email: fromProfile.internal_email ?? null,
          }
        : null,
      to_user: toProfile
        ? {
            id: toProfile.id,
            name: `${toProfile.first_name ?? ""} ${toProfile.last_name ?? ""}`.trim(),
            avatar_url: toProfile.avatar_url ?? null,
            internal_email: toProfile.internal_email ?? null,
          }
        : null,
      thread,
    });
  }
);

// ─── POST /messages ───────────────────────────────────────────────────────────

router.post(
  "/messages",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const userId = req.userId ?? "";
    const { to_user_id, subject, body, parent_id } = req.body as {
      to_user_id?: string;
      subject?: string;
      body?: string;
      parent_id?: string;
    };

    if (!to_user_id || !subject || !body) {
      res.status(400).json({ error: "to_user_id, subject, and body are required" });
      return;
    }
    // Sizes and types: a 2 MB body was stored whole, and then e-mailed as the notice's text.
    if (typeof to_user_id !== "string" || typeof subject !== "string" || typeof body !== "string" || (parent_id !== undefined && parent_id !== null && typeof parent_id !== "string")) {
      res.status(400).json({ error: "to_user_id, subject, and body must be text" });
      return;
    }
    if (!subject.trim() || !body.trim() || subject.length > MAX_SUBJECT_CHARS || body.length > MAX_BODY_CHARS) {
      res.status(400).json({ error: `The subject can have at most ${MAX_SUBJECT_CHARS} characters and the message ${MAX_BODY_CHARS}.`, code: "message_too_long" });
      return;
    }

    // Validate recipient exists and is in same school
    const { data: recipient, error: recipientError } = await supabaseAdmin
      .from("profiles")
      .select("id, school_id, role, first_name, last_name")
      .eq("id", to_user_id)
      .maybeSingle();

    if (recipientError || !recipient) {
      res.status(400).json({ error: "Recipient not found" });
      return;
    }

    const senderSchoolId = req.schoolId ?? null;
    // Messages stay inside one school. The check used to be skipped when
    // the sender had no school, so any freshly signed-up account (no school
    // yet) could message any user on the platform. super_admin is
    // platform-wide; a reply to the other party of an existing conversation
    // (e.g. answering a super admin) is checked against the parent below.
    const crossSchoolOk = req.userRole === "super_admin";
    // A member of the sender's school (who may be working in another of
    // their schools right now).
    let recipientInSchool = false;
    if (!crossSchoolOk && senderSchoolId) {
      try {
        recipientInSchool = (await schoolRoleOf(recipient.id as string, senderSchoolId)) !== null;
      } catch {
        tenantLookupFailed(res);
        return;
      }
    }
    if (!crossSchoolOk && !parent_id && !recipientInSchool) {
      res.status(400).json({ error: "Recipient is not in the same school" });
      return;
    }

    // Resolve thread_id from parent if provided
    let threadId: string | null = null;
    if (parent_id) {
      const { data: parentMsg } = await supabaseAdmin
        .from("internal_messages")
        .select("id, thread_id, from_user_id, to_user_id, school_id")
        .eq("id", parent_id)
        .maybeSingle();

      // parent_id is client input: without this check anyone could attach a
      // reply under any conversation on the platform, and GET /messages/:id
      // would show it to that conversation's two participants.
      if (
        !parentMsg ||
        (parentMsg.from_user_id !== userId && parentMsg.to_user_id !== userId) ||
        !messageInSchool(parentMsg as { school_id?: unknown }, req)
      ) {
        res.status(400).json({ error: "Parent message not found" });
        return;
      }

      // A reply goes to the other participant of that conversation, or (as
      // for a new message) to someone in the sender's own school.
      const otherParty = parentMsg.from_user_id === userId ? parentMsg.to_user_id : parentMsg.from_user_id;
      // A reply goes to the other person of that conversation and nobody
      // else: addressed to a third person it was still filed under the
      // conversation, where the other party read a message never sent to them
      // (and the third person got a reply to a conversation they can't open).
      if (to_user_id !== otherParty) {
        res.status(400).json({ error: "A reply goes to the other person in the conversation. Start a new message to write to someone else.", code: "reply_recipient" });
        return;
      }
      // They have left this school since: they would be told of a message they can't open.
      // (A conversation with the platform team is no school's, or theirs to answer from anywhere.)
      if (!crossSchoolOk && parentMsg.school_id && !recipientInSchool && recipient.role !== "super_admin") {
        res.status(400).json({ error: "Recipient is not in the same school" });
        return;
      }

      threadId = (parentMsg as Record<string, unknown>).thread_id as string | null ?? parent_id;
    }

    // A message from the platform team belongs to no school, unless the person
    // is a member of the super admin's own: stamped with that school, someone
    // of another one was notified of a message they could never open.
    let messageSchoolId = senderSchoolId;
    if (crossSchoolOk && senderSchoolId) {
      try {
        if ((await schoolRoleOf(recipient.id as string, senderSchoolId)) === null) messageSchoolId = null;
      } catch {
        tenantLookupFailed(res);
        return;
      }
    }

    // Get sender name for notification
    const { data: senderProfile } = await supabaseAdmin
      .from("profiles")
      .select("first_name, last_name")
      .eq("id", userId)
      .maybeSingle();

    const senderName = senderProfile
      ? `${(senderProfile as Record<string, unknown>).first_name ?? ""} ${(senderProfile as Record<string, unknown>).last_name ?? ""}`.trim()
      : "Someone";

    // Insert message
    const { data: newMessage, error: insertError } = await supabaseAdmin
      .from("internal_messages")
      .insert({
        from_user_id: userId,
        to_user_id,
        subject: subject.trim(),
        body: body.trim(),
        parent_id: parent_id ?? null,
        thread_id: threadId,
        school_id: messageSchoolId,
      })
      .select()
      .single();

    if (insertError) {
      res.status(400).json({ error: insertError.message });
      return;
    }

    // The recipient's notification: in-app (the bell counts it once, under
    // Messages) and an e-mail per their preferences ("chat"). One unread
    // notification per sender: further messages from them (in this or a new
    // conversation) update that one instead of adding rows and e-mails until
    // the person has read them, so nobody can flood someone's inbox by
    // starting new conversations.
    const conversation = threadId ?? (newMessage as Record<string, unknown>).id as string;
    dispatch({
      recipients: [{ userId: to_user_id }],
      type: "new_message",
      category: "chat",
      title: localized("notifications.chat_message.title", { name: senderName }),
      body: subject.trim(),
      link: `/messages?id=${(newMessage as Record<string, unknown>).id as string}`,
      schoolId: messageSchoolId,
      about: [userId],
      metadata: { message_id: (newMessage as Record<string, unknown>).id, thread_id: conversation },
      collapseKey: `messages_from:${userId}`,
    });

    res.status(201).json(newMessage);
  }
);

// ─── DELETE /messages/:id ─────────────────────────────────────────────────────

router.delete(
  "/messages/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const userId = req.userId ?? "";
    const messageId = req.params.id;

    // Fetch message to verify access and get current deleted_by
    const { data: message, error: fetchError } = await supabaseAdmin
      .from("internal_messages")
      .select("id, from_user_id, to_user_id, deleted_by, school_id")
      .eq("id", messageId)
      .maybeSingle();

    if (fetchError || !message || !messageInSchool(message as { school_id?: unknown }, req)) {
      res.status(404).json({ error: "Message not found" });
      return;
    }

    const msg = message as Record<string, unknown>;

    if (msg.from_user_id !== userId && msg.to_user_id !== userId) {
      res.status(403).json({ error: "Access denied" });
      return;
    }

    // Written only over the list that was read: both people deleting it at the
    // same moment each wrote their own name alone, and it came back for one.
    let stored = msg.deleted_by as string[] | null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const deletedBy = stored ?? [];
      if (deletedBy.includes(userId)) {
        res.json({ success: true });
        return;
      }
      let write = supabaseAdmin.from("internal_messages").update({ deleted_by: [...deletedBy, userId] }).eq("id", messageId);
      write = stored === null ? write.is("deleted_by", null) : write.eq("deleted_by", JSON.stringify(stored));
      const { data: written, error: updateError } = await write.select("id").maybeSingle();
      if (updateError) {
        res.status(500).json({ error: updateError.message });
        return;
      }
      if (written) {
        res.json({ success: true });
        return;
      }
      const { data: again } = await supabaseAdmin.from("internal_messages").select("deleted_by").eq("id", messageId).maybeSingle();
      if (!again) {
        res.status(404).json({ error: "Message not found" });
        return;
      }
      stored = again.deleted_by as string[] | null;
    }
    res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
  }
);

// ─── helpers ──────────────────────────────────────────────────────────────────

async function fetchThreadCounts(messageIds: string[]): Promise<Record<string, number>> {
  if (messageIds.length === 0) return {};

  const { data } = await supabaseAdmin
    .from("internal_messages")
    .select("parent_id")
    .in("parent_id", messageIds);

  const counts: Record<string, number> = {};
  for (const row of (data ?? []) as Array<{ parent_id: string }>) {
    counts[row.parent_id] = (counts[row.parent_id] ?? 0) + 1;
  }
  return counts;
}

export default router;
