import { Router, type IRouter } from "express";
import { ATTACHMENT_MAX_BYTES, singleAttachment } from "../lib/uploadLimits";
import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "../lib/supabase";
import { again, must, mustIfThere } from "../lib/must";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { isViewOnly } from "../lib/viewSession";
import { isFeatureEnabled, requireSchoolFeature } from "../lib/featureFlags";
import { getCachedProfile } from "../lib/profileCache";
import { logUsageEvent } from "../lib/usageTracking";
import { scanFile } from "../lib/fileScan";
import { logger } from "../lib/logger";
import { claimNotificationEvent, notifyUsers } from "../lib/notifications";
import { msg, type Localized } from "../i18n";
import { takesProgram, whoTakesProgram } from "../lib/courseAccess";
import { schoolRoleOf, schoolRolesOf, tenantLookupFailed } from "../lib/tenant";
import { isMembershipRole } from "../lib/memberships";
import { inTurn } from "../lib/checkoutGuard";
import { hiddenIndex } from "../lib/deletedPrograms";
import { clearedAt, directHides, hideDirect, unhideDirect, writtenAfter } from "../lib/chatHidden";
import {
  CHAT_ATTACHMENTS_BUCKET,
  SIGNED_URL_TTL_SECONDS,
  ensurePrivateBucket,
  signPath,
  signPaths,
  storedPathIn,
} from "../lib/privateFiles";

const router: IRouter = Router();

const ATTACHMENTS_BUCKET = CHAT_ATTACHMENTS_BUCKET;

/** Lazily ensures the (private) storage bucket exists — created on first use
 * rather than requiring a manual dashboard step. private-files.sql makes an
 * existing public one private. */
function ensureAttachmentsBucket(): Promise<void> {
  return ensurePrivateBucket(ATTACHMENTS_BUCKET, ATTACHMENT_MAX_BYTES);
}

// ─── helpers ────────────────────────────────────────────────────────────────

/** The user's current school and role (from requireAuth's short cache when warm). */
async function currentSchoolOf(userId: string): Promise<{ schoolId: string | null; role: string | null }> {
  const cached = getCachedProfile(userId);
  if (cached) return { schoolId: cached.schoolId, role: cached.role };
  const { data } = await supabaseAdmin.from("profiles").select("school_id, role").eq("id", userId).maybeSingle();
  return { schoolId: (data?.school_id as string | null) ?? null, role: (data?.role as string | null) ?? null };
}

/**
 * A channel that belongs to a school is only open to people currently in
 * that school. Memberships are not removed when someone moves to another
 * school (accepting another school's invitation, an approved application),
 * so without this a transferred student or teacher kept reading, posting in
 * and getting notified about their old school's channels and DMs.
 * Channels without a school (a super admin's DMs) keep the plain rule.
 */
export function channelOpenTo(channelSchoolId: string | null | undefined, user: { schoolId: string | null; role: string | null }): boolean {
  if (!channelSchoolId) return true;
  if (user.role === "super_admin") return true;
  return user.schoolId === channelSchoolId;
}

/**
 * A program's channel is the room of the people taking the program. Members
 * are added when they enrol (lib/enrollment.ts) and never removed, so a
 * student dropped from every course of the program, or whose course was
 * moved out of it, kept reading and posting in it (and its files, call and
 * notifications). A student or parent is in it only while they take a
 * course of the program (lib/courseAccess.ts takesProgram); staff members
 * keep the plain membership rule. Fails closed on a lookup error.
 */
export async function programChannelOpenTo(
  channel: { type?: unknown; program_id?: unknown } | null | undefined,
  userId: string,
  role: string | null | undefined
): Promise<boolean> {
  if (!channel || channel.type !== "program" || typeof channel.program_id !== "string") return true;
  if (role !== "student" && role !== "parent") return true;
  try {
    return await takesProgram(userId, channel.program_id);
  } catch {
    return false;
  }
}

export async function assertChannelMember(
  channelId: string,
  userId: string
): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from("chat_channel_members")
    .select("channel_id, chat_channels(school_id, type, program_id)")
    .eq("channel_id", channelId)
    .eq("user_id", userId)
    .maybeSingle();
  if (data === null) return false;
  type Rel = { school_id?: string | null; type?: string | null; program_id?: string | null };
  const raw = (data as { chat_channels?: unknown }).chat_channels as Rel | Rel[] | null | undefined;
  const rel = Array.isArray(raw) ? raw[0] : raw;
  const channelSchoolId = rel?.school_id ?? null;
  const viewer = await currentSchoolOf(userId);
  if (!channelOpenTo(channelSchoolId, viewer)) return false;
  // A channel of a program in Deleted programs is gone for everyone. The
  // deleted-program gate refuses its id in a path, but routes that start from
  // a message id (attachment, reactions, edits) reached it.
  if ((await hiddenIndex()).ids.has(channelId)) return false;
  return programChannelOpenTo(rel, userId, viewer.role);
}

/** A message of a channel they are in, and not one they deleted for themselves with the conversation. */
export async function canSeeMessage(message: { channel_id?: unknown; created_at?: unknown }, userId: string): Promise<boolean> {
  const channelId = String(message.channel_id);
  if (!(await assertChannelMember(channelId, userId))) return false;
  return writtenAfter(message.created_at, await clearedAt(channelId, userId));
}

/**
 * The school's own General channel. It belongs to the school, not to a
 * person: it used to be stamped with whoever opened chat first, and that
 * person (often a student) could archive it, delete it for everyone and
 * remove anyone's messages in it. Rows still carrying such a stamp give
 * nobody anything; only the school's admins look after it. (By name too: a
 * school's channel from before it was marked.)
 */
function isSchoolGeneral(channel: Record<string, unknown>): boolean {
  return channel.school_default === true || (channel.type === "public" && channel.name === "General" && !!channel.school_id);
}
/** Who made a channel, for the rules its creator has; nobody for the school's General. */
const channelCreator = (channel: Record<string, unknown>): string | null => (isSchoolGeneral(channel) ? null : ((channel.created_by as string | null) ?? null));

// ─── Direct messages: one conversation per pair of people per school ───────

/** A super admin "Suspend user" (profile-suspension.sql). False when the column isn't there yet; throws when it can't be told. */
async function isSuspendedAccount(userId: string): Promise<boolean> {
  const data = mustIfThere(await supabaseAdmin.from("profiles").select("is_suspended").eq("id", userId).maybeSingle());
  return (data as { is_suspended?: boolean | null } | null)?.is_suspended === true;
}

/** chat-direct-channels.sql: the pair's key, unique among direct channels. */
function directKeyOf(schoolId: string | null, a: string, b: string): string {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()].sort();
  return `${schoolId ?? "platform"}:${x}:${y}`;
}

const isMissingDirectKey = (err: { code?: string; message?: string } | null | undefined): boolean =>
  !!err && (err.code === "42703" || err.code === "PGRST204" || /direct_key/.test(err.message ?? ""));

type ChannelRow = { id: string; name: string; type: string; school_id: string | null; course_id?: string | null; created_by?: string | null; created_at: string; is_archived?: boolean | null };
const CHANNEL_COLS = "id, name, type, school_id, course_id, created_by, created_at, is_archived";

/** The pair's existing direct channel in this school (by its key, then the older unkeyed ones), or null. */
async function findDirectChannel(userId: string, otherId: string, schoolId: string | null, key: string): Promise<ChannelRow | null> {
  const byKey = await supabaseAdmin.from("chat_channels").select(CHANNEL_COLS).eq("direct_key", key).maybeSingle();
  if (byKey.error && !isMissingDirectKey(byKey.error)) throw new Error(byKey.error.message);
  if (byKey.data) return byKey.data as ChannelRow;

  // Conversations made before chat-direct-channels.sql (or before it was
  // run) have no key: the oldest direct channel of THIS school both are in.
  // A DM of another school (two people who share two schools) is never
  // reused: each school's conversation stays in that school.
  const { data: mine, error: mineErr } = await supabaseAdmin.from("chat_channel_members").select("channel_id").eq("user_id", userId);
  if (mineErr) throw new Error(mineErr.message);
  const ids = (mine ?? []).map((m: { channel_id: string }) => m.channel_id);
  for (let i = 0; i < ids.length; i += 200) {
    const { data: shared, error: sharedErr } = await supabaseAdmin
      .from("chat_channel_members")
      .select("channel_id")
      .eq("user_id", otherId)
      .in("channel_id", ids.slice(i, i + 200));
    if (sharedErr) throw new Error(sharedErr.message);
    const sharedIds = (shared ?? []).map((m: { channel_id: string }) => m.channel_id);
    if (!sharedIds.length) continue;
    let q = supabaseAdmin.from("chat_channels").select(CHANNEL_COLS).eq("type", "direct").in("id", sharedIds);
    q = schoolId ? q.eq("school_id", schoolId) : q.is("school_id", null);
    const { data: rows, error } = await q.order("created_at", { ascending: true }).limit(1);
    if (error) throw new Error(error.message);
    const found = (rows ?? [])[0] as ChannelRow | undefined;
    if (found) {
      // Give it the key, so the next start finds it at once (a keyed one can't exist: it was looked up first).
      await supabaseAdmin.from("chat_channels").update({ direct_key: key }).eq("id", found.id).is("direct_key", null).then(() => {}, () => {});
      return found;
    }
  }
  return null;
}

