import { learnerIdOf } from "../lib/assistContext";
import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { msg, type Localized } from "../i18n";
import { dispatch } from "../lib/notifications";
import { schoolRolesOf, rolesHeldInBy } from "../lib/tenant";
import { logger } from "../lib/logger";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { requireSchoolFeature } from "../lib/featureFlags";
import { logUsageEvent } from "../lib/usageTracking";

// A school id no school has: "no school" matches nothing (an empty string is not a uuid and errors).
const NO_SCHOOL = "00000000-0000-0000-0000-000000000000";

const router: IRouter = Router();

// ---------------------------------------------------------------------------
// Content length limits
// ---------------------------------------------------------------------------
const TITLE_MAX_LENGTH = 255;
const CONTENT_MAX_LENGTH = 10000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// The only reaction types the UI offers buttons for — always present in a
// breakdown (as 0) even when nobody has used them yet, so the frontend
// never has to guard against a missing key.
const REACTION_TYPES = ["like", "heart", "celebrate"] as const;

/**
 * Sets the caller's one reaction on a topic or comment. Not an upsert:
 * the "one per user" rule is enforced by PARTIAL unique indexes
 * (forum-reaction-indexes.sql), which ON CONFLICT (PostgREST's on_conflict)
 * cannot target, so an upsert failed every time. A concurrent first
 * reaction that loses the insert race (23505) updates the winner's row.
 */
async function saveReaction(
  existingId: string | undefined,
  row: { topic_id: string | null; comment_id: string | null; user_id: string; reaction: string }
): Promise<{ message: string } | null> {
  if (existingId) {
    const { error } = await supabaseAdmin.from("forum_reactions").update({ reaction: row.reaction }).eq("id", existingId);
    return error;
  }
  const { error } = await supabaseAdmin.from("forum_reactions").insert(row);
  if (error?.code !== "23505") return error;
  let retry = supabaseAdmin.from("forum_reactions").update({ reaction: row.reaction }).eq("user_id", row.user_id);
  retry = row.comment_id
    ? retry.eq("comment_id", row.comment_id).is("topic_id", null)
    : retry.eq("topic_id", row.topic_id!).is("comment_id", null);
  const { error: retryError } = await retry;
  return retryError;
}

function emptyReactionCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const type of REACTION_TYPES) counts[type] = 0;
  return counts;
}

function buildReactionBreakdown(
  rows: { reaction: string; user_id: string }[],
  viewerId: string | undefined
): { reactionCounts: Record<string, number>; myReaction: string | null } {
  const reactionCounts = emptyReactionCounts();
  let myReaction: string | null = null;
  for (const row of rows) {
    reactionCounts[row.reaction] = (reactionCounts[row.reaction] ?? 0) + 1;
    if (viewerId && row.user_id === viewerId) myReaction = row.reaction;
  }
  return { reactionCounts, myReaction };
}

async function getProfile(userId: string) {
  const { data } = await supabaseAdmin
    .from("profiles")
    .select("first_name, last_name, avatar_url")
    .eq("id", userId)
    .single();
  return data ?? null;
}

/**
 * Forum notifications go to the people who can still open the topic: members
 * of its school, and for a course or program topic only its teacher, the
 * school's admins and students actively enrolled (canAccessForumScope's rule).
 * A commenter who was later dropped from the course, or left the school,
 * used to keep getting "new comment" notifications with the topic's title.
 * Through the shared delivery: the "forum" preference, the school's name,
 * and new comments on one topic collapse into one unread notification.
 */
type ForumNotice = { collapse?: "comments" | "reactions" | "mentions"; email?: boolean; emailCap?: { key: string; anHour: number } };

async function whoCanSeeTopic(topicId: string, userIds: string[]): Promise<{ ids: string[]; schoolId: string | null }> {
  const { data: topic } = await supabaseAdmin
    .from("forum_topics")
    .select("school_id, course_id, program_id")
    .eq("id", topicId)
    .maybeSingle();
  if (!topic?.school_id) return { ids: [], schoolId: null };
  const schoolId = topic.school_id as string;
  const roles = await schoolRolesOf(userIds, schoolId);
  const members = userIds.filter((id) => roles.has(id));
  const courseIds: string[] = [];
  const teachers = new Set<string>();
  if (topic.course_id) {
    const { data: c } = await supabaseAdmin.from("courses").select("id, teacher_id").eq("id", topic.course_id as string).maybeSingle();
    if (c) {
      courseIds.push(c.id as string);
      if (c.teacher_id) teachers.add(c.teacher_id as string);
    }
  } else if (topic.program_id) {
    const { data: cs } = await supabaseAdmin.from("courses").select("id, teacher_id").eq("program_id", topic.program_id as string).eq("school_id", schoolId);
    for (const c of cs ?? []) {
      courseIds.push(c.id as string);
      if (c.teacher_id) teachers.add(c.teacher_id as string);
    }
  } else {
    return { ids: members, schoolId };
  }
  const learners = members.filter((id) => roles.get(id) !== "admin" && !teachers.has(id));
  const enrolled = new Set<string>();
  if (courseIds.length && learners.length) {
    const { data: en } = await supabaseAdmin
      .from("course_enrollments")
      .select("student_id")
      .in("course_id", courseIds)
      .in("student_id", learners)
      .eq("status", "active");
    for (const e of en ?? []) enrolled.add(e.student_id as string);
  }
  return { ids: members.filter((id) => roles.get(id) === "admin" || (teachers.has(id) && roles.get(id) === "teacher") || enrolled.has(id)), schoolId };
}

