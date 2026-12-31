// Attendance roll saves that arrive late: marks made on a device with no
// connection are sent when it is back, sometimes days later. They must reach
// the roll, must not undo what someone marked in between, and one student who
// has left the course must not cost the rest of the class their marks.
//
//   node suites/attendance-roll/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { alias } from "../../harness.mjs";
import { seedObject } from "../seed-core.mjs";

const ctx = await makeCtx({ name: "attendance-roll", seedObject });
const { call, check, expect, ok, sql, A } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const one = (q) => sql(q).trim();
const day = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
const status = (student) => one(`select status from attendance where course_id = '${u("cA")}' and student_id = '${u(student)}' and session_date = '${day}'`);
const put = (who, entries) => call("PUT", "/courses/cA/attendance/roll", who, { date: day, entries });
const HOUR = 3600000;

await check("a mark that waited on a device doesn't undo a mark someone made after it; a mark made after still wins", async () => {
  // Monday, offline: Tom marks Sam absent (it stays on his phone).
  // Tuesday: the admin corrects Sam to excused, with a note.
  ok(await put("adminA", [{ studentId: "s1", status: "excused", note: "QX doctor's letter" }]), "the admin's correction");
  // Thursday: Tom's phone is back and sends Monday's mark, 3 days old.
  const late = ok(await put("tA", [{ studentId: "s1", status: "absent", ageMs: 72 * HOUR }, { studentId: "s2", status: "present", ageMs: 72 * HOUR }]), "the waiting marks arrive");
  expect(status("s1") === "excused", `Sam is "${status("s1")}": Monday's waiting mark undid Tuesday's correction`);
  expect(late.superseded === 1 && late.saved === 1 && status("s2") === "present", `the other waiting mark is saved and the answer says one was passed over: ${JSON.stringify({ sup: late.superseded, saved: late.saved })}`);
  expect(late.students.find((s) => s.studentId === "s1").status === "excused", "the roll sent back shows the mark that stands");
  expect(one(`select note from attendance where student_id = '${u("s1")}' and session_date = '${day}'`) === "QX doctor's letter", "the note was lost");
  // The mark is dated when it was made, not when it arrived.
  const made = Date.parse(one(`select marked_at from attendance where student_id = '${u("s2")}' and session_date = '${day}'`));
  expect(Math.abs(Date.now() - 72 * HOUR - made) < 60000, `Sue's mark is dated ${new Date(made).toISOString()}, not three days ago`);
  // A fresh tap on top of the admin's mark replaces it, as always.
  ok(await put("tA", [{ studentId: "s1", status: "late", ageMs: 0 }]), "a fresh mark");
  expect(status("s1") === "late", `a mark made now doesn't replace an older one: ${status("s1")}`);
  // Without an age (older pages) nothing changes: last save wins.
  ok(await put("adminA", [{ studentId: "s1", status: "present" }]), "no age");
  expect(status("s1") === "present", "a save without an age was not applied");
  // A waiting "clear" doesn't remove a newer mark either.
  const clr = ok(await put("tA", [{ studentId: "s1", status: null, ageMs: 5 * HOUR }]), "a waiting clear");
  expect(status("s1") === "present" && clr.superseded === 1, "a waiting clear removed a newer mark");
  // An automatic mark (the student joined the class) still gives way to the teacher's waiting mark.
  sql(`delete from attendance where student_id = '${u("s2")}' and session_date = '${day}';
       insert into attendance (course_id, student_id, session_date, status, checkin_method, checked_in_at) values ('${u("cA")}', '${u("s2")}', '${day}', 'present', 'self', now())`);
  ok(await put("tA", [{ studentId: "s2", status: "late", ageMs: 3 * HOUR }]), "over an automatic mark");
  expect(status("s2") === "late", "the teacher's mark didn't replace an automatic one");
  for (const bad of [-5, "soon", null, Infinity]) {
    const r = await put("tA", [{ studentId: "s1", status: "late", ageMs: bad }]);
    expect(r.status === 400, `ageMs ${bad}: ${r.status}`);
  }
});