/**
 * Opens the 1:1 conversation of `userId` and `otherId` in `schoolId`:
 * the existing one (taken out of Archived, both members made sure of) or a
 * new one. Twenty clicks at once make one channel: starts are taken one at a
 * time per pair in this process, and across processes the unique key
 * (chat-direct-channels.sql) lets only one insert win; the others open it.
 * Who may talk to whom is the caller's business (POST /chat/channels).
 */
export async function openDirectChannel(userId: string, otherId: string, schoolId: string | null, name: string): Promise<{ channel: ChannelRow; created: boolean }> {
  const key = directKeyOf(schoolId, userId, otherId);
  return inTurn(`chat-dm:${key}`, async () => {
    const ensureMembers = async (channelId: string) => {
      const { error } = await supabaseAdmin
        .from("chat_channel_members")
        .upsert([{ channel_id: channelId, user_id: userId }, { channel_id: channelId, user_id: otherId }], { onConflict: "channel_id,user_id", ignoreDuplicates: true });
      if (error) throw new Error(error.message);
    };
    const reopen = async (c: ChannelRow) => {
      await ensureMembers(c.id);
      // Deleted by them before: on their list again, without what was deleted. The other person's side stays as it is.
      await unhideDirect(c.id, userId);
      if (c.is_archived) {
        await supabaseAdmin.from("chat_channels").update({ is_archived: false }).eq("id", c.id);
        c.is_archived = false;
      }
      return { channel: c, created: false };
    };

    const existing = await findDirectChannel(userId, otherId, schoolId, key);
    if (existing) return reopen(existing);

    const row = { name, type: "direct", school_id: schoolId, created_by: userId };
    let ins = await supabaseAdmin.from("chat_channels").insert({ ...row, direct_key: key }).select(CHANNEL_COLS).single();
    if (ins.error && isMissingDirectKey(ins.error)) {
      ins = await supabaseAdmin.from("chat_channels").insert(row).select(CHANNEL_COLS).single();
    }
    if (ins.error) {
      // Another server made it in the meantime: open theirs.
      if (ins.error.code === "23505") {
        const theirs = await findDirectChannel(userId, otherId, schoolId, key);
        if (theirs) return reopen(theirs);
      }
      throw new Error(ins.error.message);
    }
    const channel = ins.data as ChannelRow;
    try {
      await ensureMembers(channel.id);
    } catch (err) {
      await supabaseAdmin.from("chat_channels").delete().eq("id", channel.id);
      throw err;
    }
    return { channel, created: true };
  });
}

/** Longest chat message accepted (a long essay pasted in is still fine). */
const MAX_MESSAGE_CHARS = 10_000;
const MAX_CHANNEL_NAME_CHARS = 100;
const MAX_CHANNEL_MEMBERS = 500;
/** A group made by a student or a parent: this many people in all, themselves included. Above it staff, teachers and admins only. */
const MAX_LEARNER_GROUP = 20;
/** New groups a student or parent can make in an hour. */
const MAX_LEARNER_GROUPS_PER_HOUR = 10;
const MAX_EMOJI_CHARS = 32;
/** One emoji (with its skin tone, joined parts, flag or keycap) and nothing else. */
const EMOJI = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u{200D}\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*[\u{E0020}-\u{E007F}]*)$/u;
/** Different reactions one person can put on one message. */
const MAX_REACTIONS_EACH = 20;