function notifyForum(userIds: string[], topicId: string, title: Localized, link: string, kind: string, opts: ForumNotice = {}): void {
  const unique = Array.from(new Set(userIds.filter(Boolean)));
  if (unique.length === 0) return;
  void (async () => {
    const { ids, schoolId } = await whoCanSeeTopic(topicId, unique);
    if (ids.length === 0) return;
    dispatch({
      recipients: ids.map((userId) => ({ userId })),
      type: kind,
      category: "forum",
      title,
      body: "",
      link,
      schoolId,
      metadata: { topicId },
      collapseKey: opts.collapse ? `forum_${opts.collapse}:${topicId}` : undefined,
      email: opts.email,
      emailCap: opts.emailCap,
    });
  })().catch((err) => logger.error({ err }, "[forum] notification failed"));
}

async function getMentions(topicId?: string, commentId?: string) {
  let query = supabaseAdmin.from("forum_mentions").select("mentioned_user_id");
  query = topicId ? query.eq("topic_id", topicId) : query.eq("comment_id", commentId as string);
  const { data } = await query;
  const userIds = (data ?? []).map((m) => m.mentioned_user_id as string);
  if (userIds.length === 0) return [];

  const { data: profiles } = await supabaseAdmin
    .from("profiles")
    .select("id, first_name, last_name")
    .in("id", userIds);

  return (profiles ?? []).map((p) => ({
    id: p.id,
    firstName: p.first_name,
    lastName: p.last_name,
  }));
}

/**
 * Records @-mentions for a newly created topic/comment and notifies each
 * mentioned user (skipping the author). userIds are trusted to already be
 * validated (same-school) by the caller.
 */
async function recordMentions(
  userIds: string[],
  target: { topicId?: string; commentId?: string; topicIdForNotice: string },
  authorId: string | undefined,
  notifTitle: Localized,
  notifLink: string
) {
  const unique = Array.from(new Set(userIds)).filter((id) => id !== authorId);
  if (unique.length === 0) return;

  await supabaseAdmin.from("forum_mentions").insert(
    unique.map((mentionedUserId) => ({
      topic_id: target.topicId ?? null,
      comment_id: target.commentId ?? null,
      mentioned_user_id: mentionedUserId,
    }))
  );

  // Twenty people a comment, and every one was a new notice and e-mail: one
  // member could fill mailboxes in the school's name.
  notifyForum(unique, target.topicIdForNotice, notifTitle, notifLink, "forum_mention", {
    collapse: "mentions",
    emailCap: { key: `forum_mentions_by:${authorId ?? ""}`, anHour: 5 },
  });
}

/**
 * Validates that every id in mentionedUserIds actually belongs to this
 * school, dropping any that don't rather than erroring — a stale/forged id
 * in the mention list shouldn't block posting.
 */
async function filterValidMentionIds(
  mentionedUserIds: unknown,
  schoolId: string | null | undefined
): Promise<string[]> {
  if (!Array.isArray(mentionedUserIds) || mentionedUserIds.length === 0) return [];
  const ids = mentionedUserIds.filter((id): id is string => typeof id === "string").slice(0, 20);
  if (ids.length === 0) return [];

  if (!schoolId) return [];
  // Members of this school, including those working in another of their
  // schools right now (lib/tenant.ts), never by profiles.school_id alone.
  try {
    const roles = await schoolRolesOf(ids, schoolId);
    return ids.filter((id) => roles.has(id));
  } catch {
    return [];
  }
}

/**
 * Whether the caller may see a topic scoped to this course/program.
 * Unscoped topics (no course_id and no program_id) are open to the whole
 * school. A course-scoped topic is visible to admins, the course's own
 * teacher, and actively-enrolled students/staff. A program-scoped topic
 * follows the same rule across every course in that program.
 */