await check("one student who left the course doesn't cost the class its marks; a roll of only outsiders is still refused", async () => {
  // sDrop dropped the course, s3 never joined it, sB1 is of another school.
  const r = ok(await put("tA", [{ studentId: "s1", status: "present" }, { studentId: "sDrop", status: "absent" }, { studentId: "s2", status: "late" }, { studentId: "sB1", status: "present" }]), "a roll with someone who left");
  expect(r.saved === 2 && r.notEnrolled === 2, `saved ${r.saved}, passed over ${r.notEnrolled}`);
  expect(status("s1") === "present" && status("s2") === "late", "the class's marks were not saved");
  expect(one(`select count(*) from attendance where student_id in ('${u("sDrop")}', '${u("sB1")}', '${u("s3")}')`) === "0", "a mark was written for someone not in the course");
  for (const entries of [[{ studentId: "sDrop", status: "absent" }], [{ studentId: "sB1", status: "present" }, { studentId: "s3", status: "present" }]]) {
    const x = await put("tA", entries);
    expect(x.status === 400, `only outsiders: ${x.status}`);
  }
  expect(one(`select count(*) from attendance where student_id in ('${u("sDrop")}', '${u("sB1")}', '${u("s3")}')`) === "0", "a mark was written for someone not in the course");
  // Who may save a roll is unchanged.
  for (const who of ["tA2", "tB", "adminB", "s1", "p1"]) {
    const x = await put(who, [{ studentId: "s1", status: "absent", ageMs: 0 }]);
    expect(x.status === 403 || x.status === 404, `${who} saved the roll: ${x.status}`);
  }
  expect(status("s1") === "present", "someone else changed the roll");
});

await check("a live class nobody ended is over after a few hours: not listed, can't be joined, no check-in on a day without class; one started just now works", async () => {
  sql(`update courses set meeting_days = '{}', is_live = false where id = '${u("cA")}'`);
  const start = (ago) => one(`insert into video_sessions (course_id, title, room_name, started_at, is_active, created_by) values ('${u("cA")}', 'Class', 'room-${ago.replace(/\W/g, "")}', now() - interval '${ago}', true, '${u("tA")}') returning id`).split("\n")[0];
  const listed = async () => JSON.stringify(ok(await call("GET", `/video/sessions?course_id=${u("cA")}`, "s1"), "sessions")).includes("room-");
  for (const ago of ["9 days", "7 hours"]) {
    const id = start(ago);
    expect(!(await listed()), `a class started ${ago} ago is still offered to join`);
    const j = await call("POST", `/video/sessions/${id}/join`, "s1", {});
    expect(j.status === 409, `joined a class started ${ago} ago: ${j.status}`);
    const c = await call("POST", "/attendance/checkin", "s1", { course_id: u("cA") });
    expect(c.status === 400, `checked in to a class started ${ago} ago: ${c.status} ${c.text.slice(0, 200)}`);
  }
  expect(one(`select count(*) from attendance where course_id = '${u("cA")}'`) === "0", "a presence was recorded for a class that was over");
  start("5 minutes");
  expect(await listed(), "a class started 5 minutes ago isn't offered");
  ok(await call("POST", "/attendance/checkin", "s1", { course_id: u("cA") }), "check-in to a class running now");
});

await check("a live class is ended by the course's teacher only: students no longer see it, nobody joins it, ending twice is fine", async () => {
  const live = ok(await call("POST", "/video/sessions", "tA", { course_id: u("cA") }), "start", 201);
  const seen = async (who) => ok(await call("GET", `/video/sessions?course_id=${u("cA")}`, who), "the class")?.id ?? null;
  expect((await seen("s1")) && (await seen("tA")), "a class that runs isn't shown to the student, or to the teacher coming back");
  for (const by of ["s1", "adminA", "adminB", null]) { const r = await call("PUT", `/video/sessions/${live.id}/end`, by, {}); expect([401, 403, 404].includes(r.status), `${by} ended it: ${r.status}`); }
  expect(await seen("s1"), "ended by somebody else");
  for (const time of ["once", "twice"]) ok(await call("PUT", `/video/sessions/${live.id}/end`, "tA", {}), time);
  expect(!(await seen("s1")) && one(`select is_active::text || (ended_at is not null)::text from video_sessions where id = '${live.id}'`) === "falsetrue", "still live");
  expect((await call("POST", `/video/sessions/${live.id}/join`, "s1", {})).status === 409, "joined after the end");
});