/** Validate that a value looks like a UUID v4. */
function isUUID(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

/** True when `messageId` is a message of `channelId` (thread replies must stay in their channel). */
async function isMessageInChannel(messageId: unknown, channelId: string): Promise<boolean> {
  if (!isUUID(messageId)) return false;
  const { data } = await supabaseAdmin.from("chat_messages").select("channel_id").eq("id", messageId).maybeSingle();
  return !!data && data.channel_id === channelId;
}

// ─── Soft delete (chat-message-delete.sql) ─────────────────────────────────
// Deleted messages keep their row (thread_parent_id is `on delete set null`,
// so a hard delete would turn a thread's replies into top-level messages);
// content and attachment are blanked and deleted_at/deleted_by are set.
// Message reads use `select *` so they keep working before the migration has
// been run; filters on deleted_at are only added once the column exists.

let deletedColumnCheck: { at: number; ok: Promise<boolean> } | null = null;
function hasDeletedAtColumn(): Promise<boolean> {
  const now = Date.now();
  // Cache a positive answer for good; re-probe a negative one every minute so
  // running the migration takes effect without a restart.
  if (deletedColumnCheck && (now - deletedColumnCheck.at < 60_000)) return deletedColumnCheck.ok;
  const ok = Promise.resolve(
    supabaseAdmin
      .from("chat_messages")
      .select("deleted_at")
      .limit(1)
      .then(({ error }) => !error, () => false)
  );
  deletedColumnCheck = { at: now, ok };
  ok.then((v) => {
    if (v && deletedColumnCheck) deletedColumnCheck.at = Number.POSITIVE_INFINITY;
  });
  return ok;
}

function isDeletedRow(m: Record<string, unknown> | null | undefined): boolean {
  return !!m && m.deleted_at != null;
}

/** What lists and threads return in place of a deleted message, so a thread
 * keeps its parent and the list keeps its order — nothing of the content. */
function deletedPlaceholder(m: Record<string, unknown>, channelId: string, replyCount: number) {
  return {
    id: m.id,
    deleted: true,
    deletedAt: m.deleted_at ?? null,
    senderId: m.sender_id ?? null,
    createdAt: m.created_at,
    threadReplyCount: replyCount,
    channelId,
    threadParentId: m.thread_parent_id ?? null,
  };
}

/**
 * The object path inside the chat-attachments bucket for a stored
 * attachment value — the storage path (stored from now on) or an older
 * public URL on this project's storage host — or null when it isn't one of
 * ours. Only paths under the message's own channel folder (how uploads are
 * named) are ever returned.
 */
function chatAttachmentPath(stored: unknown, channelId: string): string | null {
  return storedPathIn(stored, ATTACHMENTS_BUCKET, `${channelId}/`);
}

/**
 * Signed URLs for the attachments of a page of messages (one storage call),
 * keyed by message id. The bucket is private, so lists hand out these
 * short-lived links in place of the stored value;
 * GET /chat/messages/:id/attachment issues a fresh one later.
 */
async function signMessageAttachments(rows: Record<string, unknown>[], channelId: string): Promise<Map<string, string>> {
  const pathByMessage = new Map<string, string>();
  for (const m of rows) {
    if (isDeletedRow(m)) continue;
    const p = chatAttachmentPath(m.attachment_url, channelId);
    if (p) pathByMessage.set(m.id as string, p);
  }
  const signed = await signPaths(ATTACHMENTS_BUCKET, Array.from(pathByMessage.values()));
  const out = new Map<string, string>();
  for (const [id, p] of pathByMessage) {
    const url = signed.get(p);
    if (url) out.set(id, url);
  }
  return out;
}

// ─── GET /chat/channels ──────────────────────────────────────────────────────

router.get(
  "/chat/channels",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const includeArchived = req.query.archived === "true";
    // Self-heal: make sure the current user is a member of every public
    // channel in their school. Covers users who joined before their role's
    // enrollment path existed (e.g. a founding admin from before this fix),
    // or anyone whose membership otherwise never got created. Cheap and
    // idempotent — a couple of indexed lookups, no-op if already enrolled.
    // Never from a read-only "View school" tab: that would make the viewing
    // platform account a lasting member of the school's channels (a write,
    // and access that outlives the view).
    // Nor from School assist, for the same reason.
    if (req.userId && req.schoolId && !isViewOnly(req) && !req.assistSession) {
      try {
        await enrollUserInSchoolChannels(req.userId, req.schoolId);
      } catch (e) {
        console.warn("[chat] Self-heal enrollment failed:", e);
      }
    }

    const { data: memberships, error } = await supabaseAdmin
      .from("chat_channel_members")
      .select(
        `
        last_read_at,
        joined_at,
        chat_channels ( * )
      `
      )
      .eq("user_id", req.userId ?? "");
    const viewer = { schoolId: req.schoolId ?? null, role: req.userRole ?? null };

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    const memberChannels = (memberships ?? [])
      .map((m: Record<string, unknown>) => {
        const channel = m.chat_channels as Record<string, unknown> | null;
        if (!channel) return null;
        // Channels of a school the user has since left stay hidden.
        if (!channelOpenTo(channel.school_id as string | null, viewer)) return null;
        return {
          id: channel.id,
          name: channel.name,
          type: channel.type,
          courseId: channel.course_id,
          createdAt: channel.created_at,
          createdBy: channelCreator(channel),
          // Only the school's admins archive or delete it (the menu leaves those out for others).
          schoolGeneral: isSchoolGeneral(channel),
          isArchived: channel.is_archived ?? false,
          lastReadAt: (m.last_read_at as string | null) ?? null,
          // Unread counting starts from the last read mark, or from when the
          // member joined if they've never opened the conversation.
          _unreadSince: ((m.last_read_at ?? m.joined_at) as string | null) ?? null,
        };
      })
      .filter((c): c is NonNullable<typeof c> => c !== null)
      .filter((c) => includeArchived || !c.isArchived);
    // Program channels of a program the student no longer takes are hidden too.
    const closed = new Set<string>();
    for (const m of (memberships ?? []) as Record<string, unknown>[]) {
      const channel = m.chat_channels as Record<string, unknown> | null;
      if (channel && !(await programChannelOpenTo(channel, req.userId ?? "", req.userRole))) closed.add(channel.id as string);
    }
    const openChannels = memberChannels.filter((c) => !closed.has(c.id as string));
    // Direct conversations they deleted for themselves: off the list until
    // something is written in them again, and then with only that.
    const hides = await directHides(req.userId ?? "");
    const newer = new Map<string, boolean>();
    await Promise.all(openChannels.filter((c) => hides.get(c.id as string)?.hidden).map(async (c) => {
      const id = c.id as string;
      const row = must(await supabaseAdmin.from("chat_messages").select("id").eq("channel_id", id).gt("created_at", hides.get(id)!.clearedAt).limit(1).maybeSingle());
      newer.set(id, !!row);
    }));
    const baseChannels = openChannels.filter((c) => newer.get(c.id as string) !== false);

    // Unread count, last message preview and member count for the channel
    // list. Every query is scoped to channels this user is a member of (the
    // membership rows above), so nothing outside their conversations leaks.
    const channelIds = baseChannels.map((c) => c.id as string);
    const memberCountByChannel = new Map<string, number>();
    if (channelIds.length > 0) {
      // Counted by the database, not by reading every member of every conversation.
      const { data: counts } = await supabaseAdmin
        .from("chat_channels")
        .select("id, chat_channel_members(count)")
        .in("id", channelIds);
      for (const r of (counts ?? []) as Array<{ id: string; chat_channel_members: { count: number }[] }>) {
        memberCountByChannel.set(r.id, r.chat_channel_members?.[0]?.count ?? 0);
      }
    }

    const softDelete = await hasDeletedAtColumn();
    const summaries = await Promise.all(
      baseChannels.map(async (c) => {
        const channelId = c.id as string;
        const cleared = hides.get(channelId)?.clearedAt ?? null;
        const [lastRes, unreadRes] = await Promise.all([
          supabaseAdmin
            .from("chat_messages")
            // `*` (not a column list) so this works before deleted_at exists.
            .select("*, profiles:sender_id ( first_name, last_name )")
            .eq("channel_id", channelId)
            .gt("created_at", cleared ?? "-infinity")
            .is("thread_parent_id", null)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle(),
          (() => {
            let q = supabaseAdmin
              .from("chat_messages")
              .select("id", { count: "exact", head: true })
              .eq("channel_id", channelId)
              .is("thread_parent_id", null)
              .neq("sender_id", req.userId ?? "");
            // A message deleted before it was read no longer counts as unread.
            if (softDelete) q = q.is("deleted_at", null);
            if (c._unreadSince) q = q.gt("created_at", c._unreadSince);
            if (cleared) q = q.gt("created_at", cleared);
            return q;
          })(),
        ]);
        const last = lastRes.data as Record<string, unknown> | null;
        const profile = (last?.profiles ?? null) as Record<string, unknown> | null;
        const lastDeleted = isDeletedRow(last);
        const content = lastDeleted ? "" : ((last?.content as string | undefined) ?? "");
        return {
          unreadCount: unreadRes.count ?? 0,
          lastMessage: last
            ? {
                id: last.id,
                content: content.length > 140 ? `${content.slice(0, 140)}…` : content,
                createdAt: last.created_at,
                senderId: last.sender_id,
                senderName: [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || null,
                attachmentName: lastDeleted ? null : (last.attachment_name ?? null),
                deleted: lastDeleted,
              }
            : null,
        };
      })
    );

    const channels = baseChannels.map(({ _unreadSince, ...c }, i) => ({
      ...c,
      unreadCount: summaries[i].unreadCount,
      lastMessage: summaries[i].lastMessage,
      memberCount: memberCountByChannel.get(c.id as string) ?? null,
    }));

    // For direct (1:1) channels, surface the other participant's presence
    // and read-receipt state so the DM header can show "Online"/"Last seen"
    // and messages can show a seen/double-check indicator.
    const directChannelIds = channels.filter((c) => c.type === "direct").map((c) => c.id as string);
    const otherUserByChannel = new Map<string, { id: string; name: string; role: string | null; onlineAt: string | null; lastReadAt: string | null }>();
    if (directChannelIds.length > 0) {
      const { data: allMembers } = await supabaseAdmin
        .from("chat_channel_members")
        .select("channel_id, user_id, last_read_at")
        .in("channel_id", directChannelIds);

      const otherMemberRows = (allMembers ?? []).filter((m) => m.user_id !== req.userId);
      const otherUserIds = Array.from(new Set(otherMemberRows.map((m) => m.user_id as string)));
      const { data: profiles } = otherUserIds.length
        ? await supabaseAdmin.from("profiles").select("id, first_name, last_name, online_at, role").in("id", otherUserIds)
        : { data: [] as Record<string, unknown>[] };
      const profileById = new Map((profiles ?? []).map((p) => [p.id, p]));

      for (const m of otherMemberRows) {
        const profile = profileById.get(m.user_id as string) as Record<string, unknown> | undefined;
        otherUserByChannel.set(m.channel_id as string, {
          id: m.user_id as string,
          name: profile ? [profile.first_name, profile.last_name].filter(Boolean).join(" ") || "Unknown" : "Unknown",
          role: (profile?.role as string) ?? null,
          onlineAt: (profile?.online_at as string) ?? null,
          lastReadAt: (m.last_read_at as string) ?? null,
        });
      }
    }

    // A direct message is named after the OTHER person for each member. The
    // stored name is the one its starter gave it (the person they wrote to),
    // so the person written to saw their own name as the conversation's.
    res.json(
      channels.map((c) => {
        const otherUser = otherUserByChannel.get(c.id as string) ?? null;
        const name = c.type === "direct" && otherUser && otherUser.name !== "Unknown" ? otherUser.name : c.name;
        return { ...c, name, otherUser };
      })
    );
  }
);

// ─── POST /chat/channels/:channelId/read — mark read up to now ──────────────

router.post(
  "/chat/channels/:channelId/read",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const channelId = Array.isArray(req.params.channelId) ? req.params.channelId[0] : req.params.channelId;

    const isMember = await assertChannelMember(channelId, req.userId!);
    if (!isMember) {
      res.status(403).json({ error: "Not a member of this channel" });
      return;
    }

    const { error } = await supabaseAdmin
      .from("chat_channel_members")
      .update({ last_read_at: new Date().toISOString() })
      .eq("channel_id", channelId)
      .eq("user_id", req.userId!);

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    // Reading the channel reads its (collapsed) notification, so the next
    // message notifies again.
    await supabaseAdmin
      .from("notifications")
      .update({ is_read: true })
      .eq("user_id", req.userId!)
      .eq("is_read", false)
      .eq("metadata->>collapseKey", `chat:${channelId}`);

    res.sendStatus(204);
  }
);

// ─── PUT /chat/channels/:channelId/archive ───────────────────────────────────

router.put(
  "/chat/channels/:channelId/archive",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const channelId = Array.isArray(req.params.channelId) ? req.params.channelId[0] : req.params.channelId;
    const { archived } = req.body as { archived?: boolean };

    const isMember = await assertChannelMember(channelId, req.userId!);
    if (!isMember) {
      res.status(403).json({ error: "Not a member of this channel" });
      return;
    }

    // is_archived is on the channel itself, so archiving hides it for every
    // member. Same rule as deleting: anyone in a DM; for a group, school or
    // program channel only its creator or an admin (any member, e.g. a
    // student, could archive the school-wide General channel before).
    const { data: channel } = await supabaseAdmin
      .from("chat_channels")
      .select("*")
      .eq("id", channelId)
      .maybeSingle();
    if (!channel) {
      res.status(404).json({ error: "Channel not found" });
      return;
    }
    const isAdmin = req.userRole === "admin" || req.userRole === "super_admin";
    if (channel.type !== "direct" && channelCreator(channel) !== req.userId && !isAdmin) {
      res.status(403).json({ error: isSchoolGeneral(channel) ? "Only an admin of the school can archive this channel" : "Only the channel's creator or an admin can archive it" });
      return;
    }

    const { data, error } = await supabaseAdmin
      .from("chat_channels")
      .update({ is_archived: archived !== false })
      .eq("id", channelId)
      .select("id, is_archived")
      .single();

    if (error || !data) {
      res.status(404).json({ error: error?.message ?? "Channel not found" });
      return;
    }

    res.json({ id: data.id, isArchived: data.is_archived });
  }
);

