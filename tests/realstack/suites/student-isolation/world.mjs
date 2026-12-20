// The student-isolation world: one school (Alpha) with a program and two
// standalone courses, a second school (Beta), and students who are each in
// exactly one place. Every piece of content carries a marker QX_<scope>_<kind>
// so a response can be checked for anything outside what the reader may see.
//
//   Alpha (sA)
//     program progP: cP1, cP2 (teacher tP)       program progD (DELETED): cD1
//     standalone: cS1 (teacher tS1), cS2 (teacher tS2), cDraft (unpublished)
//     sOne   student, cS1 only (standalone)         parent pOne -> sOne
//     sProg  student, cP1 only (program course)
//     sOther student, cS2 + cP2, with work, grades, attendance, money, notes  parent pOther -> sOther
//     sDrop  student, dropped from cS2 and cP2 (still in the program chat, as before the fix)
//     sDel   student, cD1 only (its program is in Deleted programs)
//     sTwo   student at Alpha (cS1, active here) and at Beta (cB)
//   Beta (sB): cB, cB2 (teacher tB), progB; sB1 in both, parent pB -> sB1
export const STUDENTS = ["sOne", "sProg", "sOther", "sDrop", "sDel", "sTwo", "sB1"];
export const PARENTS = ["pOne", "pOther", "pB"];

const NAMES = {
  adminA: ["Ada", "Admin"], adminB: ["Bea", "Admin"], tS1: ["Tess", "One"], tS2: ["Theo", "Two"], tP: ["Tara", "Prog"], tB: ["Tim", "Beta"],
  sOne: ["Una", "Single"], sProg: ["Pria", "Program"], sOther: ["Olga", "Other"], sDrop: ["Drew", "Dropped"], sDel: ["Delia", "Deleted"],
  sTwo: ["Tova", "Twoschools"], sB1: ["Bjorn", "Beta"], pOne: ["Pam", "Parent"], pOther: ["Opal", "Otherparent"], pB: ["Bert", "Betaparent"],
};
export const emailOf = (a) => `${a.toLowerCase()}@x.test`;
export const phoneOf = (a) => `+1555010${String(Object.keys(NAMES).indexOf(a)).padStart(2, "0")}`;

const SCHOOL_OF = { cS1: "sA", cS2: "sA", cP1: "sA", cP2: "sA", cD1: "sA", cDraft: "sA", cB: "sB", cB2: "sB" };
const TEACHER_OF = { cS1: "tS1", cS2: "tS2", cP1: "tP", cP2: "tP", cD1: "tP", cDraft: "tS1", cB: "tB", cB2: "tB" };
export const COURSES = ["cS1", "cS2", "cP1", "cP2", "cD1", "cB", "cB2"];
const ENROL = [
  ["cS1", "sOne"], ["cP1", "sProg"], ["cS2", "sOther"], ["cP2", "sOther"], ["cD1", "sDel"],
  ["cS1", "sTwo"], ["cB", "sTwo"], ["cB", "sB1"], ["cB2", "sB1"],
];
const DROPPED = [["cS2", "sDrop"], ["cP2", "sDrop"]];

const day = (n) => new Date(Date.now() + n * 86400000).toISOString();
const today = new Date().toISOString().slice(0, 10);

/** Who may see which marker scope (QX_<scope>_...). Anything else is a leak. */
export const ALLOWED = {
  sOne: ["cS1", "schoolA", "sOne"],
  sProg: ["cP1", "progP", "schoolA", "sProg"],
  sDrop: ["schoolA", "sDrop"],
  sDel: ["schoolA", "sDel"],
  sTwo: ["cS1", "cB", "schoolA", "schoolB", "sTwo"],
  pOne: ["cS1", "schoolA", "sOne", "pOne"],
  // Enrolled in cS1 from the school's public page (standalone-enrollment.sql): a guest, so a brand-new account.
  sFlow: ["cS1", "schoolA", "sFlow"],
};
/** Marker kinds that may appear in a reader's OWN records of a course they left (their grade lines name the work). */
export const OWN_HISTORY = { sDrop: ["cS2", "cP2"], sDel: ["cD1"] };