await check("a call that runs in a conversation is on its members' list, for who missed the ring; not when over, hours old, or for someone who may not use video", async () => {
  const ch = "00000000-0000-4000-b000-0000000000c2";
  sql(`insert into chat_channels (id, school_id, name, type, created_by) values ('${ch}', '${u("sA")}', 'Calls', 'private', '${u("tA")}')`);
  sql(`insert into chat_channel_members (channel_id, user_id) values ('${ch}', '${u("tA")}'), ('${ch}', '${u("s1")}')`);
  const listed = async (who) => ok(await call("GET", "/chat/channels", who), "conversations").find((c) => c.id === ch)?.activeCall ?? null;
  expect(!(await listed("s1")), "a call before anyone started one");
  const c = ok(await call("POST", "/video/chat-calls", "tA", { channel_id: ch }), "start", 201);
  expect((await listed("s1"))?.jitsiRoom === c.jitsi_room, `not on the list: ${JSON.stringify(await listed("s1"))}`);
  expect(!(await listed("s2")), "shown to someone outside the conversation");
  sql(`update chat_calls set started_at = now() - interval '7 hours' where channel_id = '${ch}'`);
  expect(!(await listed("s1")), "a call from hours ago");
  sql(`update chat_calls set started_at = now() where channel_id = '${ch}'`);
  ok(await call("PUT", `/video/chat-calls/${c.id}/end`, "tA", {}), "end");
  expect(!(await listed("s1")), "over, and still listed");
});

await check("a call students start in the course chat on a day without class is no attendance; one the teacher starts or joins, or on a class day, is", async () => {
  const ch = "00000000-0000-4000-b000-0000000000c1";
  const none = `update courses set meeting_days = '{}', is_live = false, class_date = null where id = '${u("cA")}'; delete from attendance; delete from attendance_sessions; delete from chat_calls`;
  sql(`${none};
       insert into chat_channels (id, school_id, course_id, name, type) values ('${ch}', '${u("sA")}', '${u("cA")}', 'Biology', 'course');
       insert into chat_channel_members (channel_id, user_id) values ('${ch}', '${u("s1")}'), ('${ch}', '${u("s2")}'), ('${ch}', '${u("tA")}')`);
  const join = async (who) => { const r = await call("POST", "/video/chat-calls", who, { channel_id: ch }); expect(r.status === 200 || r.status === 201, `${who}: ${r.status} ${r.text.slice(0, 200)}`); return r.json.attendance; };
  const marks = () => one(`select coalesce(string_agg(student_id::text || ' ' || status, ', '), 'none') from attendance`);
  const sessions = () => one(`select count(*) from attendance_sessions`);
  // Sunday evening: Sam rings the class chat, Sue picks up. Nobody teaches.
  const a = await join("s1"); await join("s2");
  expect(marks() === "none" && sessions() === "0" && !a?.recorded, `students gave themselves a class: ${marks()}, ${sessions()} session(s)`);
  expect((await call("POST", "/attendance/checkin", "s1", { course_id: u("cA") })).status === 400, "and the check-in opened with it");
  // The teacher joins the same call: now it is a class.
  await join("tA");
  expect((await join("s2"))?.recorded === true && marks().startsWith(u("s2")), `after the teacher joined: ${marks()}`);
  // A call the teacher starts.
  sql(none); await join("tA");
  expect((await join("s1"))?.recorded === true, `the teacher's own call: ${marks()}`);
  // On a day the course meets, a student may be the first in the call.
  sql(`${none}; update courses set meeting_days = '{0,1,2,3,4,5,6}' where id = '${u("cA")}'`);
  expect((await join("s1"))?.recorded === true, `on a class day: ${marks()}`);
});

await check("an arrival is written on the day it is where the course meets, not on the server's day", async () => {
  // Whatever the hour of this run, one of these two is on another day than UTC.
  const tz = new Date().getUTCHours() >= 11 ? "Pacific/Kiritimati" : "Pacific/Pago_Pago";
  const day = (zone) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  expect(day(tz) !== day("UTC"), "the test's own time zone is on the server's day");
  sql(`delete from attendance; delete from attendance_sessions; update courses set meeting_days = '{0,1,2,3,4,5,6}', is_live = true, class_date = null, meeting_timezone = '${tz}' where id = '${u("cA")}'`);
  ok(await call("POST", "/attendance/checkin", "s1", { course_id: u("cA") }), "check-in");
  const got = one(`select string_agg(session_date::text, ',') from attendance a where student_id = '${u("s1")}'`);
  expect(got === day(tz), `recorded on ${got}; there it is ${day(tz)}`);
});

process.exit(ctx.finish() ? 1 : 0);