// ─── DELETE /chat/channels/:channelId ────────────────────────────────────────

router.delete(
  "/chat/channels/:channelId",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const channelId = Array.isArray(req.params.channelId) ? req.params.channelId[0] : req.params.channelId;

    const { data: channel, error: fetchError } = await supabaseAdmin
      .from("chat_channels")
      .select("*")
      .eq("id", channelId)
      .single();

    if (fetchError || !channel) {
      res.status(404).json({ error: "Channel not found" });
      return;
    }

    const isMember = await assertChannelMember(channelId, req.userId!);

    // A direct conversation goes for the person who deletes it, and only for
    // them (whatever their role: they are one of the two in it).
    if (channel.type === "direct") {
      if (!isMember) {
        res.status(403).json({ error: "You do not have permission to delete this channel" });
        return;
      }
      // ?seen= the time of the last message the page showed them.
      const seen = typeof req.query.seen === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(req.query.seen) && !Number.isNaN(Date.parse(req.query.seen)) ? req.query.seen : null;
      const done = await hideDirect(channel as { id: string; created_at: string }, req.userId!, seen);
      if (!done) {
        // Never the old way instead (gone for both): the page says "only for you".
        res.status(503).json({ code: "not_set_up", error: "Deleting a conversation isn't available yet. Archive it for now." });
        return;
      }
      // Its notification quotes the last message: kept only for one they haven't seen.
      if (done === "hidden") must(await supabaseAdmin.from("notifications").delete().eq("user_id", req.userId!).eq("metadata->>collapseKey", `chat:${channelId}`));
      res.sendStatus(204);
      return;
    }

    const isOwner = channelCreator(channel) === req.userId;
    const isAdmin = req.userRole === "admin" || req.userRole === "super_admin";
    // Private/public channels require the creator or an admin.
    const canDelete = isMember && (isOwner || isAdmin);

    if (!canDelete) {
      res.status(403).json({ error: "You do not have permission to delete this channel" });
      return;
    }

    const { error: deleteError } = await supabaseAdmin
      .from("chat_channels")
      .delete()
      .eq("id", channelId);

    if (deleteError) {
      res.status(500).json({ error: deleteError.message });
      return;
    }

    res.sendStatus(204);
  }
);

// ─── POST /chat/channels ─────────────────────────────────────────────────────

router.post(
  "/chat/channels",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { type, memberIds } = req.body as {
      name?: string;
      type?: string;
      memberIds?: string[];
    };
    // A direct message is named after the other person (each member sees the
    // other's name), so its name is optional.
    let name = (req.body as { name?: unknown }).name;
    // The school the conversation belongs to. A super admin's with people of
    // other schools belongs to none: stamped with the super admin's own school,
    // the others were in a conversation they could never open.
    let channelSchoolId = req.schoolId ?? null;
    if (type === "direct" && (name === undefined || name === null || name === "")) name = "Direct message";

    if (!name || typeof name !== "string" || !name.trim()) {
      res.status(400).json({ error: "name is required" });
      return;
    }
    if (name.length > MAX_CHANNEL_NAME_CHARS) {
      res.status(400).json({ error: `name must be at most ${MAX_CHANNEL_NAME_CHARS} characters` });
      return;
    }

    if (type !== "private" && type !== "direct") {
      res.status(400).json({ error: "type must be 'private' or 'direct'" });
      return;
    }

    if (!Array.isArray(memberIds)) {
      res.status(400).json({ error: "memberIds must be an array" });
      return;
    }
    if (memberIds.length > MAX_CHANNEL_MEMBERS) {
      res.status(400).json({ error: `A channel can have at most ${MAX_CHANNEL_MEMBERS} members` });
      return;
    }

    // Validate all memberIds are UUID strings
    for (const mid of memberIds) {
      if (!isUUID(mid)) {
        res.status(400).json({ error: `Invalid member id: ${mid}` });
        return;
      }
    }

    // Chat is between people of one school. A caller with no active school
    // (an account with a role but no school) or who belongs to no school
    // (a platform supervisor) has nobody to add; a super admin may reach
    // anyone (support), as before.
    const isSuper = req.userRole === "super_admin";
    if (!isSuper && (!req.schoolId || !isMembershipRole(req.userRole))) {
      res.status(403).json({ error: "Chat is only for members of a school.", code: "no_school" });
      return;
    }

    // Every member must belong to the caller's active school, by membership
    // (lib/tenant.ts): someone of this school working in another of their
    // schools right now is a member here, and someone who left is not. This
    // read profiles.school_id before, so the people the Users list shows as
    // "active elsewhere" couldn't be messaged at all.
    const others = Array.from(new Set(memberIds.filter((mid) => mid !== req.userId)));
    if (others.length > 0) {
      let found: Set<string>;
      try {
        if (isSuper) {
          const { data: existingProfiles, error: profilesError } = await supabaseAdmin.from("profiles").select("id").in("id", others);
          if (profilesError) throw new Error(profilesError.message);
          found = new Set((existingProfiles ?? []).map((p: { id: string }) => p.id));
          if (channelSchoolId) {
            const here = await schoolRolesOf(others, channelSchoolId);
            if (others.some((mid) => !here.has(mid))) channelSchoolId = null;
          }
        } else {
          found = new Set((await schoolRolesOf(others, req.schoolId)).keys());
        }
      } catch {
        tenantLookupFailed(res);
        return;
      }
      const missingId = others.find((mid) => !found.has(mid));
      if (missingId) {
        res.status(400).json({ error: `Member not found in your school: ${missingId}`, code: "not_in_school" });
        return;
      }
    }

    // A direct message: the one conversation of these two people in this
    // school, opened again when it exists (also from the "Message" buttons on
    // the Users list, the people cards and the rosters).
    if (type === "direct") {
      if (others.length !== 1) {
        res.status(400).json({
          error: others.length === 0 ? "You can't start a conversation with yourself." : "A direct message channel must have exactly one other member",
          code: others.length === 0 ? "self" : "one_other",
        });
        return;
      }
      const otherId = others[0];
      if (await isSuspendedAccount(otherId)) {
        res.status(403).json({ error: "This person's account is suspended, so they can't be messaged.", code: "suspended" });
        return;
      }
      // The platform writing to someone whose school has chat switched off (or
      // who has no school): they would be told of a message they can't open.
      if (isSuper && !channelSchoolId) {
        const other = await currentSchoolOf(otherId);
        if (other.role !== "super_admin" && (!other.schoolId || !(await isFeatureEnabled(other.schoolId, "chat")))) {
          res.status(403).json({ error: "This person can't open chat (their school has it switched off, or they have no school). Write to them under Messages instead.", code: "chat_unavailable" });
          return;
        }
      }
      let opened: Awaited<ReturnType<typeof openDirectChannel>>;
      try {
        opened = await openDirectChannel(req.userId!, otherId, channelSchoolId, name.trim());
      } catch (err) {
        logger.error({ err: (err as Error).message }, "[chat] Could not open a direct conversation");
        res.status(500).json({ error: "Could not open the conversation. Please try again." });
        return;
      }
      const c = opened.channel;
      res.status(opened.created ? 201 : 200).json({
        id: c.id,
        channelId: c.id,
        existing: !opened.created,
        name: c.name,
        type: c.type,
        courseId: c.course_id ?? null,
        schoolId: c.school_id ?? null,
        createdBy: c.created_by ?? null,
        createdAt: c.created_at,
      });
      return;
    }

    // A channel is a group conversation — the creator plus at least 2 others
    // (3 people total). Anything smaller should be a direct message instead.
    if (type === "private") {
      const otherMembers = new Set(memberIds.filter((mid) => mid !== req.userId));
      if (otherMembers.size < 2) {
        res.status(400).json({
          error: "A channel needs at least 3 people. Use a direct message for just one other person.",
        });
        return;
      }
      // Students and parents: small groups only. (Nobody is added to a group later: this is the only way in.)
      if ((req.userRole === "student" || req.userRole === "parent") && otherMembers.size + 1 > MAX_LEARNER_GROUP) {
        res.status(403).json({
          error: `A group you make can have at most ${MAX_LEARNER_GROUP} people, you included. For a larger one, ask a teacher or the school.`,
          code: "group_too_large",
          max: MAX_LEARNER_GROUP,
        });
        return;
      }
      // ...and not group after group: each new one is a new conversation for
      // its nineteen people, with its own notice and e-mail from the school,
      // so one student could have hundreds of e-mails a minute sent to
      // classmates. Counted in the database (every server, also after a
      // group is deleted); when it can't be counted, nobody is refused.
      if (req.userRole === "student" || req.userRole === "parent") {
        let free = false;
        for (let slot = 1; slot <= MAX_LEARNER_GROUPS_PER_HOUR && !free; slot++) {
          free = await claimNotificationEvent(`chat_groups_made:${req.userId}:${slot}`, 3600);
        }
        if (!free) {
          res.status(429).json({
            error: "You have made several groups in the last hour. Try again later, or ask a teacher or the school.",
            code: "too_many_groups",
          });
          return;
        }
      }
    }

    // Insert channel
    const channelId = randomUUID();
    // What a failure leaves behind goes again: a group with nobody in it, and a second one when they tried again.
    const undo = async () => { await supabaseAdmin.from("chat_channels").delete().eq("id", channelId); };
    const { data: channel, error: channelError } = await supabaseAdmin
      .from("chat_channels")
      .insert({
        id: channelId,
        name,
        type,
        school_id: channelSchoolId,
        created_by: req.userId,
      })
      .select()
      .single();

    if (channelError) {
      await undo();
      logger.error({ err: channelError.message }, "[chat] Could not make a group");
      res.status(500).json({ error: "Could not open the conversation. Please try again." });
      return;
    }

    // Build unique member set: creator + provided memberIds
    const uniqueIds = Array.from(new Set([req.userId!, ...memberIds]));
    const memberRows = uniqueIds.map((uid) => ({
      channel_id: channel.id,
      user_id: uid,
    }));

    const { error: membersError } = await supabaseAdmin
      .from("chat_channel_members")
      .insert(memberRows);

    if (membersError) {
      await undo();
      logger.error({ err: membersError.message }, "[chat] Could not add a group's members");
      res.status(500).json({ error: "Could not open the conversation. Please try again." });
      return;
    }

    res.status(201).json({
      id: channel.id,
      name: channel.name,
      type: channel.type,
      courseId: channel.course_id,
      schoolId: channel.school_id,
      createdBy: channel.created_by,
      createdAt: channel.created_at,
    });
  }
);

