// The isolation world: the multi-owner world (three schools, people with
// different roles in different schools) made deeper for the cross-school
// sweep of 2026-12-22:
//
//   - every person's name, bio, phone and old ID carry a token of their own
//     (Zq<alias>f / l / b / p, USID-<alias>), so a response that names
//     someone who isn't in the school the reader is working in is caught
//     wherever the name appears (a full name, a sentence, a file name);
//   - content for the tables the multi-owner world leaves empty (settings,
//     Zelle details, admission texts, form answers, audit rows, AI
//     conversations, installments, reminders sent, translations...), each
//     marked QX_<school>_<kind>;
//   - more people:
//       sx    student at Alpha (in cA2), staff at Beta
//       px    parent at Alpha whose only child (sB1) studies at Beta
//       ex    teacher at Beta who LEFT Alpha (was an admin there): old chat
//             membership, notes and messages of Alpha still carry their id
//       susp  admin at Alpha and teacher at Beta, account suspended
//       orph  an admin account with no school
//       sup   platform supervisor, default permission only
//       root  super admin (starts "View school (read only)" sessions)
import * as base from "../multi-owner/world.mjs";

export const { SCHOOLS, LETTERS, SCHOOL_NAMES, SCHOOL_OF, COURSES, probeQuery, probeBody, emailOf } = base;

/**
 * The multi-owner ids, plus the objects this world adds. With a reader, what
 * the reader OWNS in that school comes first (their own note, message, share,
 * certificate, payment, Zelle report, bank, reminder, topic): a tie that
 * follows the person is where a route forgets the school.
 */