async function canAccessForumScope(
  req: AuthenticatedRequest,
  courseId: string | null,
  programId: string | null
): Promise<boolean> {
  if (req.userRole === "admin" || req.userRole === "super_admin") return true;
  if (!courseId && !programId) return true;

  if (courseId) {
    const { data: course } = await supabaseAdmin
      .from("courses")
      .select("teacher_id, school_id")
      .eq("id", courseId)
      .maybeSingle();
    // Only from the course's own school (a teacher or student of several).
    if (!course || course.school_id !== req.schoolId) return false;
    if (req.userRole === "teacher") return course.teacher_id === req.userId;
    const { data: enrollment } = await supabaseAdmin
      .from("course_enrollments")
      .select("student_id")
      .eq("course_id", courseId)
      .eq("student_id", learnerIdOf(req.userId))
      .eq("status", "active")
      .maybeSingle();
    return !!enrollment;
  }

  const { data: courses } = await supabaseAdmin
    .from("courses")
    .select("id, teacher_id")
    .eq("program_id", programId as string)
    .eq("school_id", req.schoolId ?? NO_SCHOOL);
  const courseIds = (courses ?? []).map((c) => c.id as string);

  if (req.userRole === "teacher") return (courses ?? []).some((c) => c.teacher_id === req.userId);
  if (courseIds.length === 0) return false;

  const { data: enrollment } = await supabaseAdmin
    .from("course_enrollments")
    .select("student_id")
    .in("course_id", courseIds)
    .eq("student_id", learnerIdOf(req.userId))
    .eq("status", "active")
    .limit(1)
    .maybeSingle();
  return !!enrollment;
}

async function enrichTopic(topic: Record<string, unknown>, viewerId?: string) {
  const [profile, commentCountRes, reactionsRes, mentions] = await Promise.all([
    topic.posted_by ? getProfile(topic.posted_by as string) : Promise.resolve(null),
    supabaseAdmin
      .from("forum_comments")
      .select("id", { count: "exact", head: true })
      .eq("topic_id", topic.id as string),
    supabaseAdmin
      .from("forum_reactions")
      .select("reaction, user_id")
      .eq("topic_id", topic.id as string),
    getMentions(topic.id as string, undefined),
  ]);

  const { reactionCounts, myReaction } = buildReactionBreakdown(reactionsRes.data ?? [], viewerId);

  return {
    id: topic.id,
    schoolId: topic.school_id,
    courseId: topic.course_id,
    programId: topic.program_id ?? null,
    title: topic.title,
    content: topic.content,
    coverImage: topic.cover_image ?? null,
    isPinned: topic.is_pinned,
    postedBy: topic.posted_by,
    postedByProfile: profile,
    commentCount: commentCountRes.count ?? 0,
    reactionCounts,
    myReaction,
    mentions,
    createdAt: topic.created_at,
    updatedAt: topic.updated_at,
  };
}

async function enrichComment(comment: Record<string, unknown>, viewerId?: string) {
  const [profile, reactionsRes, mentions] = await Promise.all([
    comment.posted_by ? getProfile(comment.posted_by as string) : Promise.resolve(null),
    supabaseAdmin
      .from("forum_reactions")
      .select("reaction, user_id")
      .eq("comment_id", comment.id as string),
    getMentions(undefined, comment.id as string),
  ]);

  const { reactionCounts, myReaction } = buildReactionBreakdown(reactionsRes.data ?? [], viewerId);

  return {
    id: comment.id,
    topicId: comment.topic_id,
    content: comment.content,
    postedBy: comment.posted_by,
    postedByProfile: profile,
    reactionCounts,
    myReaction,
    mentions,
    createdAt: comment.created_at,
    updatedAt: comment.updated_at,
  };
}