// ─── GET /chat/channels/:channelId/messages ──────────────────────────────────

router.get(
  "/chat/channels/:channelId/messages",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const channelId = Array.isArray(req.params.channelId) ? req.params.channelId[0] : req.params.channelId;

    const isMember = await assertChannelMember(channelId, req.userId!);
    if (!isMember) {
      res.status(403).json({ error: "Not a member of this channel" });
      return;
    }

    // Lower bound too: a negative ?limit= passed straight to .limit().
    const limit = Math.max(
      1,
      Math.min(parseInt((req.query.limit as string) ?? "50", 10) || 50, 100)
    );
    const before = req.query.before as string | undefined;

    // What they deleted for themselves stays away. A new reply to a deleted
    // message still arrives: its parent is listed as an empty placeholder.
    const cleared = await clearedAt(channelId, req.userId!);
    let answered: string[] = [];
    if (cleared) {
      const late = must(await supabaseAdmin.from("chat_messages").select("thread_parent_id").eq("channel_id", channelId).not("thread_parent_id", "is", null).gt("created_at", cleared).limit(500));
      answered = Array.from(new Set((late ?? []).map((m) => m.thread_parent_id as string))).slice(0, 100);
    }

    let query = supabaseAdmin
      .from("chat_messages")
      // `*` rather than a column list: picks up deleted_at once
      // chat-message-delete.sql has run, without failing before it has.
      .select(
        `
        *,
        profiles:sender_id (
          first_name,
          last_name,
          avatar_url
        )
      `
      )
      .eq("channel_id", channelId)
      .is("thread_parent_id", null)
      // Newest first so `limit` keeps the most recent page (ascending + limit
      // returned the channel's oldest messages, so busy channels never showed
      // their latest ones). Reversed back to oldest-first below, so the
      // response order is unchanged.
      .order("created_at", { ascending: false })
      .limit(limit);

    if (cleared) query = answered.length ? query.or(`created_at.gt."${cleared}",id.in.(${answered.join(",")})`) : query.gt("created_at", cleared);

    if (before) {
      // Fetch the created_at of the cursor message so we can paginate by timestamp
      const { data: cursorMsg } = await supabaseAdmin
        .from("chat_messages")
        .select("created_at")
        .eq("id", before)
        .eq("channel_id", channelId)
        .maybeSingle();

      if (cursorMsg) {
        query = query.lt("created_at", cursorMsg.created_at);
      }
    }

    const { data: newestFirst, error } = await query;

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    const messages = (newestFirst ?? []).slice().reverse();

    // Fetch reply counts for each top-level message
    const messageIds = (messages ?? []).map(
      (m: Record<string, unknown>) => m.id as string
    );

    let replyCounts: Record<string, number> = {};
    if (messageIds.length > 0) {
      const { data: counts } = await supabaseAdmin
        .from("chat_messages")
        .select("thread_parent_id")
        .gt("created_at", cleared ?? "-infinity")
        .in("thread_parent_id", messageIds);

      if (counts) {
        for (const row of counts as Array<{ thread_parent_id: string }>) {
          replyCounts[row.thread_parent_id] =
            (replyCounts[row.thread_parent_id] ?? 0) + 1;
        }
      }
    }

    const [reactionsByMessage, attachmentUrls] = await Promise.all([
      fetchReactions(messageIds),
      signMessageAttachments(messages as Record<string, unknown>[], channelId),
    ]);

    const result = (messages ?? []).map((m: Record<string, unknown>) => {
      if (isDeletedRow(m) || !writtenAfter(m.created_at, cleared)) return deletedPlaceholder(m, channelId, replyCounts[m.id as string] ?? 0);
      const profile = m.profiles as Record<string, unknown> | null;
      return {
        id: m.id,
        channelId,
        content: m.content,
        threadParentId: m.thread_parent_id,
        isEdited: m.is_edited ?? false,
        editedAt: m.edited_at ?? null,
        replyCount: replyCounts[m.id as string] ?? 0,
        createdAt: m.created_at,
        attachmentUrl: attachmentUrls.get(m.id as string) ?? null,
        attachmentName: m.attachment_name ?? null,
        attachmentType: m.attachment_type ?? null,
        attachmentSize: m.attachment_size ?? null,
        reactions: reactionsByMessage[m.id as string] ?? [],
        sender: {
          id: m.sender_id,
          name:
            [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Unknown",
          firstName: profile?.first_name ?? null,
          lastName: profile?.last_name ?? null,
          avatarUrl: profile?.avatar_url ?? null,
        },
      };
    });

    res.json(result);
  }
);

// ─── Reactions helpers ────────────────────────────────────────────────────────

type ReactionSummary = { emoji: string; count: number; userIds: string[] };

async function fetchReactions(
  messageIds: string[]
): Promise<Record<string, ReactionSummary[]>> {
  if (messageIds.length === 0) return {};

  const { data: rows } = await supabaseAdmin
    .from("chat_message_reactions")
    .select("message_id, user_id, emoji")
    .in("message_id", messageIds);

  const byMessage: Record<string, Record<string, ReactionSummary>> = {};
  for (const row of (rows ?? []) as Array<{ message_id: string; user_id: string; emoji: string }>) {
    const forMessage = (byMessage[row.message_id] ??= {});
    const summary = (forMessage[row.emoji] ??= { emoji: row.emoji, count: 0, userIds: [] });
    summary.count += 1;
    summary.userIds.push(row.user_id);
  }

  const result: Record<string, ReactionSummary[]> = {};
  for (const [messageId, byEmoji] of Object.entries(byMessage)) {
    result[messageId] = Object.values(byEmoji);
  }
  return result;
}

// ─── POST /chat/channels/:channelId/messages ─────────────────────────────────

router.post(
  "/chat/channels/:channelId/messages",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const channelId = Array.isArray(req.params.channelId) ? req.params.channelId[0] : req.params.channelId;

    // Security: verify user is a member of the channel before allowing post
    const isMember = await assertChannelMember(channelId, req.userId!);
    if (!isMember) {
      res.status(403).json({ error: "Not a member of this channel" });
      return;
    }

    const { content, threadParentId: rawThreadParentId } = req.body as {
      content?: string;
      threadParentId?: string;
    };
    const threadParentId = rawThreadParentId || undefined;

    if (typeof content !== "string" || content.trim() === "") {
      res.status(400).json({ error: "content is required" });
      return;
    }
    if (content.length > MAX_MESSAGE_CHARS) {
      res.status(400).json({ error: `Messages can be at most ${MAX_MESSAGE_CHARS.toLocaleString("en")} characters` });
      return;
    }
    if (threadParentId != null && !(await isMessageInChannel(threadParentId, channelId))) {
      res.status(400).json({ error: "threadParentId must be a message in this channel" });
      return;
    }

    const { data: message, error } = await supabaseAdmin
      .from("chat_messages")
      .insert({
        channel_id: channelId,
        sender_id: req.userId,
        content: content.trim(),
        thread_parent_id: threadParentId ?? null,
      })
      .select(
        `
        id,
        content,
        thread_parent_id,
        created_at,
        is_edited,
        edited_at,
        sender_id,
        profiles:sender_id (
          first_name,
          last_name,
          avatar_url
        )
      `
      )
      .single();

    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    const profile = message.profiles as unknown as Record<string, unknown> | null;
    const senderName =
      [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Someone";

    logUsageEvent({ schoolId: req.schoolId!, userId: req.userId, eventType: "chat_message" });

    res.status(201).json({
      id: message.id,
      channelId,
      content: message.content,
      threadParentId: message.thread_parent_id,
      isEdited: message.is_edited ?? false,
      editedAt: message.edited_at ?? null,
      createdAt: message.created_at,
      reactions: [],
      sender: {
        id: message.sender_id,
        name: senderName,
        firstName: profile?.first_name ?? null,
        lastName: profile?.last_name ?? null,
        avatarUrl: profile?.avatar_url ?? null,
      },
    });

    // Notify every other channel member — in-app row now, email if they're
    // not around to see it. Fire-and-forget: don't block the send on this.
    notifyOtherChannelMembers(channelId, req.userId!, senderName, content.trim()).catch((err) =>
      logger.error({ err }, "Failed to notify channel members of new chat message")
    );
  }
);