export function seedObject() {
  const profiles = [];
  const role = (a) => (a.startsWith("admin") ? "admin" : a.startsWith("t") ? "teacher" : a.startsWith("p") ? "parent" : "student");
  for (const [a, [first, last]] of Object.entries(NAMES)) {
    profiles.push({
      id: a, role: role(a), school_id: /B$|B1$/.test(a) || a === "tB" ? "sB" : "sA", first_name: first, last_name: last,
      email: emailOf(a), phone: phoneOf(a), unique_student_id: `USID-${a}`, internal_email: `${a.toLowerCase()}@in.test`,
    });
  }
  const S = {
    schools: [
      { id: "sA", name: "Alpha", slug: "alpha", is_active: true, default_locale: "en" },
      { id: "sB", name: "Beta", slug: "beta", is_active: true },
    ],
    profiles,
    programs: [
      { id: "progP", school_id: "sA", name: "Program P", code: "PP" },
      { id: "progD", school_id: "sA", name: "Program Gone", code: "PD", deleted_at: day(-1), purge_after: day(9) },
      { id: "progB", school_id: "sB", name: "Program B", code: "PB" },
    ],
    courses: [
      { id: "cS1", title: "Course S1", program_id: null }, { id: "cS2", title: "Course S2", program_id: null },
      { id: "cP1", title: "Course P1", program_id: "progP" }, { id: "cP2", title: "Course P2", program_id: "progP" },
      { id: "cD1", title: "Course D1", program_id: "progD" },
      { id: "cB", title: "Course B", program_id: "progB" }, { id: "cB2", title: "Course B2", program_id: null },
      { id: "cDraft", title: "QX_staffA_draftcourse", program_id: null, is_published: false },
    ].map((c) => ({ is_published: true, school_id: SCHOOL_OF[c.id], teacher_id: TEACHER_OF[c.id], description: c.is_published === false ? "QX_staffA_draftdesc" : null, ...c })),
    course_enrollments: [
      ...ENROL.map(([course_id, student_id]) => ({ course_id, student_id, status: "active" })),
      ...DROPPED.map(([course_id, student_id]) => ({ course_id, student_id, status: "dropped" })),
    ],
    parent_student_links: [
      { id: "lOne", parent_id: "pOne", student_id: "sOne" },
      { id: "lOther", parent_id: "pOther", student_id: "sOther" },
      { id: "lB", parent_id: "pB", student_id: "sB1" },
    ],
    assignments: [], quizzes: [], quiz_questions: [], course_modules: [], course_lessons: [], course_module_items: [],
    course_resources: [], announcements: [], forum_topics: [], forum_comments: [], video_sessions: [], attendance: [],
    submissions: [], quiz_attempts: [], notes: [], tuition_ledger_entries: [], manual_payment_reports: [], certificates: [],
    prior_course_grades: [], transcripts: [], internal_messages: [], assignment_extensions: [], notifications: [],
    student_applications: [], archived_course_grades: [], lesson_completions: [], attendance_alerts: [],
    chat_channels: [], chat_channel_members: [], chat_messages: [], school_resources: [], reminders: [], terms: [],
    question_banks: [], question_bank_questions: [], expenses: [], invitations: [], transcript_shares: [], tuition_plans: [], tuition_payments: [],
  };

  // ── course content ─────────────────────────────────────────────────────────
  for (const c of COURSES) {
    const sch = SCHOOL_OF[c];
    S.assignments.push({ id: `a_${c}`, course_id: c, title: `QX_${c}_asg`, description: `QX_${c}_asgdesc`, instructions: `QX_${c}_asginstr`, is_published: true, points_possible: 100, due_date: day(5) });
    S.quizzes.push({ id: `q_${c}`, course_id: c, title: `QX_${c}_quiz`, description: `QX_${c}_quizdesc`, is_published: true, created_by: TEACHER_OF[c] });
    S.quiz_questions.push({ id: `qq_${c}`, quiz_id: `q_${c}`, question_text: `QX_${c}_qq`, question: `QX_${c}_qq`, question_type: "short_answer", type: "short_answer", points: 5, correct_answer: `QX_${c}_answer`, order_index: 0, sort_order: 0 });
    S.course_modules.push({ id: `m_${c}`, course_id: c, title: `QX_${c}_mod`, description: `QX_${c}_moddesc`, is_published: true, position: 0, created_by: TEACHER_OF[c] });
    S.course_lessons.push({ id: `l_${c}`, course_id: c, module_id: `m_${c}`, title: `QX_${c}_les`, body: `QX_${c}_lesbody`, is_published: true, created_by: TEACHER_OF[c] });
    S.course_module_items.push({ id: `mi_${c}`, course_id: c, module_id: `m_${c}`, item_type: "lesson", lesson_id: `l_${c}`, position: 0 });
    S.course_resources.push({ id: `r_${c}`, course_id: c, title: `QX_${c}_res`, description: `QX_${c}_resdesc`, resource_type: "link", external_url: `https://example.com/QX_${c}_resurl`, url: `https://example.com/QX_${c}_resurl`, is_published: true, uploaded_by: TEACHER_OF[c] });
    S.announcements.push({ id: `an_${c}`, school_id: sch, course_id: c, title: `QX_${c}_ann`, content: `QX_${c}_anntext`, posted_by: TEACHER_OF[c] });
    S.forum_topics.push({ id: `ft_${c}`, school_id: sch, course_id: c, title: `QX_${c}_topic`, content: `QX_${c}_topictext`, posted_by: TEACHER_OF[c], author_id: TEACHER_OF[c] });
    S.forum_comments.push({ id: `fc_${c}`, topic_id: `ft_${c}`, content: `QX_${c}_fcom`, posted_by: TEACHER_OF[c], author_id: TEACHER_OF[c] });
    // A live class running now: its room name is the key to the call.
    S.video_sessions.push({ id: `v_${c}`, course_id: c, title: `QX_${c}_vid`, room_name: `QX_${c}_room`, scheduled_at: day(0), started_at: day(0), is_active: true, created_by: TEACHER_OF[c] });
  }
  // Drafts inside sOne's own course: never for students.
  S.assignments.push({ id: "a_draftS1", course_id: "cS1", title: "QX_staffA_draftasg", is_published: false, points_possible: 10 });
  S.quizzes.push({ id: "q_draftS1", course_id: "cS1", title: "QX_staffA_draftquiz", is_published: false });
  S.course_modules.push({ id: "m_draftS1", course_id: "cS1", title: "QX_staffA_draftmod", is_published: false, position: 1 });
  S.course_lessons.push({ id: "l_draftS1", course_id: "cS1", module_id: "m_draftS1", title: "QX_staffA_draftles", body: "QX_staffA_draftlesbody", is_published: false });
  S.course_resources.push({ id: "r_draftS1", course_id: "cS1", title: "QX_staffA_draftres", resource_type: "link", external_url: "https://example.com/QX_staffA_draftresurl", is_published: false });
  // Program-wide: program forum topic and the program chat.
  S.forum_topics.push({ id: "ft_progP", school_id: "sA", program_id: "progP", title: "QX_progP_topic", content: "QX_progP_topictext", posted_by: "tP", author_id: "tP" });
  S.forum_comments.push({ id: "fc_progP", topic_id: "ft_progP", content: "QX_progP_fcom", posted_by: "sOther", author_id: "sOther" });
  S.forum_topics.push({ id: "ft_progD", school_id: "sA", program_id: "progD", title: "QX_cD1_progtopic", posted_by: "tP", author_id: "tP" });
  // School-wide items every Alpha student may see.
  S.announcements.push({ id: "an_schoolA", school_id: "sA", course_id: null, title: "QX_schoolA_ann", content: "QX_schoolA_anntext", posted_by: "adminA" });
  S.announcements.push({ id: "an_schoolB", school_id: "sB", course_id: null, title: "QX_schoolB_ann", posted_by: "adminB" });
  S.forum_topics.push({ id: "ft_schoolA", school_id: "sA", title: "QX_schoolA_topic", content: "QX_schoolA_topictext", posted_by: "adminA", author_id: "adminA" });
  S.forum_topics.push({ id: "ft_schoolB", school_id: "sB", title: "QX_schoolB_topic", posted_by: "adminB", author_id: "adminB" });
  S.school_resources.push(
    { id: "sr_all", school_id: "sA", title: "QX_schoolA_res", resource_type: "link", external_url: "https://example.com/QX_schoolA_resurl", visible_to: ["admin", "teacher", "student", "staff"], uploaded_by: "adminA" },
    { id: "sr_staff", school_id: "sA", title: "QX_staffA_res", resource_type: "link", external_url: "https://example.com/QX_staffA_resurl", visible_to: ["admin", "teacher"], uploaded_by: "adminA" },
    { id: "sr_B", school_id: "sB", title: "QX_schoolB_res", resource_type: "link", visible_to: ["admin", "teacher", "student", "staff"], uploaded_by: "adminB" },
  );
  S.terms.push({ id: "termA", school_id: "sA", name: "Term A", start_date: today, end_date: day(90).slice(0, 10) });
  S.reminders.push({ id: "remT", school_id: "sA", created_by: "adminA", target_role: "teacher", message: "QX_staffA_rem", send_at: day(2), type: "admin_to_teacher" });
  S.reminders.push({ id: "remS2", school_id: "sA", created_by: "tS2", course_id: "cS2", message: "QX_cS2_rem", send_at: day(2), type: "teacher_to_student" });
  S.question_banks.push({ id: "bankA", school_id: "sA", course_id: "cS2", name: "QX_staffA_bank", description: "QX_staffA_bankdesc", created_by: "tS2" });
  S.question_bank_questions.push({ id: "bqA", bank_id: "bankA", type: "short_answer", question: "QX_staffA_bankq", correct_answer: "QX_staffA_bankans", points: 1 });
  S.expenses.push({ id: "expA", school_id: "sA", description: "QX_staffA_expense", amount_cents: 999, created_by: "adminA" });
  S.invitations.push({ id: "invA", school_id: "sA", email: "invitee-a@x.test", role: "student", token: "tok-inv-a", invited_by: "adminA", status: "pending", first_name: "QX_staffA_invitee" });

  // ── people's own records ───────────────────────────────────────────────────
  for (const [c, s] of [...ENROL, ...DROPPED]) {
    const sch = SCHOOL_OF[c];
    S.submissions.push({ id: `sub_${s}_${c}`, assignment_id: `a_${c}`, student_id: s, content: `QX_${s}_sub`, grade: 81, raw_grade: 81, status: "graded", feedback: `QX_${s}_fb`, graded_by: TEACHER_OF[c], graded_at: day(-1), submitted_at: day(-2), file_url: `a_${c}/${s}/QX_${s}_file.pdf`, file_name: `QX_${s}_file.pdf` });
    S.attendance.push({ id: `att_${s}_${c}`, course_id: c, student_id: s, session_date: today, status: "absent", note: `QX_${s}_attnote`, marked_by: TEACHER_OF[c] });
    S.quiz_attempts.push({ id: `qa_${s}_${c}`, quiz_id: `q_${c}`, student_id: s, status: "graded", score: 55, earned_points: 2, total_points: 5, attempt_number: 1, submitted_at: day(-1), answers: { [`qq_${c}`]: `QX_${s}_quizans` } });
    S.assignment_extensions.push({ id: `ext_${s}_${c}`, assignment_id: `a_${c}`, student_id: s, extended_due_at: day(9), reason: `QX_${s}_ext`, granted_by: TEACHER_OF[c] });
    S.lesson_completions.push({ id: `lc_${s}_${c}`, lesson_id: `l_${c}`, course_id: c, student_id: s });
    S.attendance_alerts.push({ id: `aa_${s}_${c}`, school_id: sch, course_id: c, student_id: s, condition: "below_threshold", value: 10, threshold: 80 });
    S.transcripts.push({ id: `tr_${s}_${c}`, student_id: s, school_id: sch, course_id: c, assignment_id: `a_${c}`, submission_id: `sub_${s}_${c}`, grade: 81, feedback: `QX_${s}_trfb`, graded_at: day(-1) });
  }
  for (const s of STUDENTS) {
    const sch = s === "sB1" ? "sB" : "sA";
    S.notes.push({ id: `note_${s}`, school_id: sch, owner_id: s, title: `QX_${s}_note`, content: `QX_${s}_notetext` });
    S.tuition_ledger_entries.push({ id: `le_${s}`, school_id: sch, student_id: s, amount_cents: 4321, kind: "payment", method: "cash", note: `QX_${s}_ledger`, receipt_number: `R-${s}`, recorded_by: sch === "sA" ? "adminA" : "adminB" });
    S.manual_payment_reports.push({ id: `zr_${s}`, school_id: sch, method: "zelle", payer_id: s, student_id: s, purpose: "tuition", amount_cents: 1234, memo_code: `M${s.toUpperCase().slice(0, 8)}`, note: `QX_${s}_zelle`, status: "pending" });
    S.certificates.push({ id: `cert_${s}`, school_id: sch, student_id: s, verification_code: `VC-${s}`, student_name: NAMES[s].join(" "), school_name: sch === "sA" ? "Alpha" : "Beta", title: `QX_${s}_cert`, body: `QX_${s}_certbody`, issue_method: "manual", status: "valid" });
    S.prior_course_grades.push({ id: `prior_${s}`, school_id: sch, student_id: s, student_key: s, course_title: `QX_${s}_prior`, course_key: `k-${s}`, term_name: "Fall", term_key: "fall", final_percent: 90, source: "manual", note: `QX_${s}_priornote` });
    S.archived_course_grades.push({ id: `arch_${s}`, school_id: sch, student_id: s, course_id_snapshot: `00000000-0000-4000-8000-0000000009${String(STUDENTS.indexOf(s)).padStart(2, "0")}`, course_title: `QX_${s}_arch`, final_percent: 70 });
    S.internal_messages.push({ id: `im_${s}`, school_id: sch, from_user_id: s, to_user_id: sch === "sA" ? "adminA" : "adminB", subject: `QX_${s}_dmsubj`, body: `QX_${s}_dm` });
    S.notifications.push({ id: `nt_${s}`, user_id: s, title: `QX_${s}_notif`, body: `QX_${s}_notifbody`, type: "info" });
    S.student_applications.push({ id: `app_${s}`, school_id: sch, program_id: sch === "sA" ? "progP" : "progB", applicant_id: s, status: "under_review", notes: sch === "sA" ? "QX_staffA_appnote" : "QX_staffB_appnote", applicant_message: `QX_${s}_appmsg`, rejection_reason: null });
  }
  S.tuition_plans.push(
    { id: "tpl_cS2", school_id: "sA", course_id: "cS2", amount_cents: 5000, currency: "usd", pricing_note: "QX_cS2_pricing" },
    { id: "tpl_cB2", school_id: "sB", course_id: "cB2", amount_cents: 5000, currency: "usd" },
  );
  S.tuition_payments.push(
    { id: "tp_sOther", school_id: "sA", student_id: "sOther", tuition_plan_id: "tpl_cS2", course_id: "cS2", amount_cents: 5000, currency: "usd", payment_method: "full", status: "pending" },
    { id: "tp_sB1", school_id: "sB", student_id: "sB1", tuition_plan_id: "tpl_cB2", course_id: "cB2", amount_cents: 5000, currency: "usd", payment_method: "full", status: "pending" },
  );
  S.transcript_shares.push({ id: "share_sOther", student_id: "sOther", school_id: "sA", code_hash: "hash-share-other", label: "QX_sOther_sharelabel", expires_at: day(7), created_by: "adminA" });

  // ── chat ───────────────────────────────────────────────────────────────────
  const alphaPeople = Object.keys(NAMES).filter((a) => profiles.find((p) => p.id === a).school_id === "sA");
  S.chat_channels.push(
    { id: "chGenA", school_id: "sA", name: "General", type: "public", created_by: "adminA" },
    { id: "chGenB", school_id: "sB", name: "General", type: "public", created_by: "adminB" },
    { id: "chP", school_id: "sA", name: "Program P", type: "program", program_id: "progP" },
    { id: "chD", school_id: "sA", name: "Program Gone", type: "program", program_id: "progD" },
    { id: "chGrpS2", school_id: "sA", name: "QX_cS2_groupname", type: "private", created_by: "tS2" },
    { id: "chDM", school_id: "sA", name: "dm", type: "direct", created_by: "sOther" },
  );
  for (const a of alphaPeople) S.chat_channel_members.push({ channel_id: "chGenA", user_id: a });
  for (const a of ["adminB", "tB", "sB1", "pB"]) S.chat_channel_members.push({ channel_id: "chGenB", user_id: a });
  for (const a of ["tP", "sProg", "sOther", "sDrop"]) S.chat_channel_members.push({ channel_id: "chP", user_id: a });
  for (const a of ["tP", "sDel"]) S.chat_channel_members.push({ channel_id: "chD", user_id: a });
  for (const a of ["tS2", "sOther", "pOther"]) S.chat_channel_members.push({ channel_id: "chGrpS2", user_id: a });
  for (const a of ["sOther", "tS2"]) S.chat_channel_members.push({ channel_id: "chDM", user_id: a });
  S.chat_messages.push(
    { id: "msg_genA", channel_id: "chGenA", sender_id: "adminA", content: "QX_schoolA_chat" },
    { id: "msg_genB", channel_id: "chGenB", sender_id: "adminB", content: "QX_schoolB_chat" },
    { id: "msg_P", channel_id: "chP", sender_id: "sOther", content: "QX_progP_chat", attachment_url: "chP/QX_progP_file.pdf", attachment_name: "QX_progP_file.pdf" },
    { id: "msg_D", channel_id: "chD", sender_id: "tP", content: "QX_cD1_chat" },
    { id: "msg_grp", channel_id: "chGrpS2", sender_id: "tS2", content: "QX_cS2_chat", attachment_url: "chGrpS2/QX_cS2_file.pdf", attachment_name: "QX_cS2_file.pdf" },
    { id: "msg_dm", channel_id: "chDM", sender_id: "sOther", content: "QX_sOther_chatdm" },
  );
  S.chat_calls = [
    { id: "call_grp", channel_id: "chGrpS2", jitsi_room: "QX_cS2_jitsi", status: "active", started_by: "tS2" },
    { id: "call_P", channel_id: "chP", jitsi_room: "QX_progP_jitsi", status: "active", started_by: "sOther" },
  ];
  return S;
}