export function idsOf(L, reader = null, { openWork = false } = {}) {
  const V = base.idsOf(L, reader);
  const sch = `s${L}`;
  // The conversation the reader is really in there: the staff group for its
  // members, else the school's General channel (everyone of the school).
  const inGroup = reader === "own" || reader === `admin${L}` || reader === `t${L}` || reader === "susp" || (reader === "ex" && L === "A");
  if (reader && !inGroup && memberOf(reader, sch)) Object.assign(V, { channel: `chGen_${sch}`, chatMsg: `msg_gen_${sch}` });
  // For writes: work that is still open (an assignment not handed in, a quiz
  // not taken), so "already graded" doesn't answer before the access check.
  if (openWork) Object.assign(V, { assignment: `a2_${V.course}`, quiz: `q2_${V.course}`, question: `qq2_${V.course}`, ...(reader && SCHOOL_OF[`qa2_${reader}_${V.course}`] ? { attempt: `qa2_${reader}_${V.course}` } : {}) });
  const mine = (prefix, fallback) => (reader && SCHOOL_OF[`${prefix}_${reader}_${sch}`] === sch ? `${prefix}_${reader}_${sch}` : fallback);
  return {
    ...V, formField: `ff_${sch}`, standalone: `c${L}2`, directChannel: `chDM2_${sch}`, enrollment: `enr_${sch}`, installment: `ti_${sch}`,
    note: mine("note", V.note), internalMsg: mine("im", V.internalMsg), share: mine("share", V.share), certificate: mine("cert", V.certificate),
    plan: mine("tp", V.plan), entry: mine("le", V.entry), zelle: mine("zr", V.zelle), prior: mine("prior", V.prior), bank: mine("bank", V.bank),
    reminder: mine("rem", V.reminder), topic: mine("ft", V.topic), announcement: mine("an", V.announcement),
    chatMsg: V.channel === `chGen_${sch}` ? mine("msg", V.chatMsg) : V.chatMsg, comment: mine("fc", V.comment),
  };
}
/** fillPath, with a quiz's own question under /quizzes/:id/questions/:qid and the form field under :fieldId. */
export function fillPath(route, V) {
  let r = route;
  if (/^\/quizzes\//.test(route)) r = r.replace("/questions/:qid", `/questions/${V.question}`);
  r = r.replace(":fieldId", V.formField);
  return base.fillPath(r, V);
}

export const MEMBERS = base.MEMBERS;
Object.assign(MEMBERS, {
  sx: [["sA", "student"], ["sB", "staff"]],
  px: [["sA", "parent"]],
  ex: [["sB", "teacher"]],
  susp: [["sA", "admin"], ["sB", "teacher"]],
});
/** Accounts that belong to no school. */
export const NO_SCHOOL = { orph: "admin", sup: "platform_supervisor", root: "super_admin" };
export const PEOPLE = [...Object.keys(MEMBERS), ...Object.keys(NO_SCHOOL)];
export const memberOf = (who, school) => (MEMBERS[who] ?? []).some(([s]) => s === school);

/** Children a parent is linked to (the tie follows the person, not the school). */
export const CHILDREN = { ps: ["sA1"], pw: ["sB2", "sA2"], px: ["sB1"], pA: ["sA1"], pB: ["sB1"], pC: ["sC1"] };

const day = (n) => new Date(Date.now() + n * 86400000).toISOString();
const today = new Date().toISOString().slice(0, 10);
const put = (alias, school) => { SCHOOL_OF[alias] = school; return alias; };

/** Where the next seed keeps content: null = every school; "sB" = Beta's only (people, schools and memberships stay). */
export const world = { only: null };

const KEEP_ALWAYS = new Set(["schools", "profiles", "school_memberships", "parent_student_links", "platform_supervisor_permissions", "school_creation_requests"]);
const REF_COLS = ["id", "school_id", "course_id", "channel_id", "note_id", "message_id", "assignment_id", "quiz_id", "topic_id", "application_id", "payment_id", "program_id", "bank_id", "lesson_id", "question_id", "module_id", "attempt_id"];
/** The school a seed row belongs to, from its own id or the object it hangs on. */
export function rowSchool(row) {
  for (const c of REF_COLS) { const s = SCHOOL_OF[row[c]]; if (s) return s; }
  return null;
}

export function seedObject() {
  const S = fullSeed();
  if (!world.only) return S;
  for (const [t, rows] of Object.entries(S)) {
    if (KEEP_ALWAYS.has(t)) continue;
    S[t] = rows.filter((r) => { const s = rowSchool(r); return !s || s === world.only; });
  }
  return S;
}

function fullSeed() {
  const S = base.seedObject();
  const add = (t, ...rows) => (S[t] ??= []).push(...rows);

  // More people.
  for (const [a, list] of Object.entries(MEMBERS)) {
    if (S.profiles.some((p) => p.id === a)) continue;
    const [school, role] = list[0];
    S.profiles.push({ id: a, role, school_id: school, email: emailOf(a) });
    for (const [sch, r] of list) S.school_memberships.push({ user_id: a, school_id: sch, role: r });
  }
  for (const [a, role] of Object.entries(NO_SCHOOL)) S.profiles.push({ id: a, role, school_id: null, email: emailOf(a) });
  // Everyone: a token of their own in every personal field.
  for (const p of S.profiles) {
    Object.assign(p, { first_name: `Zq${p.id}f`, last_name: `Zq${p.id}l`, bio: `Zq${p.id}b`, school_bio: `Zq${p.id}b`, phone: `Zq${p.id}p`, unique_student_id: `USID-${p.id}`, email: emailOf(p.id) });
  }
  S.profiles.find((p) => p.id === "susp").is_suspended = true;
  for (const c of S.certificates) Object.assign(c, { student_name: `Zq${c.student_id}f Zq${c.student_id}l`, body: "x" });

  // sx studies cA2 at Alpha; px's only child is Beta's sB1; ex left Alpha but old rows remain.
  S.course_enrollments.push({ course_id: "cA2", student_id: "sx", status: "active" });
  S.submissions.push({ id: put("sub_sx_cA2", "sA"), assignment_id: "a_cA2", student_id: "sx", content: "QX_A_sub", grade: 77, raw_grade: 77, status: "graded", feedback: "QX_A_fb", graded_by: "tA", graded_at: day(-1), submitted_at: day(-2) });
  S.parent_student_links.push({ id: put("link_px", "sB"), parent_id: "px", student_id: "sB1" });
  S.chat_channel_members.push({ channel_id: "chGrp_sA", user_id: "ex" }, { channel_id: "chGen_sA", user_id: "ex" }, { channel_id: "chGrp_sA", user_id: "susp" }, { channel_id: "chGrp_sB", user_id: "susp" });
  S.notes.push({ id: put("note_ex_sA", "sA"), school_id: "sA", owner_id: "ex", title: "QX_A_exnote", content: "QX_A_exnotetext" });
  S.internal_messages.push({ id: put("im_ex_sA", "sA"), school_id: "sA", from_user_id: "adminA", to_user_id: "ex", subject: "QX_A_exsubj", body: "QX_A_exdm" });
  for (const [who, sch] of [["mx", "sA"], ["mx", "sB"], ["sx", "sA"], ["sx", "sB"], ["ss", "sA"], ["ss", "sC"], ["ps", "sA"], ["ps", "sB"], ["sw", "sA"], ["sw", "sB"], ["pw", "sA"], ["pw", "sB"], ["tw", "sB"], ["tw", "sC"], ["px", "sA"], ["ex", "sB"]]) {
    const L = sch.slice(1);
    S.internal_messages.push({ id: put(`im_${who}_${sch}`, sch), school_id: sch, from_user_id: `admin${L}`, to_user_id: who, subject: `QX_${L}_subj_${who}`, body: `QX_${L}_dm_${who}` });
    S.notes.push({ id: put(`note_${who}_${sch}`, sch), school_id: sch, owner_id: who, title: `QX_${L}_note_${who}`, content: `QX_${L}_notetext` });
    S.notifications.push({ id: `nt_${who}_${sch}`, user_id: who, school_id: sch, title: `QX_${L}_notif_${who}`, body: `QX_${L}_notifbody`, type: "info", link: `/courses?school=${sch}`, metadata: { schoolId: sch } });
    // What they wrote there: a chat message in the school's General channel, a forum topic and a reply.
    S.chat_messages.push({ id: put(`msg_${who}_${sch}`, sch), channel_id: `chGen_${sch}`, sender_id: who, content: `QX_${L}_chat_${who}` });
    if (!S.forum_topics.some((t) => t.id === `ft_${who}_${sch}`)) S.forum_topics.push({ id: put(`ft_${who}_${sch}`, sch), school_id: sch, title: `QX_${L}_topic_${who}`, content: `QX_${L}_topicbody`, posted_by: who, author_id: who });
    S.forum_comments.push({ id: put(`fc_${who}_${sch}`, sch), topic_id: `ft_${sch}`, content: `QX_${L}_fcom_${who}`, posted_by: who, author_id: who });
    S.agent_conversations ??= [];
    S.agent_conversations.push({ id: put(`ag_${who}_${sch}`, sch), school_id: sch, user_id: who, role: "user", content: `QX_${L}_agentconv` });
  }

  // Open work in every course: an assignment nobody handed in, a quiz nobody took.
  for (const c of COURSES) {
    const sch = SCHOOL_OF[c], L = sch.slice(1), T = S.courses.find((x) => x.id === c).teacher_id;
    add("assignments", { id: put(`a2_${c}`, sch), course_id: c, title: `QX_${L}_openasg`, description: `QX_${L}_openasgdesc`, is_published: true, points_possible: 10, due_date: day(6) });
    add("quizzes", { id: put(`q2_${c}`, sch), course_id: c, title: `QX_${L}_openquiz`, description: `QX_${L}_openquizdesc`, is_published: true, created_by: T });
    add("quiz_questions", { id: put(`qq2_${c}`, sch), quiz_id: `q2_${c}`, question_text: `QX_${L}_openqq`, question: `QX_${L}_openqq`, question_type: "short_answer", type: "short_answer", points: 5, correct_answer: `QX_${L}_openanswer`, order_index: 0, sort_order: 0 });
  }
  // Work under way for someone who studies in two schools: a quiz attempt in progress and a video assignment partly watched.
  for (const [who, c] of [["sw", "cB1"], ["sw", "cA2"]]) {
    const sch = SCHOOL_OF[c], L = sch.slice(1);
    add("quiz_attempts", { id: put(`qa2_${who}_${c}`, sch), quiz_id: `q2_${c}`, student_id: who, status: "in_progress", attempt_number: 1, started_at: day(0), answers: {} });
    add("assignments", { id: put(`av_${c}`, sch), course_id: c, title: `QX_${L}_videoasg`, description: "x", assignment_type: "video", video_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", video_duration_seconds: 600, is_published: true, points_possible: 10, due_date: day(6) });
    add("video_watch_progress", { id: put(`vw_${who}_${c}`, sch), assignment_id: `av_${c}`, student_id: who, max_watched_seconds: 30, duration_seconds: 600, watched_percent: 5, completed: false });
  }
  // What people who study in two schools own in each of them ("my" lists must show one school's only).
  for (const [who, sch, c] of [["sw", "sA", "cA2"], ["sw", "sB", "cB1"], ["sx", "sA", "cA2"], ["ss", "sA", "cA1"]]) {
    const L = sch.slice(1);
    add("certificates", { id: put(`cert_${who}_${sch}`, sch), school_id: sch, student_id: who, course_id: c, verification_code: `VC-${who}-${L}`.toUpperCase(), student_name: `Zq${who}f Zq${who}l`, school_name: SCHOOL_NAMES[sch], title: `QX_${L}_cert_${who}`, course_name: `QX_${L}_certcourse`, body: "x", issue_method: "manual", status: "valid" });
    add("prior_course_grades", { id: put(`prior_${who}_${sch}`, sch), school_id: sch, student_id: who, student_key: who, course_title: `QX_${L}_prior_${who}`, course_key: `k-${who}-${L}`, term_name: "Fall", term_key: "fall", final_percent: 88, source: "manual" });
    add("archived_course_grades", { id: put(`arch_${who}_${sch}`, sch), school_id: sch, student_id: who, course_id_snapshot: `00000000-0000-4000-8000-0000000008${LETTERS.indexOf(L)}${who.length}`, course_title: `QX_${L}_arch_${who}`, final_percent: 71 });
    add("tuition_payments", { id: put(`tp_${who}_${sch}`, sch), school_id: sch, student_id: who, tuition_plan_id: `tpl_${sch}`, course_id: `c${L}2`, amount_cents: 5000, currency: "usd", payment_method: "full", status: "pending" });
    add("tuition_ledger_entries", { id: put(`le_${who}_${sch}`, sch), school_id: sch, student_id: who, amount_cents: 300 + LETTERS.indexOf(L), currency: "usd", kind: "payment", method: "cash", note: `QX_${L}_ledger_${who}`, receipt_number: `R-${who}-${L}`, recorded_by: `admin${L}` });
    add("manual_payment_reports", { id: put(`zr_${who}_${sch}`, sch), school_id: sch, method: "zelle", payer_id: who, student_id: who, purpose: "tuition", amount_cents: 4321, memo_code: `MEMO${who}${L}`.toUpperCase().padEnd(8, "X"), note: `QX_${L}_zelle_${who}`, status: "pending" });
    add("transcript_shares", { id: put(`share_${who}_${sch}`, sch), student_id: who, school_id: sch, code_hash: `hash-share-${who}-${L}`, label: `QX_${L}_sharelabel_${who}`, expires_at: day(7), created_by: who });
    add("reminders", { id: put(`rem_${who}_${sch}`, sch), school_id: sch, created_by: `admin${L}`, target_user_id: who, message: `QX_${L}_reminder_${who}`, send_at: day(2), type: "teacher_to_student" });
  }
  // What a teacher of two schools made in each.
  for (const [who, sch, c] of [["tw", "sB", "cB1"], ["tw", "sC", "cC2"], ["mx", "sB", "cB2"], ["mx", "sA", "cA1"]]) {
    const L = sch.slice(1);
    add("question_banks", { id: put(`bank_${who}_${sch}`, sch), school_id: sch, course_id: c, name: `QX_${L}_bank_${who}`, created_by: who });
    add("reminders", { id: put(`rem_${who}_${sch}`, sch), school_id: sch, created_by: who, target_role: "student", course_id: c, message: `QX_${L}_reminder_${who}`, send_at: day(2), type: "teacher_to_student" });
    if (!S.forum_topics.some((t) => t.id === `ft_${who}_${sch}`)) add("forum_topics", { id: put(`ft_${who}_${sch}`, sch), school_id: sch, title: `QX_${L}_topic_${who}`, content: `QX_${L}_topicbody`, posted_by: who, author_id: who });
    add("announcements", { id: put(`an_${who}_${sch}`, sch), school_id: sch, course_id: null, title: `QX_${L}_ann_${who}`, content: `QX_${L}_anntext`, posted_by: who });
  }

  for (const L of LETTERS) {
    const sch = `s${L}`, admin = `admin${L}`, st = `s${L}1`, c1 = `c${L}1`, c2 = `c${L}2`;
    const school = S.schools.find((s) => s.id === sch);
    Object.assign(school, {
      description: `QX_${L}_schooldesc`, payment_instructions: `QX_${L}_payinstr`, website: `https://example.com/QX_${L}_site`, custom_css: `/* QX_${L}_css */`,
      announcement_banner: `QX_${L}_banner`, stripe_connect_account_id: `acct_QX_${L}_stripe`, stripe_connect_status: "connected", assignment_routing: "teacher",
    });
    add("school_payment_methods", { school_id: sch, zelle_enabled: true, zelle_recipient_name: `QX_${L}_zellename`, zelle_handle: `qx-${L.toLowerCase()}-zelle@pay.test`, zelle_handle_type: "email", zelle_instructions: `QX_${L}_zelleinstr` });
    add("school_admission_settings", { school_id: sch, application_fee_enabled: true, application_fee_cents: 2500, application_fee_currency: "usd", congrats_headline: `QX_${L}_headline`, congrats_message: `QX_${L}_congrats`, next_steps: `QX_${L}_nextsteps`, contact_name: `QX_${L}_contact`, contact_email: `qx-${L.toLowerCase()}-contact@pay.test`, contact_phone: `QX_${L}_contactphone` });
    add("program_admission_settings", { program_id: `prog${L}`, school_id: sch, application_fee_cents: 1500, congrats_message: `QX_${L}_progcongrats`, next_steps: `QX_${L}_prognext` });
    add("certificate_settings", { school_id: sch, enabled: true, title: `QX_${L}_certtitle`, body_template: `QX_${L}_certbody`, issue_mode: "approval" });
    add("school_digest_settings", { school_id: sch, enabled: false, message: `QX_${L}_digestmsg` });
    add("school_risk_settings", { school_id: sch, min_grade_percent: 60 + LETTERS.indexOf(L) });
    add("school_agents", { school_id: sch, name: `QX_${L}_agentname` });
    add("application_form_fields", { id: put(`ff_${sch}`, sch), school_id: sch, label: `QX_${L}_formfield`, field_type: "text", is_required: false, sort_order: 0 });
    add("application_form_responses", { id: put(`fr_${sch}`, sch), application_id: `app_${sch}_1`, field_id: `ff_${sch}`, value: `QX_${L}_formanswer`, field_label: `QX_${L}_formfield` });
    add("role_permissions", { id: put(`rp_${sch}`, sch), school_id: sch, role: "teacher", permission: "view_reports", granted: true });
    add("registration_fees", { id: put(`rf_${sch}`, sch), school_id: sch, course_id: c2, amount_cents: 1100 + LETTERS.indexOf(L), currency: "usd" });
    add("tuition_installments", { id: put(`ti_${sch}`, sch), payment_id: `tp_${sch}`, installment_number: 1, amount_cents: 5000, due_date: day(10).slice(0, 10), status: "pending" });
    add("tuition_reminders", { id: put(`trem_${sch}`, sch), school_id: sch, student_id: st, sent_by: admin, channels: ["email"], balance_cents: 5000, overdue_cents: 0, currency: "usd", custom_note: `QX_${L}_remnote`, message: `QX_${L}_remmsg` });
    add("attendance_sessions", { id: put(`as_${sch}`, sch), school_id: sch, course_id: c1, session_date: today, source: "roll", started_by: admin });
    add("attendance_audit", { id: put(`au_${sch}`, sch), school_id: sch, course_id: c1, student_id: st, session_date: today, old_status: "present", new_status: "absent", new_note: `QX_${L}_auditnote`, source: "teacher", changed_by: admin });
    add("course_audit_log", { id: put(`cal_${sch}`, sch), course_id: c1, action: "teacher_assigned", performed_by: admin, new_teacher_id: `t${L}` });
    add("digest_runs", { id: put(`dr_${sch}`, sch), school_id: sch, trigger: "manual", triggered_by: admin, status: "failed", error: `QX_${L}_digesterr` });
    add("platform_audit_log", { id: put(`pal_${sch}`, sch), actor_id: admin, performed_by: admin, actor_email: emailOf(admin), action: "user.role_changed", target_type: "school", target_id: sch, target_name: `QX_${L}_audit`, details: { note: `QX_${L}_auditdetail` }, metadata: { schoolId: sch, school_id: sch }, school_id: sch });
    add("school_deletion_requests", { id: put(`sdr_${sch}`, sch), school_id: sch, school_name: SCHOOL_NAMES[sch], requested_by: admin, reason: `QX_${L}_delreason`, status: "pending" });
    add("quiz_question_options", { id: put(`qo_${sch}`, sch), question_id: `qq_${c1}`, option_text: `QX_${L}_option`, is_correct: true, sort_order: 0 });
    add("quiz_bank_draws", { id: put(`qd_${sch}`, sch), quiz_id: `q_${c1}`, bank_id: `bank_${sch}`, draw_count: 1, created_by: admin });
    add("chat_message_edits", { id: put(`cme_${sch}`, sch), message_id: `msg_grp_${sch}`, previous_content: `QX_${L}_prevchat`, edited_by: admin });
    add("chat_message_translations", { message_id: `msg_grp_${sch}`, lang: "fr", text: `QX_${L}_translation`, source_lang: "en", content_hash: `h${L}`, school_id: sch, chars: 10 });
    add("forum_reactions", { id: put(`frx_${sch}`, sch), user_id: admin, topic_id: `ft_${sch}`, reaction: "like" });
    add("forum_mentions", { id: put(`fm_${sch}`, sch), topic_id: `ft_${sch}`, mentioned_user_id: `t${L}` });
    add("note_shares", { id: put(`ns_${sch}`, sch), note_id: `note_own_${sch}`, user_id: admin, permission: "view" });
    add("usage_events", { id: put(`ue_${sch}`, sch), school_id: sch, user_id: admin, event_type: "ai_chat", ai_model: `QX_${L}_model`, input_tokens: 100 + LETTERS.indexOf(L), output_tokens: 7 });
    add("video_watch_progress", { id: put(`vw_${sch}`, sch), assignment_id: `a_${c1}`, student_id: st, max_watched_seconds: 10, duration_seconds: 100, watched_percent: 10, completed: false });
    // A standalone-course enrollment request and a guest application.
    add("student_applications", { id: put(`enr_${sch}`, sch), school_id: sch, kind: "enrollment", enroll_course_id: c2, applicant_id: `s${L}2`, status: "under_review", applicant_message: `QX_${L}_enrollmsg`, fee_status: "awaiting_payment", fee_amount_cents: 1100, fee_currency: "usd" });
    add("student_applications", { id: put(`guest_${sch}`, sch), school_id: sch, program_id: `prog${L}`, applicant_id: null, status: "under_review", applicant_email: `guest-${L.toLowerCase()}@x.test`, applicant_first_name: `QX_${L}_guestfirst`, applicant_last_name: `QX_${L}_guestlast`, status_token_hash: `${L.toLowerCase()}`.repeat(64), email_verified_at: day(-1) });
    // A second direct conversation: the admin and the teacher of the school.
    add("chat_channels", { id: put(`chDM2_${sch}`, sch), school_id: sch, name: "dm", type: "direct", created_by: admin });
    add("chat_channel_members", { channel_id: `chDM2_${sch}`, user_id: admin }, { channel_id: `chDM2_${sch}`, user_id: `t${L}` });
    add("chat_messages", { id: put(`msg_dm2_${sch}`, sch), channel_id: `chDM2_${sch}`, sender_id: admin, content: `QX_${L}_dm2chat` });
  }
  // A school request by the no-school admin, and the supervisor's default permission.
  add("school_creation_requests", { id: "screq", requester_id: "orph", requester_name: "Zqorphf", requester_email: emailOf("orph"), suggested_school_name: "QX_new_school", reason: "QX_new_reason", status: "pending" });
  add("platform_supervisor_permissions", { user_id: "sup", permissions: ["schools.toggle_active"] });
  return S;
}

/** Every person's tokens, as they appear in a response. */
export const TOKEN_RE = /Zq([A-Za-z0-9]+?)[flbp]\b|USID-([A-Za-z0-9]+)|\b([a-z0-9]+)@x\.test/g;