async function notifyOtherChannelMembers(
  channelId: string,
  senderId: string,
  senderName: string,
  content: string | Localized
): Promise<void> {
  // Asked again when there is no answer: without its channel, a message went out
  // unchecked (to people who have left the school) and as if it were a private one.
  const [members, channel] = await again(() => Promise.all([
    supabaseAdmin.from("chat_channel_members").select("user_id").eq("channel_id", channelId).then(must),
    supabaseAdmin.from("chat_channels").select("school_id, type, program_id").eq("id", channelId).maybeSingle().then(must),
  ]));
  if (!channel) return;

  let recipientIds = (members ?? [])
    .map((m: Record<string, unknown>) => m.user_id as string)
    .filter((id) => id !== senderId);

  // Members who have left the channel's school no longer get its messages
  // (title + preview) as notifications or emails. Someone who still belongs
  // to it but is working in another of their schools right now does: the
  // notification names the school and opens the chat there. (This used to
  // follow the active school, so a multi-school member heard nothing.)
  const channelSchoolId = (channel?.school_id as string | null | undefined) ?? null;
  if (channelSchoolId && recipientIds.length > 0) {
    let open: Set<string>;
    try {
      const [profiles, roles] = await again(() => Promise.all([
        supabaseAdmin.from("profiles").select("id, role").in("id", recipientIds).then(must),
        schoolRolesOf(recipientIds, channelSchoolId),
      ]));
      const supers = new Set((profiles ?? []).filter((p) => p.role === "super_admin").map((p) => p.id as string));
      open = new Set(recipientIds.filter((id) => roles.has(id) || supers.has(id)));
    } catch {
      open = new Set(); // a failed lookup notifies nobody rather than someone who left
    }
    recipientIds = recipientIds.filter((id) => open.has(id));
    // ...and nor do students (or parents) who no longer take the channel's program.
    if (channel?.type === "program" && typeof channel.program_id === "string" && recipientIds.length > 0) {
      try {
        const programId = channel.program_id;
        const roles = await again(() => schoolRolesOf(recipientIds, channelSchoolId));
        const learners = new Set(recipientIds.filter((id) => roles.get(id) === "student" || roles.get(id) === "parent"));
        const taking = await again(() => whoTakesProgram(programId, [...learners]));
        recipientIds = recipientIds.filter((id) => !learners.has(id) || taking.has(id));
      } catch {
        recipientIds = []; // a failed lookup notifies nobody rather than someone who left
      }
    }
  }

  if (recipientIds.length === 0) return;

  const preview = typeof content === "string" && content.length > 140 ? `${content.slice(0, 140)}…` : content;

  await notifyUsers({
    userIds: recipientIds,
    type: "chat_message",
    category: "chat",
    title: msg("notifications.chat_message.title", { name: senderName }),
    body: preview,
    link: `/chat?channel=${channelId}`,
    schoolId: channelSchoolId,
    about: [senderId],
    metadata: { channelId },
    // A busy channel: one unread notification per person, updated with the
    // latest message, and one e-mail until they've read it (it used to be a
    // row and an e-mail to every member for every single message).
    collapseKey: `chat:${channelId}`,
    // By e-mail only to those who asked for it; a one-to-one message always.
    groupChat: channel.type !== "direct",
  });
}

// ─── POST /chat/channels/:channelId/attachments ──────────────────────────────
// Uploads pass through this server (not client-direct-to-storage, unlike the
// rest of the app) specifically so the file can be scanned before it's ever
// stored or shown to anyone.

router.post(
  "/chat/channels/:channelId/attachments",
  requireAuth, requireSchoolFeature("chat"),
  singleAttachment("file"), // 10 MB (was 25 MB)
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { channelId } = req.params;

    const isMember = await assertChannelMember(channelId, req.userId!);
    if (!isMember) {
      res.status(403).json({ error: "Not a member of this channel" });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: "No file uploaded" });
      return;
    }

    const threadParentId = (req.body as { threadParentId?: string }).threadParentId || undefined;
    if (threadParentId != null && !(await isMessageInChannel(threadParentId, String(channelId)))) {
      res.status(400).json({ error: "threadParentId must be a message in this channel" });
      return;
    }

    const scan = await scanFile(req.file.buffer, req.file.originalname);
    if (!scan.allowed) {
      res.status(422).json({ error: scan.reason ?? "This file could not be sent.", flagged: true });
      return;
    }

    await ensureAttachmentsBucket();

    const safeName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    const path = `${channelId}/${Date.now()}-${safeName}`;

    // The mimetype is client-claimed: storing an
    // HTML/SVG/XML/JS upload under its own type made the attachment link
    // render active content when opened. Serve those as opaque downloads.
    // Any "+xml" type (e.g. application/rss+xml) is rendered as a document
    // too, so it is caught along with the named ones; the type is the
    // client's claim, not the file's.
    const ACTIVE_CONTENT = /^(text\/html|application\/xhtml\+xml|image\/svg|text\/xml|application\/xml|text\/xsl|text\/javascript|application\/(x-)?javascript|application\/ecmascript|text\/ecmascript)|\+xml\b/i;
    const storedContentType = ACTIVE_CONTENT.test(req.file.mimetype) ? "application/octet-stream" : req.file.mimetype;

    const { error: uploadError } = await supabaseAdmin.storage
      .from(ATTACHMENTS_BUCKET)
      .upload(path, req.file.buffer, { contentType: storedContentType, upsert: false });

    if (uploadError) {
      res.status(500).json({ error: uploadError.message });
      return;
    }

    const { data: message, error } = await supabaseAdmin
      .from("chat_messages")
      .insert({
        channel_id: channelId,
        sender_id: req.userId,
        content: req.file.originalname,
        thread_parent_id: threadParentId ?? null,
        // The storage path, not a URL: the bucket is private, and readers
        // get short-lived signed URLs (lists, GET /chat/messages/:id/attachment).
        attachment_url: path,
        attachment_name: req.file.originalname,
        attachment_type: req.file.mimetype,
        attachment_size: req.file.size,
      })
      .select(
        `
        id,
        content,
        thread_parent_id,
        created_at,
        is_edited,
        edited_at,
        sender_id,
        attachment_url,
        attachment_name,
        attachment_type,
        attachment_size,
        profiles:sender_id (
          first_name,
          last_name,
          avatar_url
        )
      `
      )
      .single();

    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    const profile = message.profiles as unknown as Record<string, unknown> | null;
    const signedUrl = await signPath(ATTACHMENTS_BUCKET, path);

    res.status(201).json({
      id: message.id,
      channelId,
      content: message.content,
      threadParentId: message.thread_parent_id,
      isEdited: message.is_edited ?? false,
      editedAt: message.edited_at ?? null,
      createdAt: message.created_at,
      attachmentUrl: signedUrl,
      attachmentPath: path,
      attachmentUrlExpiresIn: SIGNED_URL_TTL_SECONDS,
      attachmentName: message.attachment_name,
      attachmentType: message.attachment_type,
      attachmentSize: message.attachment_size,
      reactions: [],
      sender: {
        id: message.sender_id,
        name:
          [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Unknown",
        firstName: profile?.first_name ?? null,
        lastName: profile?.last_name ?? null,
        avatarUrl: profile?.avatar_url ?? null,
      },
    });

    const senderName =
      [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Someone";
    notifyOtherChannelMembers(channelId, req.userId!, senderName, msg("notifications.chat_message.file", { name: req.file.originalname })).catch(
      (err) => logger.error({ err }, "Failed to notify channel members of new chat attachment")
    );
  }
);

// ─── GET /chat/channels/:channelId/messages/:messageId/thread ────────────────