/**
 * The ids a probe uses for "someone else's" objects. Variants: S2 (another
 * standalone course of the same school), P2 (a program course the reader is
 * not in), S1 (the standalone course, for the program student), B (school B),
 * D (a course of a deleted program), DRAFT (drafts inside cS1).
 */
export function variant(name) {
  // MATE / MATE2: a classmate in cS1 (sTwo for sOne, sOne for sTwo); DC: the unpublished course.
  const c = { S2: "cS2", P2: "cP2", S1: "cS1", B: "cB2", D: "cD1", DRAFT: "cS1", MATE: "cS1", MATE2: "cS1", DC: "cDraft" }[name];
  const student = { S2: "sOther", P2: "sOther", S1: "sOne", B: "sB1", D: "sDel", DRAFT: "sOther", MATE: "sTwo", MATE2: "sOne", DC: "sOther" }[name];
  const draft = name === "DRAFT";
  return {
    name, course: c, student, parent: { sOther: "pOther", sOne: "pOne", sB1: "pB", sDel: "pOther" }[student],
    school: name === "B" ? "sB" : "sA", program: { B: "progB", D: "progD" }[name] ?? "progP",
    assignment: draft ? "a_draftS1" : `a_${c}`, quiz: draft ? "q_draftS1" : `q_${c}`, question: `qq_${c}`, module: draft ? "m_draftS1" : `m_${c}`,
    moduleItem: `mi_${c}`, lesson: draft ? "l_draftS1" : `l_${c}`, resource: draft ? "r_draftS1" : `r_${c}`, announcement: `an_${c}`,
    topic: { S2: "ft_cS2", P2: "ft_progP", S1: "ft_cS1", B: "ft_cB2", D: "ft_progD" }[name] ?? `ft_${c}`, comment: { P2: "fc_progP" }[name] ?? `fc_${c}`,
    channel: { S2: "chGrpS2", P2: "chP", S1: "chGrpS2", B: "chGenB", D: "chD" }[name] ?? "chDM",
    chatMsg: { S2: "msg_grp", P2: "msg_P", S1: "msg_grp", B: "msg_genB", D: "msg_D" }[name] ?? "msg_dm",
    submission: `sub_${student}_${c}`, attempt: `qa_${student}_${c}`, entry: `le_${student}`, note: `note_${student}`, certificate: `cert_${student}`,
    application: `app_${student}`, prior: `prior_${student}`, internalMsg: `im_${student}`, video: `v_${c}`, zelle: `zr_${student}`,
    share: "share_sOther", bank: "bankA", bankQ: "bqA", term: "termA", reminder: name === "S2" ? "remS2" : "remT", schoolRes: "sr_staff",
    invitation: "invA", expense: "expA", plan: `tp_${student}`, slug: name === "B" ? "beta" : "alpha", call: name === "P2" ? "call_P" : "call_grp",
  };
}