// Batched version of enrichTopic for list endpoints — one profiles query,
// one comment-count query, one reactions query, and one mentions query
// across all topics, instead of 4 queries per topic.
async function enrichTopics(topics: Record<string, unknown>[], viewerId?: string) {
  if (topics.length === 0) return [];

  const topicIds = topics.map((t) => t.id as string);
  const posterIds = Array.from(
    new Set(topics.filter((t) => t.posted_by).map((t) => t.posted_by as string))
  );

  const [profilesRes, commentsRes, reactionsRes, mentionsRes] = await Promise.all([
    posterIds.length
      ? supabaseAdmin.from("profiles").select("id, first_name, last_name, avatar_url").in("id", posterIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    // Counted by the database: every comment of the school was read to count them.
    supabaseAdmin.from("forum_topics").select("id, forum_comments(count)").in("id", topicIds),
    supabaseAdmin.from("forum_reactions").select("topic_id, reaction, user_id").in("topic_id", topicIds),
    supabaseAdmin.from("forum_mentions").select("topic_id, mentioned_user_id").in("topic_id", topicIds),
  ]);

  const profileById = new Map((profilesRes.data ?? []).map((p) => [p.id as string, p]));

  const commentCountByTopic = new Map<string, number>();
  for (const t of (commentsRes.data ?? []) as { id: string; forum_comments: { count: number }[] }[]) {
    commentCountByTopic.set(t.id, t.forum_comments?.[0]?.count ?? 0);
  }

  const reactionRowsByTopic = new Map<string, { reaction: string; user_id: string }[]>();
  for (const r of reactionsRes.data ?? []) {
    const tid = r.topic_id as string;
    const arr = reactionRowsByTopic.get(tid) ?? [];
    arr.push({ reaction: r.reaction as string, user_id: r.user_id as string });
    reactionRowsByTopic.set(tid, arr);
  }

  const mentionedIdsByTopic = new Map<string, string[]>();
  for (const m of mentionsRes.data ?? []) {
    const tid = m.topic_id as string;
    const arr = mentionedIdsByTopic.get(tid) ?? [];
    arr.push(m.mentioned_user_id as string);
    mentionedIdsByTopic.set(tid, arr);
  }

  const allMentionedIds = Array.from(new Set(Array.from(mentionedIdsByTopic.values()).flat()));
  const { data: mentionProfiles } = allMentionedIds.length
    ? await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", allMentionedIds)
    : { data: [] as { id: string; first_name: string | null; last_name: string | null }[] };
  const mentionProfileById = new Map((mentionProfiles ?? []).map((p) => [p.id, p]));

  return topics.map((topic) => {
    const tid = topic.id as string;
    const profile = topic.posted_by ? profileById.get(topic.posted_by as string) ?? null : null;
    const mentions = (mentionedIdsByTopic.get(tid) ?? []).map((id) => {
      const p = mentionProfileById.get(id);
      return { id, firstName: p?.first_name ?? null, lastName: p?.last_name ?? null };
    });
    const { reactionCounts, myReaction } = buildReactionBreakdown(reactionRowsByTopic.get(tid) ?? [], viewerId);

    return {
      id: topic.id,
      schoolId: topic.school_id,
      courseId: topic.course_id,
      programId: topic.program_id ?? null,
      title: topic.title,
      content: topic.content,
      coverImage: topic.cover_image ?? null,
      isPinned: topic.is_pinned,
      postedBy: topic.posted_by,
      postedByProfile: profile,
      commentCount: commentCountByTopic.get(tid) ?? 0,
      reactionCounts,
      myReaction,
      mentions,
      createdAt: topic.created_at,
      updatedAt: topic.updated_at,
    };
  });
}

async function enrichComments(comments: Record<string, unknown>[], viewerId?: string) {
  if (comments.length === 0) return [];

  const commentIds = comments.map((c) => c.id as string);
  const posterIds = Array.from(
    new Set(comments.filter((c) => c.posted_by).map((c) => c.posted_by as string))
  );

  const [profilesRes, reactionsRes, mentionsRes] = await Promise.all([
    posterIds.length
      ? supabaseAdmin.from("profiles").select("id, first_name, last_name, avatar_url").in("id", posterIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    supabaseAdmin.from("forum_reactions").select("comment_id, reaction, user_id").in("comment_id", commentIds),
    supabaseAdmin.from("forum_mentions").select("comment_id, mentioned_user_id").in("comment_id", commentIds),
  ]);

  const profileById = new Map((profilesRes.data ?? []).map((p) => [p.id as string, p]));

  const reactionRowsByComment = new Map<string, { reaction: string; user_id: string }[]>();
  for (const r of reactionsRes.data ?? []) {
    const cid = r.comment_id as string;
    const arr = reactionRowsByComment.get(cid) ?? [];
    arr.push({ reaction: r.reaction as string, user_id: r.user_id as string });
    reactionRowsByComment.set(cid, arr);
  }

  const mentionedIdsByComment = new Map<string, string[]>();
  for (const m of mentionsRes.data ?? []) {
    const cid = m.comment_id as string;
    const arr = mentionedIdsByComment.get(cid) ?? [];
    arr.push(m.mentioned_user_id as string);
    mentionedIdsByComment.set(cid, arr);
  }

  const allMentionedIds = Array.from(new Set(Array.from(mentionedIdsByComment.values()).flat()));
  const { data: mentionProfiles } = allMentionedIds.length
    ? await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", allMentionedIds)
    : { data: [] as { id: string; first_name: string | null; last_name: string | null }[] };
  const mentionProfileById = new Map((mentionProfiles ?? []).map((p) => [p.id, p]));

  return comments.map((comment) => {
    const cid = comment.id as string;
    const profile = comment.posted_by ? profileById.get(comment.posted_by as string) ?? null : null;
    const mentions = (mentionedIdsByComment.get(cid) ?? []).map((id) => {
      const p = mentionProfileById.get(id);
      return { id, firstName: p?.first_name ?? null, lastName: p?.last_name ?? null };
    });
    const { reactionCounts, myReaction } = buildReactionBreakdown(reactionRowsByComment.get(cid) ?? [], viewerId);

    return {
      id: comment.id,
      topicId: comment.topic_id,
      content: comment.content,
      postedBy: comment.posted_by,
      postedByProfile: profile,
      reactionCounts,
      myReaction,
      mentions,
      createdAt: comment.created_at,
      updatedAt: comment.updated_at,
    };
  });
}

// ---------------------------------------------------------------------------
// GET /forum/topics — list topics
// ---------------------------------------------------------------------------
router.get(
  "/forum/topics",
  requireAuth, requireSchoolFeature("forum"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    let query = supabaseAdmin
      .from("forum_topics")
      .select("*")
      .eq("school_id", req.schoolId ?? "")
      .order("is_pinned", { ascending: false })
      .order("created_at", { ascending: false });

    if (req.query.courseId) {
      query = query.eq("course_id", req.query.courseId as string);
    }
    if (req.query.programId) {
      query = query.eq("program_id", req.query.programId as string);
    }

    const { data, error } = await query;

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    // A course/program-scoped topic is only visible to admins, the
    // course's teacher, and its actively-enrolled students/staff — a
    // student shouldn't see another class's forum just by knowing/guessing
    // its courseId.
    // Asked once per course or program, not once per topic: a school with a
    // few thousand topics made thousands of lookups for every student who
    // opened the forum (12 seconds for 2,000 topics).
    const scopeOk = new Map<string, Promise<boolean>>();
    const visible: Record<string, unknown>[] = [];
    for (const topic of data ?? []) {
      const courseId = (topic.course_id as string | null) ?? null;
      const programId = (topic.program_id as string | null) ?? null;
      const key = `${courseId ?? ""}|${programId ?? ""}`;
      let ok = scopeOk.get(key);
      if (!ok) {
        ok = canAccessForumScope(req, courseId, programId);
        scopeOk.set(key, ok);
      }
      if (await ok) visible.push(topic);
    }

    const topics = await enrichTopics(visible, req.userId);
    res.json(topics);
  }
);

// ---------------------------------------------------------------------------
// POST /forum/topics — create topic (teacher/admin only)
// ---------------------------------------------------------------------------
router.post(
  "/forum/topics",
  requireAuth, requireSchoolFeature("forum"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    // Role check: only teachers and admins (including super_admin) may create topics
    if (
      req.userRole !== "teacher" &&
      req.userRole !== "admin" &&
      req.userRole !== "super_admin"
    ) {
      res.status(403).json({ error: "Only teachers and admins can create topics" });
      return;
    }

    const { courseId, programId, isPinned, mentionedUserIds } = req.body;

    // Content sanitization: trim and enforce length limits
    const title: string = typeof req.body.title === "string" ? req.body.title.trim() : "";
    const content: string =
      typeof req.body.content === "string" ? req.body.content.trim() : "";

    if (!title) {
      res.status(400).json({ error: "title is required" });
      return;
    }

    if (title.length > TITLE_MAX_LENGTH) {
      res.status(400).json({
        error: `title must be at most ${TITLE_MAX_LENGTH} characters`,
      });
      return;
    }

    if (content.length > CONTENT_MAX_LENGTH) {
      res.status(400).json({
        error: `content must be at most ${CONTENT_MAX_LENGTH} characters`,
      });
      return;
    }

    // A teacher may only scope a topic to a course/program they actually
    // teach in — admins can scope to anything in their own school.
    if ((courseId || programId) && req.userRole === "teacher") {
      const ok = await canAccessForumScope(req, courseId ?? null, programId ?? null);
      if (!ok) {
        res.status(403).json({ error: "You can only post to a class or program you teach" });
        return;
      }
    }

    // Admins may scope to anything in their OWN school: a course or program
    // id from another school was stored as-is before.
    if (courseId || programId) {
      const [courseRow, programRow] = await Promise.all([
        courseId ? supabaseAdmin.from("courses").select("school_id").eq("id", courseId).maybeSingle() : Promise.resolve({ data: null }),
        programId ? supabaseAdmin.from("programs").select("school_id").eq("id", programId).maybeSingle() : Promise.resolve({ data: null }),
      ]);
      const foreign = (row: { school_id?: unknown } | null) => !row || row.school_id !== req.schoolId;
      if ((courseId && foreign(courseRow.data)) || (programId && foreign(programRow.data))) {
        res.status(404).json({ error: "Course or program not found in your school" });
        return;
      }
    }

    const coverImage = typeof req.body.coverImage === "string" ? req.body.coverImage.trim() : null;
    // An image address, as the form asks for. Any text was stored and sent to
    // every reader's browser as an image source: megabytes of data: text in
    // every list, plain http, or something that is no address at all.
    if (coverImage) {
      let okUrl = coverImage.length <= 2000;
      try {
        okUrl = okUrl && new URL(coverImage).protocol === "https:";
      } catch {
        okUrl = false;
      }
      if (!okUrl) {
        res.status(400).json({ code: "bad_cover_image", error: "The cover image must be a web address starting with https://" });
        return;
      }
    }

    const { data, error } = await supabaseAdmin
      .from("forum_topics")
      .insert({
        school_id: req.schoolId,
        title,
        content: content || null,
        course_id: courseId ?? null,
        program_id: programId ?? null,
        is_pinned: isPinned ?? false,
        posted_by: req.userId,
        cover_image: coverImage || null,
      })
      .select()
      .single();

    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    logUsageEvent({ schoolId: req.schoolId!, userId: req.userId, eventType: "forum_post" });

    const validMentionIds = await filterValidMentionIds(mentionedUserIds, req.schoolId);
    await recordMentions(
      validMentionIds,
      { topicId: data.id as string, topicIdForNotice: data.id as string },
      req.userId,
      msg("notifications.forum.mentioned_topic", { topic: title }),
      `/forum/topics/${data.id as string}`
    );

    res.status(201).json(await enrichTopic(data, req.userId));
  }
);

// ---------------------------------------------------------------------------
// GET /forum/topics/:topicId — single topic with comments and reactions
// ---------------------------------------------------------------------------
router.get(
  "/forum/topics/:topicId",
  requireAuth, requireSchoolFeature("forum"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { topicId } = req.params;

    const { data: topic, error: topicError } = await supabaseAdmin
      .from("forum_topics")
      .select("*")
      .eq("id", topicId)
      .single();

    if (topicError || !topic) {
      res.status(404).json({ error: "Topic not found" });
      return;
    }

    if (req.userRole !== "super_admin" && topic.school_id !== req.schoolId) {
      res.status(404).json({ error: "Topic not found" });
      return;
    }

    const canAccess = await canAccessForumScope(
      req,
      (topic.course_id as string | null) ?? null,
      (topic.program_id as string | null) ?? null
    );
    if (!canAccess) {
      res.status(404).json({ error: "Topic not found" });
      return;
    }

    const [enrichedTopic, commentsRes] = await Promise.all([
      enrichTopic(topic, req.userId),
      supabaseAdmin
        .from("forum_comments")
        .select("*")
        .eq("topic_id", topicId)
        .order("created_at", { ascending: true }),
    ]);

    if (commentsRes.error) {
      res.status(500).json({ error: commentsRes.error.message });
      return;
    }

    const enrichedComments = await enrichComments(commentsRes.data ?? [], req.userId);

    res.json({
      ...enrichedTopic,
      comments: enrichedComments,
    });
  }
);

// ---------------------------------------------------------------------------
// POST /forum/topics/:topicId/comments — add comment
// Any authenticated user may comment (open participation).
// NOTE: Rate limiting should be enforced at the infrastructure/middleware level
// (e.g. express-rate-limit) to prevent comment spam. Consider limiting to
// ~10 comments per user per minute per topic.
// ---------------------------------------------------------------------------
router.post(
  "/forum/topics/:topicId/comments",
  requireAuth, requireSchoolFeature("forum"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { topicId } = req.params;

    // Content sanitization: trim and enforce length limit
    const content: string =
      typeof req.body.content === "string" ? req.body.content.trim() : "";

    if (!content) {
      res.status(400).json({ error: "content is required" });
      return;
    }

    if (content.length > CONTENT_MAX_LENGTH) {
      res.status(400).json({
        error: `content must be at most ${CONTENT_MAX_LENGTH} characters`,
      });
      return;
    }

    // Verify topic exists
    const { data: topic, error: topicError } = await supabaseAdmin
      .from("forum_topics")
      .select("id, title, posted_by, course_id, program_id, school_id")
      .eq("id", topicId)
      .single();

    if (topicError || !topic) {
      res.status(404).json({ error: "Topic not found" });
      return;
    }

    if (req.userRole !== "super_admin" && topic.school_id !== req.schoolId) {
      res.status(404).json({ error: "Topic not found" });
      return;
    }

    const canAccess = await canAccessForumScope(
      req,
      (topic.course_id as string | null) ?? null,
      (topic.program_id as string | null) ?? null
    );
    if (!canAccess) {
      res.status(404).json({ error: "Topic not found" });
      return;
    }

    const { data: newComment, error: insertError } = await supabaseAdmin
      .from("forum_comments")
      .insert({
        topic_id: topicId,
        content,
        posted_by: req.userId,
      })
      .select()
      .single();

    if (insertError) {
      res.status(400).json({ error: insertError.message });
      return;
    }

    // Collect users to notify: topic author + all previous commenters
    const { data: prevComments } = await supabaseAdmin
      .from("forum_comments")
      .select("posted_by")
      .eq("topic_id", topicId)
      .neq("id", newComment.id);

    const usersToNotify = new Set<string>();

    if (topic.posted_by) {
      usersToNotify.add(topic.posted_by as string);
    }
    for (const c of prevComments ?? []) {
      if (c.posted_by) usersToNotify.add(c.posted_by as string);
    }
    // Do not notify the commenter themselves
    usersToNotify.delete(req.userId ?? "");

    const notifTitle = msg("notifications.forum.new_comment", { topic: topic.title as string });
    const notifLink = `/forum/topics/${topicId}`;

    // One unread "new comments" notification per topic and person.
    notifyForum(Array.from(usersToNotify), String(topicId), notifTitle, notifLink, "forum_comment", { collapse: "comments" });

    const validMentionIds = await filterValidMentionIds(req.body.mentionedUserIds, req.schoolId);
    await recordMentions(
      validMentionIds,
      { commentId: newComment.id as string, topicIdForNotice: String(topicId) },
      req.userId,
      msg("notifications.forum.mentioned_comment", { topic: topic.title as string }),
      notifLink
    );

    res.status(201).json(await enrichComment(newComment, req.userId));
  }
);

// ---------------------------------------------------------------------------
// POST /forum/topics/:topicId/react — react to topic
// ---------------------------------------------------------------------------
router.post(
  "/forum/topics/:topicId/react",
  requireAuth, requireSchoolFeature("forum"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { topicId } = req.params;
    const { reaction } = req.body;

    if (!reaction || !REACTION_TYPES.includes(reaction)) {
      res.status(400).json({ error: `reaction must be one of: ${REACTION_TYPES.join(", ")}` });
      return;
    }

    // Verify topic exists and get author
    const { data: topic, error: topicError } = await supabaseAdmin
      .from("forum_topics")
      .select("id, title, posted_by, course_id, program_id, school_id")
      .eq("id", topicId)
      .single();

    if (topicError || !topic) {
      res.status(404).json({ error: "Topic not found" });
      return;
    }

    if (req.userRole !== "super_admin" && topic.school_id !== req.schoolId) {
      res.status(404).json({ error: "Topic not found" });
      return;
    }

    const canAccess = await canAccessForumScope(
      req,
      (topic.course_id as string | null) ?? null,
      (topic.program_id as string | null) ?? null
    );
    if (!canAccess) {
      res.status(404).json({ error: "Topic not found" });
      return;
    }

    // Clicking the reaction you already have toggles it off; picking a
    // different one replaces it — a user only ever has one active
    // reaction per topic, matching the unique (topic_id, user_id) index.
    const { data: existing } = await supabaseAdmin
      .from("forum_reactions")
      .select("id, reaction")
      .eq("topic_id", topicId)
      .eq("user_id", req.userId ?? "")
      .maybeSingle();

    if (existing && existing.reaction === reaction) {
      const { error: deleteError } = await supabaseAdmin.from("forum_reactions").delete().eq("id", existing.id);
      if (deleteError) {
        res.status(400).json({ error: deleteError.message });
        return;
      }
    } else {
      const upsertError = await saveReaction(existing?.id as string | undefined, {
        topic_id: topicId as string,
        comment_id: null,
        user_id: req.userId!,
        reaction,
      });
      if (upsertError) {
        res.status(400).json({ error: upsertError.message });
        return;
      }

      // Notify topic author if not self — only on a new/changed reaction,
      // not when toggling one off.
      const authorId = topic.posted_by as string | null;
      if (authorId && authorId !== req.userId) {
        // Reactions: in-app only, one unread per topic (never an e-mail per like).
        notifyForum([authorId], String(topicId), msg("notifications.forum.reacted_topic", { topic: topic.title as string }), `/forum/topics/${topicId}`, "forum_reaction", { collapse: "reactions", email: false });
      }
    }

    const { data: allReactions } = await supabaseAdmin
      .from("forum_reactions")
      .select("reaction, user_id")
      .eq("topic_id", topicId);

    res.json(buildReactionBreakdown(allReactions ?? [], req.userId));
  }
);

// ---------------------------------------------------------------------------
// POST /forum/comments/:commentId/react — react to comment
// ---------------------------------------------------------------------------
router.post(
  "/forum/comments/:commentId/react",
  requireAuth, requireSchoolFeature("forum"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { commentId } = req.params;
    const { reaction } = req.body;

    if (!reaction || !REACTION_TYPES.includes(reaction)) {
      res.status(400).json({ error: `reaction must be one of: ${REACTION_TYPES.join(", ")}` });
      return;
    }

    // Verify comment exists and get author + topic info
    const { data: comment, error: commentError } = await supabaseAdmin
      .from("forum_comments")
      .select("id, posted_by, topic_id, forum_topics:topic_id (course_id, program_id, school_id)")
      .eq("id", commentId)
      .single();

    if (commentError || !comment) {
      res.status(404).json({ error: "Comment not found" });
      return;
    }

    const parentTopic = comment.forum_topics as unknown as
      | { course_id: string | null; program_id: string | null; school_id: string | null }
      | null;

    if (!parentTopic || (req.userRole !== "super_admin" && parentTopic.school_id !== req.schoolId)) {
      res.status(404).json({ error: "Comment not found" });
      return;
    }

    const canAccess = await canAccessForumScope(req, parentTopic.course_id, parentTopic.program_id);
    if (!canAccess) {
      res.status(404).json({ error: "Comment not found" });
      return;
    }

    const { data: existing } = await supabaseAdmin
      .from("forum_reactions")
      .select("id, reaction")
      .eq("comment_id", commentId)
      .eq("user_id", req.userId ?? "")
      .maybeSingle();

    if (existing && existing.reaction === reaction) {
      const { error: deleteError } = await supabaseAdmin.from("forum_reactions").delete().eq("id", existing.id);
      if (deleteError) {
        res.status(400).json({ error: deleteError.message });
        return;
      }
    } else {
      const upsertError = await saveReaction(existing?.id as string | undefined, {
        topic_id: null,
        comment_id: commentId as string,
        user_id: req.userId!,
        reaction,
      });
      if (upsertError) {
        res.status(400).json({ error: upsertError.message });
        return;
      }

      // Notify comment author if not self — only on a new/changed
      // reaction, not when toggling one off.
      const authorId = comment.posted_by as string | null;
      if (authorId && authorId !== req.userId) {
        notifyForum([authorId], comment.topic_id as string, msg("notifications.forum.reacted_comment"), `/forum/topics/${comment.topic_id as string}`, "forum_reaction", { collapse: "reactions", email: false });
      }
    }

    const { data: allReactions } = await supabaseAdmin
      .from("forum_reactions")
      .select("reaction, user_id")
      .eq("comment_id", commentId);

    res.json(buildReactionBreakdown(allReactions ?? [], req.userId));
  }
);

// DELETE /forum/topics/:topicId: removed (the web app has no topic delete).

// ---------------------------------------------------------------------------
// DELETE /forum/comments/:commentId — delete comment (poster or admin)
// ---------------------------------------------------------------------------
router.delete(
  "/forum/comments/:commentId",
  requireAuth, requireSchoolFeature("forum"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { commentId } = req.params;

    const { data: comment, error: fetchError } = await supabaseAdmin
      .from("forum_comments")
      .select("id, posted_by, forum_topics:topic_id (school_id)")
      .eq("id", commentId)
      .single();

    if (fetchError || !comment) {
      res.status(404).json({ error: "Comment not found" });
      return;
    }

    const commentSchoolId = (comment.forum_topics as unknown as { school_id: string | null } | null)?.school_id;
    if (req.userRole !== "super_admin" && commentSchoolId !== req.schoolId) {
      res.status(404).json({ error: "Comment not found" });
      return;
    }

    const isAdmin = req.userRole === "admin" || req.userRole === "super_admin";
    const isPoster = comment.posted_by === req.userId;

    if (!isAdmin && !isPoster) {
      res.status(403).json({ error: "Not authorized to delete this comment" });
      return;
    }

    const { error: deleteError } = await supabaseAdmin
      .from("forum_comments")
      .delete()
      .eq("id", commentId);

    if (deleteError) {
      res.status(500).json({ error: deleteError.message });
      return;
    }

    res.sendStatus(204);
  }
);

// ---------------------------------------------------------------------------
// GET /forum/mentionable-users?q= — @-mention autocomplete. Any teacher,
// student, staff, or admin/super_admin in the caller's own school can be
// tagged, matched by name against the search term.
// ---------------------------------------------------------------------------
router.get(
  "/forum/mentionable-users",
  requireAuth, requireSchoolFeature("forum"),
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";

    // The school's people by membership, with their role HERE: a member
    // working in another of their schools right now can still be mentioned
    // (they are told, lib/notifications.ts), and nobody shows up with the
    // role they have somewhere else.
    if (!req.schoolId) {
      res.json([]);
      return;
    }
    let query = supabaseAdmin
      .from("profiles")
      .select("id, first_name, last_name, school_memberships!inner(role, school_id)")
      .eq("school_memberships.school_id", req.schoolId)
      .neq("id", req.userId ?? "")
      .limit(20);

    if (q) {
      // See users.ts's search route for why this must be stripped down to
      // plain search characters — PostgREST's .or() filter string treats
      // ',', '(', ')' as condition/grouping syntax.
      const safeQ = q.replace(/[^\p{L}\p{N}\s@._-]/gu, "").slice(0, 100);
      if (safeQ) {
        query = query.or(`first_name.ilike.%${safeQ}%,last_name.ilike.%${safeQ}%`);
      }
    }

    const { data, error } = await query;

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    // Every role they have here, not only the one they are using right now.
    const held: Map<string, string[]> = await rolesHeldInBy((data ?? []).map((p) => (p as unknown as { id: string }).id), req.schoolId).catch(() => new Map());
    res.json(
      ((data ?? []) as unknown as Record<string, unknown>[]).map((p) => {
        const m = p.school_memberships as { role?: string } | { role?: string }[] | null;
        return {
          id: p.id,
          firstName: p.first_name,
          lastName: p.last_name,
          role: held.get(p.id as string)?.[0] ?? (Array.isArray(m) ? m[0]?.role : m?.role) ?? null,
        };
      })
    );
  }
);

export default router;