router.get(
  "/chat/channels/:channelId/messages/:messageId/thread",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const channelId = Array.isArray(req.params.channelId) ? req.params.channelId[0] : req.params.channelId;
    const messageId = Array.isArray(req.params.messageId) ? req.params.messageId[0] : req.params.messageId;

    const isMember = await assertChannelMember(channelId, req.userId!);
    if (!isMember) {
      res.status(403).json({ error: "Not a member of this channel" });
      return;
    }

    const { data: replies, error } = await supabaseAdmin
      .from("chat_messages")
      .select(
        `
        *,
        profiles:sender_id (
          first_name,
          last_name,
          avatar_url
        )
      `
      )
      .eq("channel_id", channelId)
      .eq("thread_parent_id", messageId)
      .gt("created_at", (await clearedAt(channelId, req.userId!)) ?? "-infinity")
      .order("created_at", { ascending: true });

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    const replyIds = (replies ?? []).map((m: Record<string, unknown>) => m.id as string);
    const [reactionsByMessage, attachmentUrls] = await Promise.all([
      fetchReactions(replyIds),
      signMessageAttachments((replies ?? []) as Record<string, unknown>[], channelId),
    ]);

    const result = (replies ?? []).map((m: Record<string, unknown>) => {
      if (isDeletedRow(m)) return deletedPlaceholder(m, channelId, 0);
      const profile = m.profiles as Record<string, unknown> | null;
      return {
        id: m.id,
        channelId,
        content: m.content,
        threadParentId: m.thread_parent_id,
        isEdited: m.is_edited ?? false,
        editedAt: m.edited_at ?? null,
        createdAt: m.created_at,
        attachmentUrl: attachmentUrls.get(m.id as string) ?? null,
        attachmentName: m.attachment_name ?? null,
        attachmentType: m.attachment_type ?? null,
        attachmentSize: m.attachment_size ?? null,
        reactions: reactionsByMessage[m.id as string] ?? [],
        sender: {
          id: m.sender_id,
          name:
            [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Unknown",
          firstName: profile?.first_name ?? null,
          lastName: profile?.last_name ?? null,
          avatarUrl: profile?.avatar_url ?? null,
        },
      };
    });

    res.json(result);
  }
);

// ─── GET /chat/messages/:messageId/attachment ────────────────────────────────
// A fresh short-lived signed URL for a message's attachment, for members of
// the message's channel only. Realtime-delivered messages carry the stored
// storage path (not a usable URL), and signed URLs from the message list
// expire after an hour, so the chat UI calls this to (re)open a file.

router.get(
  "/chat/messages/:messageId/attachment",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const messageId = Array.isArray(req.params.messageId) ? req.params.messageId[0] : req.params.messageId;
    if (!isUUID(messageId)) {
      res.status(404).json({ error: "Attachment not found" });
      return;
    }

    const { data: message } = await supabaseAdmin
      .from("chat_messages")
      .select("*")
      .eq("id", messageId)
      .maybeSingle();

    // One answer for "no such message" and "not a member", so ids can't be probed.
    if (!message || !(await canSeeMessage(message, req.userId!))) {
      res.status(404).json({ error: "Attachment not found" });
      return;
    }

    const path = isDeletedRow(message) ? null : chatAttachmentPath(message.attachment_url, message.channel_id as string);
    if (!path) {
      res.status(404).json({ error: "Attachment not found" });
      return;
    }

    const url = await signPath(ATTACHMENTS_BUCKET, path);
    if (!url) {
      res.status(502).json({ error: "Could not create a download link. Please try again." });
      return;
    }

    res.json({
      url,
      name: message.attachment_name ?? null,
      type: message.attachment_type ?? null,
      expiresIn: SIGNED_URL_TTL_SECONDS,
    });
  }
);

// ─── GET /chat/messages/:messageId/reactions ─────────────────────────────────

router.get(
  "/chat/messages/:messageId/reactions",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { messageId } = req.params;

    // Security: this had no scoping at all, so any authenticated user could
    // read the reactions (and the reacting users' ids) on any message in any
    // channel of any school just by guessing/leaking a message id. The POST
    // sibling below already gated on channel membership; do the same here.
    const { data: message } = await supabaseAdmin
      .from("chat_messages")
      .select("channel_id, created_at")
      .eq("id", messageId as string)
      .maybeSingle();

    if (!message) {
      res.status(404).json({ error: "Message not found" });
      return;
    }

    const isMember = await canSeeMessage(message, req.userId!);
    if (!isMember) {
      res.status(403).json({ error: "You are not a member of this channel" });
      return;
    }

    const reactionsByMessage = await fetchReactions([messageId as string]);
    res.json({ reactions: reactionsByMessage[messageId as string] ?? [] });
  }
);

// ─── POST /chat/messages/:messageId/reactions ────────────────────────────────
// Toggle: if the caller already reacted with this emoji, remove it; otherwise add it.

router.post(
  "/chat/messages/:messageId/reactions",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { messageId } = req.params;
    const { emoji } = req.body as { emoji?: string };

    if (typeof emoji !== "string" || emoji.trim() === "") {
      res.status(400).json({ error: "emoji is required" });
      return;
    }
    if (emoji.length > MAX_EMOJI_CHARS) {
      res.status(400).json({ error: "emoji is too long" });
      return;
    }
    // Any 32 characters were taken: words under somebody's message that no
    // teacher or admin could remove, in no notification and no history.
    if (!EMOJI.test(emoji)) {
      res.status(400).json({ error: "Choose an emoji", code: "not_an_emoji" });
      return;
    }

    const { data: message } = await supabaseAdmin
      .from("chat_messages")
      .select("*")
      .eq("id", messageId)
      .maybeSingle();

    if (!message) {
      res.status(404).json({ error: "Message not found" });
      return;
    }

    const isMember = await canSeeMessage(message, req.userId!);
    if (!isMember) {
      res.status(403).json({ error: "Not a member of this channel" });
      return;
    }

    if (isDeletedRow(message)) {
      res.status(409).json({ error: "This message was deleted" });
      return;
    }

    const existing = must(await supabaseAdmin
      .from("chat_message_reactions")
      .select("id")
      .eq("message_id", messageId)
      .eq("user_id", req.userId!)
      .eq("emoji", emoji)
      .maybeSingle());

    if (existing) {
      must(await supabaseAdmin.from("chat_message_reactions").delete().eq("id", existing.id));
    } else {
      const { count } = await supabaseAdmin.from("chat_message_reactions").select("id", { count: "exact", head: true }).eq("message_id", messageId).eq("user_id", req.userId!);
      if ((count ?? 0) >= MAX_REACTIONS_EACH) {
        res.status(409).json({ error: "You have reacted to this message many times already", code: "too_many_reactions" });
        return;
      }
      // Two taps at once: the first one's row is there already.
      const { error } = await supabaseAdmin
        .from("chat_message_reactions")
        .insert({ message_id: messageId, user_id: req.userId!, emoji });
      if (error && error.code !== "23505") throw new Error(error.message);
    }

    const reactionsByMessage = await fetchReactions([messageId as string]);
    res.json({ reactions: reactionsByMessage[messageId as string] ?? [] });
  }
);

// ─── Edit history ─────────────────────────────────────────────────────────────
// Messages can be edited after sending, but only within a short window — and
// every prior version is kept, not overwritten.

const EDIT_WINDOW_MS = 3 * 60 * 1000;

// ─── PATCH /chat/messages/:messageId ───────────────────────────────────────────

router.patch(
  "/chat/messages/:messageId",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { messageId } = req.params;
    const { content } = req.body as { content?: string };

    if (typeof content !== "string" || content.trim() === "") {
      res.status(400).json({ error: "content is required" });
      return;
    }
    if (content.length > MAX_MESSAGE_CHARS) {
      res.status(400).json({ error: `Messages can be at most ${MAX_MESSAGE_CHARS.toLocaleString("en")} characters` });
      return;
    }

    const { data: message } = await supabaseAdmin
      .from("chat_messages")
      .select("*")
      .eq("id", messageId)
      .maybeSingle();

    if (!message) {
      res.status(404).json({ error: "Message not found" });
      return;
    }

    if (isDeletedRow(message)) {
      res.status(409).json({ error: "This message was deleted and can't be edited" });
      return;
    }

    if (message.sender_id !== req.userId || !(await canSeeMessage(message, req.userId!))) {
      res.status(403).json({ error: "You can only edit your own messages" });
      return;
    }

    const ageMs = Date.now() - new Date(message.created_at as string).getTime();
    if (ageMs > EDIT_WINDOW_MS) {
      res.status(403).json({ error: "This message is too old to edit" });
      return;
    }

    const trimmed = content.trim();
    if (trimmed === message.content) {
      res.json({ id: message.id, content: message.content, isEdited: false, editedAt: null });
      return;
    }

    const { error: historyError } = await supabaseAdmin.from("chat_message_edits").insert({
      message_id: messageId,
      previous_content: message.content,
      edited_by: req.userId!,
    });

    if (historyError) {
      // Don't silently drop the previous version — if the history row can't
      // be saved, refuse the edit rather than let "(edited)" show up with a
      // gap in the history.
      logger.error({ err: historyError, messageId }, "Failed to record chat message edit history");
      res.status(500).json({ error: "Failed to save edit history" });
      return;
    }

    const editedAt = new Date().toISOString();
    // Deleted while this edit was on its way: the text is not put back into
    // the deleted message (the column is there once chat-message-delete.sql is run).
    let write = supabaseAdmin
      .from("chat_messages")
      .update({ content: trimmed, is_edited: true, edited_at: editedAt, ...("lang" in message ? { lang: null } : {}) })
      .eq("id", messageId);
    if ("deleted_at" in message) write = write.is("deleted_at", null);
    const { data: written, error } = await write.select("id");

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    if (!written?.length) {
      // ...and the old text this edit had just filed is not kept either.
      await supabaseAdmin.from("chat_message_edits").delete().eq("message_id", messageId);
      res.status(409).json({ error: "This message was deleted and can't be edited" });
      return;
    }

    res.json({ id: messageId, content: trimmed, isEdited: true, editedAt });
  }
);

