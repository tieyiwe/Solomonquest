import { callerMayUse, featureOffBody } from "../lib/roleFeatures";
import { learnerIdOf } from "../lib/assistContext";
import { Router, type IRouter } from "express";
import { randomBytes, randomUUID } from "node:crypto";
import { supabaseAdmin } from "../lib/supabase";
import { must } from "../lib/must";
import { msg } from "../i18n";
import { dispatchNotifications } from "../lib/notifyAudience";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { requireSchoolFeature } from "../lib/featureFlags";
import { assertChannelMember } from "./chat";
import { unhideDirect } from "../lib/chatHidden";
import { logUsageEvent } from "../lib/usageTracking";
import { logger } from "../lib/logger";
import { namedUuid } from "../lib/namedUuid";
import {
  COURSE_SCHEDULE_COLUMNS,
  courseTimezone,
  inSchoolZones,
  ensureSession,
  hasClassOn,
  isEnrolledStudent,
  liveSince,
  localDate,
  recordArrival,
  scheduledOn,
  startedRecently,
  type ArrivalMethod,
} from "../lib/attendance";

// A school id no school has: "no school" matches nothing (an empty string is not a uuid and errors).
const NO_SCHOOL = "00000000-0000-0000-0000-000000000000";

const router: IRouter = Router();

/**
 * The id of the next call of a channel (or live class of a course): named after
 * the one before it, so whoever starts it at the same moment writes the same
 * row (23505) and joins that room instead of opening one of their own.
 */
async function nextRowId(table: "chat_calls" | "video_sessions", column: "channel_id" | "course_id", owner: string): Promise<string> {
  const { data, error } = await supabaseAdmin
    .from(table)
    .select("id")
    .eq(column, owner)
    .order("started_at", { ascending: false, nullsFirst: false })
    .order("id")
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return namedUuid(`${table}:${owner.toLowerCase()}:${(data?.id as string | undefined) ?? "first"}`);
}

/**
 * Automatic attendance from calls: an enrolled student of the course who
 * opens its live video session (POST /video/sessions/:id/join) or joins a
 * group call in the course's chat channel (POST /video/chat-calls) is marked
 * present for that day, when the course has class (late after the session start + grace window). First
 * join wins, rejoins only update the last-join time, and a teacher's mark
 * is never changed. Teachers, admins and anyone not actively enrolled are
 * not recorded; calls in channels with no course (school-wide, DMs, private
 * groups) record nothing. Never fails the call itself.
 */
async function captureCallAttendance(
  req: AuthenticatedRequest,
  courseId: string | null | undefined,
  method: ArrivalMethod,
  startsAt: string | null | undefined
): Promise<unknown> {
  if (!courseId || req.userRole !== "student" || !req.userId) return null;
  try {
    const { data } = await supabaseAdmin.from("courses").select(COURSE_SCHEDULE_COLUMNS).eq("id", courseId).maybeSingle();
    const [course] = await inSchoolZones(data ? [data] : []);
    if (!course || course.school_id !== req.schoolId) return null;
    if (!(await isEnrolledStudent(course, req.userId, req.userRole))) return null;
    // Any student can ring the course's chat, any evening: that alone is not a
    // class (the same days as checking in by oneself).
    if (method === "call" && !(await hasClassOn(course, localDate(courseTimezone(course))))) return null;
    const r = await recordArrival(course, req.userId, method, { startsAt: startsAt ?? null });
    return { status: r.status, recorded: r.recorded, alreadyRecorded: r.alreadyRecorded, checkedInAt: r.checkedInAt, sessionDate: r.sessionDate };
  } catch (err) {
    logger.warn({ err }, "attendance capture from call failed");
    return null;
  }
}

/** The course's teacher in its chat call (started or joined): that makes it a class today, whatever the schedule says. */
async function openCallSession(req: AuthenticatedRequest, courseId: string | null): Promise<void> {
  if (!courseId || req.userRole !== "teacher") return;
  try {
    const { data } = await supabaseAdmin.from("courses").select(COURSE_SCHEDULE_COLUMNS).eq("id", courseId).maybeSingle();
    const [course] = await inSchoolZones(data ? [data] : []);
    if (!course || course.school_id !== req.schoolId || course.teacher_id !== req.userId) return;
    const today = localDate(courseTimezone(course));
    await ensureSession(course, today, { source: "call", startedBy: req.userId, startsAt: scheduledOn(course, today) ? null : new Date().toISOString() });
  } catch (err) {
    logger.warn({ err }, "could not open attendance session for a course call");
  }
}