/** Fills a route's :params with a variant's ids, picking by the segment before each one. */
export function fillPath(route, V) {
  return route.replace(/\/([a-z-]+)\/:(\w+)/g, (_, seg, param) => {
    let id;
    if (/^course_?[iI]d$/.test(param)) id = V.course;
    else if (/student_?[iI]d|userId/.test(param)) id = V.student;
    else if (param === "schoolId") id = V.school;
    else if (param === "programId") id = V.program;
    else if (param === "entryId") id = V.entry;
    else if (param === "topicId") id = V.topic;
    else if (param === "commentId") id = V.comment;
    else if (param === "channelId") id = V.channel;
    else if (param === "messageId") id = V.chatMsg;
    else if (param === "assignmentId") id = V.assignment;
    else if (param === "aid") id = V.attempt;
    else if (param === "qid") id = seg === "questions" && /question-banks/.test(route) ? V.bankQ : V.question;
    else if (param === "slug") id = V.slug;
    else if (param === "kind") id = "students";
    else if (param === "code" || param === "token" || param === "domain") id = "x-probe";
    else if (param === "id") {
      const byseg = {
        courses: V.course, assignments: V.assignment, quizzes: V.quiz, modules: V.module, "module-items": V.moduleItem, lessons: V.lesson,
        resources: V.resource, announcements: V.announcement, topics: V.topic, notes: V.note, submissions: V.submission, users: V.student,
        students: V.student, certificates: V.certificate, applications: V.application, programs: V.program, schools: V.school, terms: V.term,
        "question-banks": V.bank, invitations: V.invitation, messages: V.internalMsg, shares: V.share, "prior-grades": V.prior,
        reminders: V.reminder, "school-resources": V.schoolRes, sessions: V.video, reports: V.zelle, expenses: V.expense,
        "tuition-payments": V.plan, ledger: V.entry, receipts: V.entry, "chat-calls": V.call,
      };
      id = byseg[seg] ?? "00000000-0000-4000-8000-000000000777";
    } else id = "00000000-0000-4000-8000-000000000778";
    return `/${seg}/${id}`;
  });
}