// ─── DELETE /chat/messages/:messageId ──────────────────────────────────────────
// Soft delete. Allowed for: the sender (while still a member of the
// channel); the channel's creator for group channels (the same "owner" the
// channel DELETE route recognises — there are no per-member roles); a school
// admin of the channel's school; a super_admin.

router.delete(
  "/chat/messages/:messageId",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const messageId = Array.isArray(req.params.messageId) ? req.params.messageId[0] : req.params.messageId;
    if (!isUUID(messageId)) {
      res.status(404).json({ error: "Message not found" });
      return;
    }

    const { data: message } = await supabaseAdmin
      .from("chat_messages")
      .select("*")
      .eq("id", messageId)
      .maybeSingle();

    if (!message) {
      res.status(404).json({ error: "Message not found" });
      return;
    }

    const channelId = message.channel_id as string;
    const [{ data: channel }, isMember] = await Promise.all([
      supabaseAdmin.from("chat_channels").select("*").eq("id", channelId).maybeSingle(),
      canSeeMessage(message, req.userId!),
    ]);

    if (!channel) {
      res.status(404).json({ error: "Message not found" });
      return;
    }

    const isSender = message.sender_id === req.userId && isMember;
    const isChannelOwner = channel.type !== "direct" && channelCreator(channel) === req.userId && isMember;
    const isSchoolAdmin =
      req.userRole === "super_admin" ||
      (req.userRole === "admin" && !!req.schoolId && channel.school_id === req.schoolId);

    if (!isSender && !isChannelOwner && !isSchoolAdmin) {
      // Don't confirm the message exists to someone outside the channel.
      res.status(isMember ? 403 : 404).json({
        error: isMember ? "You can only delete your own messages" : "Message not found",
      });
      return;
    }

    const replyCountRes = await supabaseAdmin
      .from("chat_messages")
      .select("id", { count: "exact", head: true })
      .eq("thread_parent_id", messageId);
    const replyCount = replyCountRes.count ?? 0;

    if (isDeletedRow(message)) {
      res.json(deletedPlaceholder(message, channelId, replyCount));
      return;
    }

    const deletedAt = new Date().toISOString();
    const { data: updated, error: updateError } = await supabaseAdmin
      .from("chat_messages")
      .update({
        content: "",
        attachment_url: null,
        attachment_name: null,
        attachment_type: null,
        attachment_size: null,
        deleted_at: deletedAt,
        deleted_by: req.userId,
      })
      .eq("id", messageId)
      .select("*")
      .single();

    if (updateError || !updated) {
      const missingColumn = /deleted_(at|by)/i.test(updateError?.message ?? "");
      logger.error({ err: updateError, messageId }, "Failed to delete chat message");
      res.status(missingColumn ? 503 : 500).json({
        error: missingColumn
          ? "Message deletion isn't set up yet (run chat-message-delete.sql)"
          : "Failed to delete message",
      });
      return;
    }

    // Old versions and reactions go with it. Failures are logged, not
    // surfaced: the message itself is already blanked.
    const [editsRes, reactionsRes] = await Promise.all([
      supabaseAdmin.from("chat_message_edits").delete().eq("message_id", messageId),
      supabaseAdmin.from("chat_message_reactions").delete().eq("message_id", messageId),
    ]);
    if (editsRes.error) logger.error({ err: editsRes.error, messageId }, "Failed to remove edit history of deleted chat message");
    if (reactionsRes.error) logger.error({ err: reactionsRes.error, messageId }, "Failed to remove reactions of deleted chat message");

    const storagePath = chatAttachmentPath(message.attachment_url, channelId);
    if (storagePath) {
      const { error: storageError } = await supabaseAdmin.storage.from(ATTACHMENTS_BUCKET).remove([storagePath]);
      if (storageError) logger.error({ err: storageError, messageId }, "Failed to remove deleted chat attachment from storage");
    }

    res.json(deletedPlaceholder(updated as Record<string, unknown>, channelId, replyCount));
  }
);

// ─── GET /chat/messages/:messageId/edits ───────────────────────────────────────

router.get(
  "/chat/messages/:messageId/edits",
  requireAuth, requireSchoolFeature("chat"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { messageId } = req.params;

    const { data: message } = await supabaseAdmin
      .from("chat_messages")
      .select("*")
      .eq("id", messageId)
      .maybeSingle();

    if (!message) {
      res.status(404).json({ error: "Message not found" });
      return;
    }

    const isMember = await canSeeMessage(message, req.userId!);
    if (!isMember) {
      res.status(403).json({ error: "Not a member of this channel" });
      return;
    }

    // Deleting a message removes its history too; never serve old versions.
    if (isDeletedRow(message)) {
      res.json({ history: [] });
      return;
    }

    const { data: edits, error } = await supabaseAdmin
      .from("chat_message_edits")
      .select("previous_content, edited_at")
      .eq("message_id", messageId)
      .order("edited_at", { ascending: true });

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    const history = [
      ...(edits ?? []).map((e) => ({ content: e.previous_content as string, editedAt: e.edited_at as string })),
      { content: message.content as string, editedAt: null },
    ];

    res.json({ history });
  }
);

// POST /chat/channels/setup-school and GET /chat/users: removed (never
// called by the web app; it finds people with GET /users/search).

export default router;

// ─── Exported helper — called from invitations.ts ────────────────────────────

/**
 * The school's General channel (everyone who joins is put in it), made on
 * first need. ONE per school: it used to be "look for a public channel named
 * General, else insert one", so people joining at the same moment (a new
 * school's staff accepting their invitations) each made one, and once there
 * were two, the lookup (maybeSingle) failed and EVERY later join made
 * another. The channel is now marked (chat_channels.school_default, unique
 * per school: membership-lifecycle.sql), so a second insert collides and the
 * loser uses the winner's. Without that column yet: the oldest by name.
 */
async function schoolGeneralChannel(schoolId: string): Promise<string | null> {
  const marked = await supabaseAdmin.from("chat_channels").select("id").eq("school_id", schoolId).eq("school_default", true).limit(1);
  const hasMark = !marked.error;
  if (marked.data?.[0]) return marked.data[0].id as string;

  const { data: byName } = await supabaseAdmin
    .from("chat_channels")
    .select("id")
    .eq("school_id", schoolId)
    .eq("type", "public")
    .eq("name", "General")
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1);
  if (byName?.[0]) {
    // An older school's General: it becomes the marked one (the same row for everyone asking).
    if (hasMark) await supabaseAdmin.from("chat_channels").update({ school_default: true }).eq("id", byName[0].id as string);
    return byName[0].id as string;
  }

  const { data: created, error: createErr } = await supabaseAdmin
    .from("chat_channels")
    .insert({ name: "General", type: "public", school_id: schoolId, created_by: null, ...(hasMark ? { school_default: true } : {}) })
    .select("id")
    .single();
  if (created) return created.id as string;
  if (createErr?.code === "23505") {
    // Someone joining at the same moment made it: use theirs.
    const { data: theirs } = await supabaseAdmin.from("chat_channels").select("id").eq("school_id", schoolId).eq("school_default", true).limit(1);
    if (theirs?.[0]) return theirs[0].id as string;
  }
  console.error("[chat] Failed to create General channel:", createErr?.message);
  return null;
}

/**
 * Ensure a "General" public channel exists for the school, then add the user
 * to every public channel in that school they are not yet a member of.
 * Also adds the creatorId (inviting admin) to the General channel if not
 * present and still a member of the school.
 */
export async function enrollUserInSchoolChannels(
  userId: string,
  schoolId: string,
  creatorId?: string
): Promise<void> {
  // 1. Ensure General channel exists
  const generalId = await schoolGeneralChannel(schoolId);
  if (!generalId) return;

  // 2. Fetch all public channels for this school
  const { data: publicChannels } = await supabaseAdmin
    .from("chat_channels")
    .select("id")
    .eq("school_id", schoolId)
    .eq("type", "public");

  const channelIds = (publicChannels ?? []).map((c: { id: string }) => c.id).sort();
  if (channelIds.length === 0) return;

  // 3. Join the ones the user isn't in yet (a row that is already there is
  // left alone: a plain insert failed the whole batch when one existed).
  await supabaseAdmin
    .from("chat_channel_members")
    .upsert(channelIds.map((cid) => ({ channel_id: cid, user_id: userId })), { onConflict: "channel_id,user_id", ignoreDuplicates: true });

  // 4. Also add creatorId (admin) to General channel if not already there,
  // and only while they still belong to the school (an inviter who has left
  // since was put back into its chat by a later acceptance).
  if (creatorId && creatorId !== userId && (await schoolRoleOf(creatorId, schoolId).catch(() => null))) {
    await supabaseAdmin
      .from("chat_channel_members")
      .upsert({ channel_id: generalId, user_id: creatorId }, { onConflict: "channel_id,user_id", ignoreDuplicates: true });
  }
}