// POST /video/sessions - start a session (teacher only)
/** A course's teacher, using a role that teaches: an admin (often the owner of a small school) may be one too. */
const teaches = (req: AuthenticatedRequest): boolean => req.userRole === "teacher" || req.userRole === "admin";

router.post("/video/sessions", requireAuth, requireSchoolFeature("video_calls"), async (req: AuthenticatedRequest, res) => {
  try {
    const { course_id } = req.body;
    const userId = req.user!.id;

    const { data: course, error: courseError } = await supabaseAdmin
      .from("courses")
      .select("id, title, teacher_id, school_id")
      .eq("id", course_id)
      .single();

    // A course of another of the teacher's schools waits until they work
    // there: started from here it would go out under this school's name.
    if (courseError || !course || course.school_id !== req.schoolId) {
      return res.status(404).json({ error: "Course not found" });
    }

    if (!teaches(req) || course.teacher_id !== userId) {
      return res.status(403).json({ error: "Only the teacher can start a video session" });
    }

    // Rooms on a public Jitsi server are open to anyone who knows the name,
    // so it carries a random part rather than only the course id prefix
    // and a timestamp.
    const room_name = "solomonquest-" + String(course_id).slice(0, 8) + "-" + randomBytes(12).toString("hex");

    const SESSION = "id, room_name, course_id, is_active, started_at";
    const start = (id: string) =>
      supabaseAdmin
        .from("video_sessions")
        .insert({
          id,
          course_id,
          title: `Live class: ${course.title}`,
          room_name,
          is_active: true,
          created_by: userId,
          started_by: userId,
          started_at: new Date().toISOString(),
        })
        .select(SESSION)
        .single();
    const sessionId = await nextRowId("video_sessions", "course_id", String(course.id));
    let { data: session, error: sessionError } = await start(sessionId);
    if (sessionError?.code === "23505") {
      // Pressed twice, or in two tabs: the class the other press just started.
      const { data: started, error: readError } = await supabaseAdmin.from("video_sessions").select(SESSION).eq("id", sessionId).maybeSingle();
      if (readError) return res.status(500).json({ error: readError.message });
      if (started?.is_active) return res.status(200).json(started);
      ({ data: session, error: sessionError } = await start(randomUUID()));
    }

    if (sessionError || !session) {
      return res.status(500).json({ error: sessionError?.message ?? "Internal server error" });
    }

    // Starting again (e.g. after the teacher's tab closed) replaces the
    // earlier session rather than leaving two "live" rooms for the course.
    await supabaseAdmin
      .from("video_sessions")
      .update({ is_active: false, ended_at: new Date().toISOString() })
      .eq("course_id", course_id)
      .eq("is_active", true)
      .neq("id", session.id as string);

    logUsageEvent({ schoolId: req.schoolId!, userId, eventType: "video_call" });

    // The live class is today's attendance session; its start is when
    // "late" is measured from (unless the course has a scheduled time).
    try {
      const { data: full } = await supabaseAdmin.from("courses").select(COURSE_SCHEDULE_COLUMNS).eq("id", course_id).maybeSingle();
      const [c] = await inSchoolZones(full ? [full] : []);
      if (c) await ensureSession(c, localDate(courseTimezone(c)), { source: "video", startedBy: userId, startsAt: session.started_at as string });
    } catch (err) {
      logger.warn({ err }, "could not open attendance session for live class");
    }

    const { data: enrollments, error: enrollError } = await supabaseAdmin
      .from("course_enrollments")
      .select("student_id")
      .eq("course_id", course_id)
      .eq("status", "active");

    if (enrollError) {
      return res.status(500).json({ error: enrollError.message });
    }

    if (enrollments && enrollments.length > 0) {
      // Through the shared delivery: preferences ("announcements"), the
      // school's name, students still in the school, once per session.
      // In the background: the class starts whatever happens to e-mail.
      dispatchNotifications({
        recipients: enrollments.map((e) => ({ userId: e.student_id as string, link: `/dashboard/student/courses/${course_id}` })),
        type: "video_session",
        category: "announcements",
        title: msg("notifications.live_class_started.title"),
        body: msg("notifications.live_class_started.body", { course: String(course.title ?? "") }),
        metadata: { room_name: session.room_name, session_id: session.id, courseId: course_id },
        courseId: String(course_id),
        membersOnly: true,
        excludeUserId: userId,
        dedupeKey: `live_class:${session.id}`,
      });
    }

    return res.status(201).json(session);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// GET /video/sessions?course_id=X - get active session for a course (any enrolled user)
router.get("/video/sessions", requireAuth, requireSchoolFeature("video_calls"), async (req: AuthenticatedRequest, res) => {
  try {
    const { course_id } = req.query;
    const userId = req.user!.id;

    // ?course_ids=a,b,c — batch form used by the student dashboard: one
    // request instead of one per enrolled course. Returns an array of the
    // active sessions in those courses the caller teaches or is enrolled in
    // (courses they can't access are silently skipped, never an error).
    if (!course_id && typeof req.query.course_ids === "string") {
      const ids = Array.from(new Set(req.query.course_ids.split(",").map((s) => s.trim()).filter(Boolean))).slice(0, 100);
      if (ids.length === 0) return res.status(200).json([]);
      // Only courses of the school the caller is working in.
      const { data: here, error: hErr } = await supabaseAdmin.from("courses").select("id, teacher_id").in("id", ids).eq("school_id", req.schoolId ?? NO_SCHOOL);
      if (hErr) return res.status(500).json({ error: hErr.message });
      const hereIds = (here ?? []).map((c) => c.id as string);
      const { data: enrolled, error: eErr } = hereIds.length
        ? await supabaseAdmin.from("course_enrollments").select("course_id").in("course_id", hereIds).eq("student_id", learnerIdOf(userId)).eq("status", "active")
        : { data: [], error: null };
      if (eErr) return res.status(500).json({ error: eErr.message });
      const taught = (here ?? []).filter((c) => teaches(req) && c.teacher_id === userId);
      const allowed = Array.from(new Set([...taught.map((c) => c.id as string), ...(enrolled ?? []).map((e) => e.course_id as string)]));
      if (allowed.length === 0) return res.status(200).json([]);
      const { data: sessions, error: sErr } = await supabaseAdmin
        .from("video_sessions")
        .select("id, room_name, course_id, is_active, started_at")
        .in("course_id", allowed)
        .eq("is_active", true)
        .gte("started_at", liveSince())
        .order("started_at", { ascending: false });
      if (sErr) return res.status(500).json({ error: sErr.message });
      // Newest active session per course, same as the single-course form.
      const seen = new Set<string>();
      const latest = (sessions ?? []).filter((s) => (seen.has(s.course_id as string) ? false : (seen.add(s.course_id as string), true)));
      return res.status(200).json(latest);
    }

    if (!course_id) {
      return res.status(400).json({ error: "course_id query parameter is required" });
    }

    const { data: course, error: courseError } = await supabaseAdmin
      .from("courses")
      .select("id, teacher_id, school_id")
      .eq("id", course_id)
      .single();

    if (courseError || !course) {
      return res.status(404).json({ error: "Course not found" });
    }
    // Only from the course's own school (a teacher or student of several).
    if (req.userRole !== "super_admin" && course.school_id !== req.schoolId) {
      return res.status(403).json({ error: "Access denied: not enrolled in this course" });
    }

    const isTeacher = teaches(req) && course.teacher_id === userId;

    if (!isTeacher) {
      const { data: enrollment, error: enrollError } = await supabaseAdmin
        .from("course_enrollments")
        .select("student_id")
        .eq("course_id", course_id as string)
        .eq("student_id", learnerIdOf(userId))
        .eq("status", "active")
        .maybeSingle();

      if (enrollError || !enrollment) {
        return res.status(403).json({ error: "Access denied: not enrolled in this course" });
      }
    }

    const { data: session, error: sessionError } = await supabaseAdmin
      .from("video_sessions")
      .select("id, room_name, course_id, is_active, started_at")
      .eq("course_id", course_id as string)
      .eq("is_active", true)
      .gte("started_at", liveSince())
      .order("started_at", { ascending: false })
      .limit(1)
      .single();

    if (sessionError && sessionError.code !== "PGRST116") {
      return res.status(500).json({ error: sessionError.message });
    }

    return res.status(200).json(session || null);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// POST /video/sessions/:id/join - open the room of a course's live session.
// Enrolled students are recorded as attending (see captureCallAttendance);
// the course's teacher may open it too (not recorded).
router.post("/video/sessions/:id/join", requireAuth, requireSchoolFeature("video_calls"), async (req: AuthenticatedRequest, res) => {
  try {
    const id = String(req.params.id);
    const userId = req.userId!;
    const { data: session } = await supabaseAdmin
      .from("video_sessions")
      .select("id, room_name, course_id, is_active, started_at")
      .eq("id", id)
      .maybeSingle();
    if (!session) return res.status(404).json({ error: "Session not found" });
    const { data: course } = await supabaseAdmin.from("courses").select("id, school_id, teacher_id").eq("id", session.course_id as string).maybeSingle();
    if (!course || (req.userRole !== "super_admin" && course.school_id !== req.schoolId)) return res.status(404).json({ error: "Session not found" });
    const isTeacher = teaches(req) && course.teacher_id === userId;
    if (!isTeacher) {
      const { data: enrollment } = await supabaseAdmin
        .from("course_enrollments")
        .select("student_id")
        .eq("course_id", course.id as string)
        .eq("student_id", learnerIdOf(userId))
        .eq("status", "active")
        .maybeSingle();
      if (!enrollment) return res.status(403).json({ error: "Access denied: not enrolled in this course" });
    }
    if (!session.is_active || !startedRecently(session.started_at)) return res.status(409).json({ error: "This live class has ended" });
    const attendance = await captureCallAttendance(req, course.id as string, "video", session.started_at as string | null);
    return res.status(200).json({ ...session, attendance });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// PUT /video/sessions/:id/end - the course's teacher ends the class: its
// students no longer see it as live, and it can't be joined any more.
router.put("/video/sessions/:id/end", requireAuth, requireSchoolFeature("video_calls"), async (req: AuthenticatedRequest, res) => {
  try {
    const id = String(req.params.id);
    const session = must(await supabaseAdmin.from("video_sessions").select("id, course_id").eq("id", id).maybeSingle());
    const course = session && must(await supabaseAdmin.from("courses").select("id, school_id, teacher_id").eq("id", session.course_id as string).maybeSingle());
    if (!course || course.school_id !== req.schoolId || !teaches(req) || course.teacher_id !== req.userId) return res.status(404).json({ error: "Session not found" });
    must(await supabaseAdmin.from("video_sessions").update({ is_active: false, ended_at: new Date().toISOString() }).eq("id", id).eq("is_active", true));
    return res.status(200).json({ id, is_active: false });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// POST /video/chat-calls - start (or join) the group call for a chat channel
router.post("/video/chat-calls", requireAuth, requireSchoolFeature("video_calls"), async (req: AuthenticatedRequest, res) => {
  try {
    const { channel_id } = req.body;

    if (!channel_id) {
      return res.status(400).json({ error: "channel_id is required" });
    }

    // Security: this had no scoping — any authenticated user could POST an
    // arbitrary channel_id and get back that channel's Jitsi room name, which
    // is the only thing needed to walk into a private conversation's video
    // call. Only members of the channel may start or join its call.
    if (!(await assertChannelMember(String(channel_id), req.userId!))) {
      return res.status(403).json({ error: "You are not a member of this channel" });
    }

    // Read before looking for a running call: one started in between has this id.
    const callId = await nextRowId("chat_calls", "channel_id", String(channel_id));

    // If someone already started a call in this channel, reuse the same
    // Jitsi room instead of minting a new one — otherwise each participant
    // who clicks "Start Video Call" lands in their own separate room and
    // never actually meets the other person.
    const existingCall = must(await supabaseAdmin
      .from("chat_calls")
      .select("id, jitsi_room, channel_id, status, started_at, started_by")
      .eq("channel_id", channel_id)
      .eq("status", "active")
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle());

    if (!existingCall && !(await callerMayUse(req, "chat_start"))) return res.status(403).json(featureOffBody("chat_start"));

    // Course channels: joining (or starting) the call is attendance.
    const channel = must(await supabaseAdmin.from("chat_channels").select("id, course_id").eq("id", channel_id).maybeSingle());
    const channelCourseId = (channel?.course_id as string | null) ?? null;
    await openCallSession(req, channelCourseId);

    if (existingCall) {
      // A call nobody ever ended is reused weeks later: "late" isn't measured from back then.
      const startedAt = existingCall.started_at as string | null;
      const attendance = await captureCallAttendance(req, channelCourseId, "call", startedRecently(startedAt) ? startedAt : null);
      return res.status(200).json({ ...existingCall, attendance });
    }

    // Stable, deterministic room name per channel (no timestamp) so it's
    // reconstructible even if the chat_calls row is missing for any reason.
    // Random per call (an active call is reused above), not derived from the
    // channel id alone: anyone who once learned the name — e.g. a removed
    // member — could otherwise join every later call in that channel.
    // A call rings for someone who had deleted the conversation too (without what was in it).
    await unhideDirect(String(channel_id));
    const jitsi_room = "solomonquest-chat-" + String(channel_id).slice(0, 8) + "-" + randomBytes(12).toString("hex");

    const CALL = "id, jitsi_room, channel_id, status, started_at, started_by";
    const start = (id: string) =>
      supabaseAdmin
        .from("chat_calls")
        .insert({ id, channel_id, jitsi_room, status: "active", started_at: new Date().toISOString(), started_by: req.userId })
        .select(CALL)
        .single();
    let { data: call, error: callError } = await start(callId);
    if (callError?.code === "23505") {
      // Someone else pressed "call" at the same moment: everyone meets in their room.
      const { data: theirs, error: readError } = await supabaseAdmin.from("chat_calls").select(CALL).eq("id", callId).maybeSingle();
      if (readError) return res.status(500).json({ error: readError.message });
      if (theirs?.status === "active") {
        const attendance = await captureCallAttendance(req, channelCourseId, "call", theirs.started_at as string | null);
        return res.status(200).json({ ...theirs, attendance });
      }
      ({ data: call, error: callError } = await start(randomUUID()));
    }

    if (callError || !call) {
      return res.status(500).json({ error: callError?.message ?? "Internal server error" });
    }

    const attendance = await captureCallAttendance(req, channelCourseId, "call", call.started_at as string | null);
    return res.status(201).json({ ...call, attendance });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// PUT /video/chat-calls/:id/end - end chat call
router.put("/video/chat-calls/:id/end", requireAuth, requireSchoolFeature("video_calls"), async (req: AuthenticatedRequest, res) => {
  try {
    const { id } = req.params;

    // Security: ending a call was completely unscoped — any authenticated user
    // could hang up any school's call by id, and the response handed back the
    // call's jitsi_room (the join secret) and channel_id. Verify the caller is
    // a member of the call's channel first.
    const { data: call } = await supabaseAdmin
      .from("chat_calls")
      .select("channel_id")
      .eq("id", id)
      .maybeSingle();

    if (!call) {
      return res.status(404).json({ error: "Chat call not found" });
    }

    if (!(await assertChannelMember(call.channel_id as string, req.userId!))) {
      return res.status(403).json({ error: "You are not a member of this channel" });
    }

    const { data: updated, error: updateError } = await supabaseAdmin
      .from("chat_calls")
      .update({ status: "ended", ended_at: new Date().toISOString() })
      .eq("id", id)
      .select("id, jitsi_room, channel_id, status, started_at, ended_at")
      .single();

    if (updateError) {
      return res.status(500).json({ error: updateError.message });
    }

    if (!updated) {
      return res.status(404).json({ error: "Chat call not found" });
    }

    return res.status(200).json(updated);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

export default router;