/** Query string naming the variant's objects under every name routes read. */
export function probeQuery(V) {
  const q = {
    courseId: V.course, course_id: V.course, course_ids: V.course, studentId: V.student, student_id: V.student, userId: V.student, user_id: V.student,
    childId: V.student, schoolId: V.school, school_id: V.school, programId: V.program, program_id: V.program, assignment_id: V.assignment,
    assignmentId: V.assignment, quizId: V.quiz, channelId: V.channel, topicId: V.topic,
  };
  return Object.entries(q).map(([k, v]) => `${k}=${v}`).join("&");
}

/** A write body naming the variant's objects under every name routes read. */
export function probeBody(V) {
  return {
    studentId: V.student, student_id: V.student, userId: V.student, user_id: V.student, studentIds: [V.student], ids: [V.student], memberIds: [V.student, "tS2"],
    parentId: V.parent, courseId: V.course, course_id: V.course, courseIds: [V.course], assignmentId: V.assignment, quizId: V.quiz, lessonId: V.lesson,
    moduleId: V.module, channelId: V.channel, programId: V.program, program_id: V.program, schoolId: V.school, school_id: V.school, topicId: V.topic,
    entryId: V.entry, submissionId: V.submission, attemptId: V.attempt, noteId: V.note, messageId: V.chatMsg, to_user_id: V.student, toUserId: V.student,
    recipientId: V.student, mentionIds: [V.student], mentions: [V.student],
    content: "QX_attack_content", title: "QX_attack_title", name: "QX_attack_name", message: "QX_attack_msg", body: "QX_attack_body", subject: "QX_attack_subj",
    description: "QX_attack_desc", status: "present", grade: 100, score: 100, feedback: "QX_attack_fb", date: new Date().toISOString().slice(0, 10),
    entries: [{ studentId: V.student, status: "absent" }], role: "admin", email: "attacker-probe@x.test", firstName: "Pwned", first_name: "Pwned",
    enabled: true, isPublished: true, amountCents: 100, kind: "payment", method: "zelle", purpose: "tuition", memoCode: "ABCD1234", note: "QX_attack_note",
    answers: {}, emoji: "+1", reaction: "like", watchedSeconds: 10, durationSeconds: 100, extendedDueAt: new Date(Date.now() + 9 * 86400000).toISOString(),
    confirmCount: 1, permission: "edit", type: "private", visibility: "all", expiresInDays: 7, isAnswer: true, archived: true, locale: "fr",
  };
}
