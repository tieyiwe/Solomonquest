// The multi-owner world: one person who owns and runs three schools (Alpha,
// Beta, Gamma), plus people who have different roles in different schools.
// Every piece of school content carries a marker QX_<school>_<kind> (school =
// A, B or C), so a response can be checked for anything of a school other
// than the one the reader is working in.
//
//   own   owner and admin of Alpha, Beta, Gamma, Sigma (suspended) and Zeta
//         (archived); also teaches cA1 at Alpha (owners of small schools teach)
//   mx    admin at Alpha, teacher at Beta (teaches cB2)
//   ps    parent at Alpha (child sA1), staff at Beta
//   ss    student at Alpha (in cA1), staff at Gamma
//   tw    teacher at Beta and at Gamma (teaches cC2)
//   sw    student at Beta (in cB1) and at Alpha (in cA2)
//   pw    parent at Beta (child sB2) and at Alpha (child sA2)
//
//   each school X in A, B, C: a second admin adminX, teacher tX, students
//   sX1 + sX2, parent pX -> sX1, program progX with course cX1, standalone
//   course cX2, and content of every kind (work, grades, attendance, chat,
//   forum, money, applications, invitations, notes, reminders...).
export const SCHOOLS = { A: "sA", B: "sB", C: "sC" };
export const LETTERS = ["A", "B", "C"];
export const SCHOOL_NAMES = { sA: "Alpha", sB: "Beta", sC: "Gamma", sS: "Sigma", sZ: "Zeta" };

const NAMES = {
  own: ["Olu", "Owner"], mx: ["Mia", "Mixed"], ps: ["Pip", "Parentstaff"], ss: ["Sol", "Studentstaff"],
  tw: ["Tia", "Twoschools"], sw: ["Sid", "Twoschools"], pw: ["Pia", "Twoschools"],
  adminA: ["Ada", "Alpha"], tA: ["Tom", "Alpha"], sA1: ["Sam", "Alpha"], sA2: ["Sue", "Alpha"], pA: ["Pat", "Alpha"],
  adminB: ["Bea", "Beta"], tB: ["Tim", "Beta"], sB1: ["Bo", "Beta"], sB2: ["Bia", "Beta"], pB: ["Ben", "Beta"],
  adminC: ["Cia", "Gamma"], tC: ["Cal", "Gamma"], sC1: ["Cy", "Gamma"], sC2: ["Cat", "Gamma"], pC: ["Cid", "Gamma"],
};
export const FIRST_NAMES = Object.fromEntries(Object.entries(NAMES).map(([a, [f]]) => [a, f]));
export const emailOf = (a) => `${a.toLowerCase()}@x.test`;

/** Each person's role in each school (memberships). The first entry is their active school at the start. */
export const MEMBERS = {
  own: [["sA", "admin"], ["sB", "admin"], ["sC", "admin"], ["sS", "admin"], ["sZ", "admin"]],
  mx: [["sA", "admin"], ["sB", "teacher"]],
  ps: [["sB", "staff"], ["sA", "parent"]],
  ss: [["sC", "staff"], ["sA", "student"]],
  tw: [["sB", "teacher"], ["sC", "teacher"]],
  sw: [["sB", "student"], ["sA", "student"]],
  pw: [["sB", "parent"], ["sA", "parent"]],
};
for (const L of LETTERS) {
  MEMBERS[`admin${L}`] = [[`s${L}`, "admin"]];
  MEMBERS[`t${L}`] = [[`s${L}`, "teacher"]];
  MEMBERS[`s${L}1`] = [[`s${L}`, "student"]];
  MEMBERS[`s${L}2`] = [[`s${L}`, "student"]];
  MEMBERS[`p${L}`] = [[`s${L}`, "parent"]];
}
/** Is `who` a member of `school`? */
export const memberOf = (who, school) => (MEMBERS[who] ?? []).some(([s]) => s === school);

const TEACHER_OF = { cA1: "own", cA2: "tA", cB1: "tB", cB2: "mx", cC1: "tC", cC2: "tw" };
export const COURSES = Object.keys(TEACHER_OF);
const ENROL = [];
for (const L of LETTERS) ENROL.push([`c${L}1`, `s${L}1`], [`c${L}1`, `s${L}2`], [`c${L}2`, `s${L}1`]);
ENROL.push(["cA1", "ss"], ["cB1", "sw"], ["cA2", "sw"]);
const COLLECTED = { sA: 1000, sB: 2000, sC: 3000 }; // tuition received this month, per school
const CURRENCY = { sA: "usd", sB: "eur", sC: "usd" };

/** alias -> school id ("sA"...), for every school object in the world. Rows are judged by it. */
export const SCHOOL_OF = {};
const put = (alias, school) => { SCHOOL_OF[alias] = school; return alias; };

const day = (n) => new Date(Date.now() + n * 86400000).toISOString();
const today = new Date().toISOString().slice(0, 10);

export function seedObject() {
  const S = {
    schools: [
      { id: "sA", name: "Alpha", slug: "alpha", is_active: true, primary_color: "#aa2233", logo_url: "https://example.com/QX_A_logo.png", default_locale: "fr", tagline: "QX_A_tagline" },
      { id: "sB", name: "Beta", slug: "beta", is_active: true, primary_color: "#2244aa", default_locale: "en", tagline: "QX_B_tagline" },
      { id: "sC", name: "Gamma", slug: "gamma", is_active: true, tagline: "QX_C_tagline" },
      { id: "sS", name: "Sigma", slug: "sigma", is_active: false },
      { id: "sZ", name: "Zeta", slug: "zeta", is_active: true, deleted_at: day(-1) },
    ],
    profiles: [], school_memberships: [], programs: [], courses: [], course_enrollments: [], parent_student_links: [],
    assignments: [], quizzes: [], quiz_questions: [], course_modules: [], course_lessons: [], course_module_items: [], course_resources: [],
    announcements: [], forum_topics: [], forum_comments: [], video_sessions: [], attendance: [], submissions: [], quiz_attempts: [],
    notes: [], tuition_ledger_entries: [], manual_payment_reports: [], certificates: [], prior_course_grades: [], transcripts: [],
    internal_messages: [], assignment_extensions: [], notifications: [], student_applications: [], archived_course_grades: [],
    lesson_completions: [], attendance_alerts: [], chat_channels: [], chat_channel_members: [], chat_messages: [], school_resources: [],
    reminders: [], terms: [], question_banks: [], question_bank_questions: [], expenses: [], invitations: [], transcript_shares: [],
    tuition_plans: [], tuition_payments: [], chat_calls: [],
  };
  for (const s of S.schools) put(s.id, s.id);
  for (const [a, [first, last]] of Object.entries(NAMES)) {
    const [school, role] = MEMBERS[a][0];
    S.profiles.push({ id: a, role, school_id: school, first_name: first, last_name: last, email: emailOf(a), unique_student_id: `USID-${a}` });
    for (const [sch, r] of MEMBERS[a]) S.school_memberships.push({ user_id: a, school_id: sch, role: r });
  }
  for (const L of LETTERS) {
    const sch = `s${L}`;
    const admin = `admin${L}`;
    S.programs.push({ id: put(`prog${L}`, sch), school_id: sch, name: `QX_${L}_program`, code: `P${L}` });
    for (const n of [1, 2]) {
      const c = put(`c${L}${n}`, sch);
      S.courses.push({ id: c, school_id: sch, teacher_id: TEACHER_OF[c], program_id: n === 1 ? `prog${L}` : null, title: `QX_${L}_course${n}`, description: `QX_${L}_coursedesc${n}`, is_published: true });
      const T = TEACHER_OF[c];
      S.assignments.push({ id: put(`a_${c}`, sch), course_id: c, title: `QX_${L}_asg${n}`, description: `QX_${L}_asgdesc`, instructions: `QX_${L}_asginstr`, is_published: true, points_possible: 100, due_date: day(5) });
      S.quizzes.push({ id: put(`q_${c}`, sch), course_id: c, title: `QX_${L}_quiz${n}`, description: `QX_${L}_quizdesc`, is_published: true, created_by: T });
      S.quiz_questions.push({ id: put(`qq_${c}`, sch), quiz_id: `q_${c}`, question_text: `QX_${L}_qq`, question: `QX_${L}_qq`, question_type: "short_answer", type: "short_answer", points: 5, correct_answer: `QX_${L}_answer`, order_index: 0, sort_order: 0 });
      S.course_modules.push({ id: put(`m_${c}`, sch), course_id: c, title: `QX_${L}_mod`, is_published: true, position: 0, created_by: T });
      S.course_lessons.push({ id: put(`l_${c}`, sch), course_id: c, module_id: `m_${c}`, title: `QX_${L}_les`, body: `QX_${L}_lesbody`, is_published: true, created_by: T });
      S.course_module_items.push({ id: put(`mi_${c}`, sch), course_id: c, module_id: `m_${c}`, item_type: "lesson", lesson_id: `l_${c}`, position: 0 });
      S.course_resources.push({ id: put(`r_${c}`, sch), course_id: c, title: `QX_${L}_res`, resource_type: "link", external_url: `https://example.com/QX_${L}_resurl`, url: `https://example.com/QX_${L}_resurl`, is_published: true, uploaded_by: T });
      S.announcements.push({ id: put(`an_${c}`, sch), school_id: sch, course_id: c, title: `QX_${L}_courseann`, content: `QX_${L}_courseanntext`, posted_by: T });
      S.forum_topics.push({ id: put(`ft_${c}`, sch), school_id: sch, course_id: c, title: `QX_${L}_coursetopic`, content: `QX_${L}_topictext`, posted_by: T, author_id: T });
      S.forum_comments.push({ id: put(`fc_${c}`, sch), topic_id: `ft_${c}`, content: `QX_${L}_fcom`, posted_by: T, author_id: T });
      S.video_sessions.push({ id: put(`v_${c}`, sch), course_id: c, title: `QX_${L}_vid`, room_name: `QX_${L}_room${n}`, scheduled_at: day(0), started_at: day(0), is_active: true, created_by: T });
    }
    // School-wide content.
    S.announcements.push({ id: put(`an_${sch}`, sch), school_id: sch, course_id: null, title: `QX_${L}_ann`, content: `QX_${L}_anntext`, posted_by: admin });
    S.forum_topics.push({ id: put(`ft_${sch}`, sch), school_id: sch, title: `QX_${L}_topic`, content: `QX_${L}_topicbody`, posted_by: admin, author_id: admin });
    S.school_resources.push({ id: put(`sr_${sch}`, sch), school_id: sch, title: `QX_${L}_schoolres`, resource_type: "link", external_url: `https://example.com/QX_${L}_sr`, visible_to: ["admin", "teacher", "student", "staff"], uploaded_by: admin });
    S.terms.push({ id: put(`term_${sch}`, sch), school_id: sch, name: `QX_${L}_term`, start_date: today, end_date: day(90).slice(0, 10) });
    S.reminders.push({ id: put(`rem_${sch}`, sch), school_id: sch, created_by: admin, target_role: "teacher", message: `QX_${L}_reminder`, send_at: day(2), type: "admin_to_teacher" });
    S.question_banks.push({ id: put(`bank_${sch}`, sch), school_id: sch, course_id: `c${L}1`, name: `QX_${L}_bank`, created_by: TEACHER_OF[`c${L}1`] });
    S.question_bank_questions.push({ id: put(`bq_${sch}`, sch), bank_id: `bank_${sch}`, type: "short_answer", question: `QX_${L}_bankq`, correct_answer: "x", points: 1 });
    S.expenses.push({ id: put(`exp_${sch}`, sch), school_id: sch, description: `QX_${L}_expense`, amount_cents: 777, created_by: admin });
    S.invitations.push({ id: put(`inv_${sch}`, sch), school_id: sch, email: `invitee-${L.toLowerCase()}@x.test`, role: "student", token: `tok-inv-${L}`, invited_by: admin, status: "pending", first_name: `QX_${L}_invitee` });
    S.tuition_plans.push({ id: put(`tpl_${sch}`, sch), school_id: sch, course_id: `c${L}2`, amount_cents: 5000, currency: CURRENCY[sch], pricing_note: `QX_${L}_pricing` });
    S.tuition_payments.push({ id: put(`tp_${sch}`, sch), school_id: sch, student_id: `s${L}1`, tuition_plan_id: `tpl_${sch}`, course_id: `c${L}2`, amount_cents: 5000, currency: CURRENCY[sch], payment_method: "full", status: "pending" });
    S.tuition_ledger_entries.push({ id: put(`le_${sch}`, sch), school_id: sch, student_id: `s${L}1`, amount_cents: COLLECTED[sch], currency: CURRENCY[sch], kind: "payment", method: "cash", note: `QX_${L}_ledger`, receipt_number: `R-${L}`, recorded_by: admin });
    S.manual_payment_reports.push({ id: put(`zr_${sch}`, sch), school_id: sch, method: "zelle", payer_id: `s${L}1`, student_id: `s${L}1`, purpose: "tuition", amount_cents: 1234, memo_code: `MEMO${L}123`, note: `QX_${L}_zelle`, status: "pending" });
    S.certificates.push({ id: put(`cert_${sch}`, sch), school_id: sch, student_id: `s${L}1`, verification_code: `VC-${L}`, student_name: NAMES[`s${L}1`].join(" "), school_name: SCHOOL_NAMES[sch], title: `QX_${L}_cert`, issue_method: "manual", status: "valid" });
    S.prior_course_grades.push({ id: put(`prior_${sch}`, sch), school_id: sch, student_id: `s${L}1`, student_key: `s${L}1`, course_title: `QX_${L}_prior`, course_key: `k-${L}`, term_name: "Fall", term_key: "fall", final_percent: 90, source: "manual" });
    S.archived_course_grades.push({ id: put(`arch_${sch}`, sch), school_id: sch, student_id: `s${L}1`, course_id_snapshot: `00000000-0000-4000-8000-00000000099${LETTERS.indexOf(L)}`, course_title: `QX_${L}_arch`, final_percent: 70 });
    S.internal_messages.push({ id: put(`im_${sch}`, sch), school_id: sch, from_user_id: admin, to_user_id: "own", subject: `QX_${L}_dmsubj`, body: `QX_${L}_dm` });
    S.internal_messages.push({ id: put(`im2_${sch}`, sch), school_id: sch, from_user_id: "own", to_user_id: `t${L}`, subject: `QX_${L}_ownsubj`, body: `QX_${L}_owndm` });
    S.notes.push({ id: put(`note_own_${sch}`, sch), school_id: sch, owner_id: "own", title: `QX_${L}_ownnote`, content: `QX_${L}_ownnotetext` });
    S.notes.push({ id: put(`note_s_${sch}`, sch), school_id: sch, owner_id: `s${L}1`, title: `QX_${L}_studnote`, content: "x" });
    for (const n of [1, 2]) {
      S.student_applications.push({ id: put(`app_${sch}_${n}`, sch), school_id: sch, program_id: `prog${L}`, applicant_id: `s${L}${n}`, status: "under_review", notes: `QX_${L}_appnote`, applicant_message: `QX_${L}_appmsg` });
    }
    S.transcript_shares.push({ id: put(`share_${sch}`, sch), student_id: `s${L}1`, school_id: sch, code_hash: `hash-share-${L}`, label: `QX_${L}_sharelabel`, expires_at: day(7), created_by: admin });
    // Chat: the school's General channel (everyone), a staff group with the owner, a DM owner <-> second admin.
    S.chat_channels.push(
      { id: put(`chGen_${sch}`, sch), school_id: sch, name: "General", type: "public", created_by: admin },
      { id: put(`chGrp_${sch}`, sch), school_id: sch, name: `QX_${L}_group`, type: "private", created_by: admin },
      { id: put(`chDM_${sch}`, sch), school_id: sch, name: "dm", type: "direct", created_by: "own" },
    );
    for (const p of Object.keys(MEMBERS).filter((p) => memberOf(p, sch))) S.chat_channel_members.push({ channel_id: `chGen_${sch}`, user_id: p });
    for (const p of ["own", admin, `t${L}`]) S.chat_channel_members.push({ channel_id: `chGrp_${sch}`, user_id: p });
    for (const p of ["own", admin]) S.chat_channel_members.push({ channel_id: `chDM_${sch}`, user_id: p });
    S.chat_messages.push(
      { id: put(`msg_gen_${sch}`, sch), channel_id: `chGen_${sch}`, sender_id: admin, content: `QX_${L}_chat` },
      { id: put(`msg_grp_${sch}`, sch), channel_id: `chGrp_${sch}`, sender_id: admin, content: `QX_${L}_groupchat`, attachment_url: `chGrp/QX_${L}_file.pdf`, attachment_name: `QX_${L}_file.pdf` },
      { id: put(`msg_dm_${sch}`, sch), channel_id: `chDM_${sch}`, sender_id: admin, content: `QX_${L}_dmchat` },
    );
    S.chat_calls.push({ id: put(`call_${sch}`, sch), channel_id: `chGrp_${sch}`, jitsi_room: `QX_${L}_jitsi`, status: "active", started_by: admin });
    S.parent_student_links.push({ id: put(`link_${sch}`, sch), parent_id: `p${L}`, student_id: `s${L}1` });
  }
  S.parent_student_links.push({ id: put("link_ps", "sA"), parent_id: "ps", student_id: "sA1" });
  S.parent_student_links.push({ id: put("link_pwB", "sB"), parent_id: "pw", student_id: "sB2" }, { id: put("link_pwA", "sA"), parent_id: "pw", student_id: "sA2" });

  // People's own work in each course.
  for (const [c, s] of ENROL) {
    const sch = SCHOOL_OF[c];
    const L = sch.slice(1);
    const T = TEACHER_OF[c];
    S.course_enrollments.push({ course_id: c, student_id: s, status: "active" });
    S.submissions.push({ id: put(`sub_${s}_${c}`, sch), assignment_id: `a_${c}`, student_id: s, content: `QX_${L}_sub`, grade: 81, raw_grade: 81, status: "graded", feedback: `QX_${L}_fb`, graded_by: T, graded_at: day(-1), submitted_at: day(-2), file_url: `a_${c}/${s}/QX_${L}_subfile.pdf`, file_name: `QX_${L}_subfile.pdf` });
    S.attendance.push({ id: put(`att_${s}_${c}`, sch), course_id: c, student_id: s, session_date: today, status: "absent", note: `QX_${L}_attnote`, marked_by: T });
    S.quiz_attempts.push({ id: put(`qa_${s}_${c}`, sch), quiz_id: `q_${c}`, student_id: s, status: "graded", score: 55, earned_points: 2, total_points: 5, attempt_number: 1, submitted_at: day(-1), answers: { [`qq_${c}`]: `QX_${L}_quizans` } });
    S.assignment_extensions.push({ id: put(`ext_${s}_${c}`, sch), assignment_id: `a_${c}`, student_id: s, extended_due_at: day(9), reason: `QX_${L}_ext`, granted_by: T });
    S.lesson_completions.push({ id: put(`lc_${s}_${c}`, sch), lesson_id: `l_${c}`, course_id: c, student_id: s });
    S.attendance_alerts.push({ id: put(`aa_${s}_${c}`, sch), school_id: sch, course_id: c, student_id: s, condition: "below_threshold", value: 10, threshold: 80 });
    S.transcripts.push({ id: put(`tr_${s}_${c}`, sch), student_id: s, school_id: sch, course_id: c, assignment_id: `a_${c}`, submission_id: `sub_${s}_${c}`, grade: 81, feedback: `QX_${L}_trfb`, graded_at: day(-1) });
  }
  // The owner's notifications: one per school (notifications are per account).
  for (const L of LETTERS) S.notifications.push({ id: `nt_own_${L}`, user_id: "own", title: `QX_${L}_notif`, body: "x", type: "info" });
  return S;
}

/** Pending applications per school in the seed (all under review). */
export const PENDING_APPLICATIONS = { sA: 2, sB: 2, sC: 2 };
/** Students / teachers per school by membership. */
export const HEADCOUNT = {
  sA: { students: 4, teachers: 1 }, // sA1, sA2, ss, sw; tA (own and mx are admins there)
  sB: { students: 3, teachers: 3 }, // sB1, sB2, sw; tB, mx, tw
  sC: { students: 2, teachers: 2 }, // sC1, sC2; tC, tw
};
export { COLLECTED, CURRENCY };

/** The parent links in the seed: parent -> children. */
const CHILDREN = { ps: ["sA1"], pw: ["sB2", "sA2"] };
for (const L of LETTERS) CHILDREN[`p${L}`] = [`s${L}1`];

/**
 * The ids of school X's objects, under every name a route reads. With a
 * reader, the objects they have a real tie to in X: the course they teach or
 * take there, their child there. That is where a route that forgets the
 * active school would let them in (teacher of record, enrolment, parent link).
 */
export function idsOf(L, reader = null) {
  const sch = `s${L}`;
  const inX = (c) => SCHOOL_OF[c] === sch;
  const child = (CHILDREN[reader] ?? []).find((k) => (MEMBERS[k] ?? []).some(([s]) => s === sch));
  const c =
    COURSES.find((x) => inX(x) && TEACHER_OF[x] === reader) ??
    ENROL.find(([x, s]) => inX(x) && s === reader)?.[0] ??
    ENROL.find(([x, s]) => inX(x) && s === child)?.[0] ??
    `c${L}1`;
  const st = child ?? (ENROL.some(([x, s]) => inX(x) && s === reader) ? reader : `s${L}1`);
  return {
    L, school: sch, course: c, student: st, parent: `p${L}`, teacher: `t${L}`, admin: `admin${L}`, program: `prog${L}`,
    assignment: `a_${c}`, quiz: `q_${c}`, question: `qq_${c}`, module: `m_${c}`, moduleItem: `mi_${c}`, lesson: `l_${c}`, resource: `r_${c}`,
    announcement: `an_${sch}`, topic: `ft_${sch}`, comment: `fc_${c}`, channel: `chGrp_${sch}`, chatMsg: `msg_grp_${sch}`,
    submission: `sub_${st}_${c}`, attempt: `qa_${st}_${c}`, entry: `le_${sch}`, note: `note_own_${sch}`, certificate: `cert_${sch}`,
    application: `app_${sch}_1`, prior: `prior_${sch}`, internalMsg: `im_${sch}`, video: `v_${c}`, zelle: `zr_${sch}`, share: `share_${sch}`,
    bank: `bank_${sch}`, bankQ: `bq_${sch}`, term: `term_${sch}`, reminder: `rem_${sch}`, schoolRes: `sr_${sch}`, invitation: `inv_${sch}`,
    expense: `exp_${sch}`, plan: `tp_${sch}`, tuitionPlan: `tpl_${sch}`, slug: { A: "alpha", B: "beta", C: "gamma" }[L], call: `call_${sch}`,
    link: `link_${sch}`,
  };
}

/** Fills a route's :params with school X's ids, picking by the segment before each one. */
export function fillPath(route, V) {
  return route.replace(/\/([a-z-]+)\/:(\w+)/g, (_, seg, param) => {
    let id;
    if (/^course_?[iI]d$/.test(param)) id = V.course;
    else if (/student_?[iI]d|userId|childId/.test(param)) id = V.student;
    else if (param === "schoolId") id = V.school;
    else if (param === "programId") id = V.program;
    else if (param === "entryId") id = V.entry;
    else if (param === "topicId") id = V.topic;
    else if (param === "commentId") id = V.comment;
    else if (param === "channelId") id = V.channel;
    else if (param === "messageId") id = V.chatMsg;
    else if (param === "assignmentId") id = V.assignment;
    else if (param === "aid") id = V.attempt;
    else if (param === "qid") id = seg === "questions" ? V.bankQ : V.question;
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
        "tuition-payments": V.plan, "tuition-plans": V.tuitionPlan, ledger: V.entry, receipts: V.entry, "chat-calls": V.call, comments: V.comment,
        channels: V.channel, parents: V.parent, teachers: V.teacher,
      };
      id = byseg[seg] ?? "00000000-0000-4000-8000-000000000777";
    } else id = "00000000-0000-4000-8000-000000000778";
    return `/${seg}/${id}`;
  });
}

/** Query string naming school X's objects under every name routes read. */
export function probeQuery(V) {
  const q = {
    courseId: V.course, course_id: V.course, course_ids: V.course, studentId: V.student, student_id: V.student, userId: V.student, user_id: V.student,
    childId: V.student, schoolId: V.school, school_id: V.school, programId: V.program, program_id: V.program, assignment_id: V.assignment,
    assignmentId: V.assignment, quizId: V.quiz, channelId: V.channel, topicId: V.topic, termId: V.term,
  };
  return Object.entries(q).map(([k, v]) => `${k}=${v}`).join("&");
}

/** A write body naming school X's objects under every name routes read. */
export function probeBody(V) {
  return {
    studentId: V.student, student_id: V.student, userId: V.student, user_id: V.student, studentIds: [V.student], ids: [V.student], memberIds: [V.student, V.teacher],
    parentId: V.parent, teacherId: V.teacher, courseId: V.course, course_id: V.course, courseIds: [V.course], assignmentId: V.assignment, quizId: V.quiz,
    lessonId: V.lesson, moduleId: V.module, channelId: V.channel, programId: V.program, program_id: V.program, schoolId: V.school, school_id: V.school,
    topicId: V.topic, entryId: V.entry, submissionId: V.submission, attemptId: V.attempt, noteId: V.note, messageId: V.chatMsg, termId: V.term,
    to_user_id: V.student, toUserId: V.student, recipientId: V.student, mentionIds: [V.student], mentions: [V.student], applicationId: V.application,
    content: "QX_attack_content", title: "QX_attack_title", name: "QX_attack_name", message: "QX_attack_msg", body: "QX_attack_body", subject: "QX_attack_subj",
    description: "QX_attack_desc", status: "present", grade: 100, score: 100, feedback: "QX_attack_fb", date: new Date().toISOString().slice(0, 10),
    entries: [{ studentId: V.student, status: "absent" }], role: "teacher", email: "attacker-probe@x.test", firstName: "Pwned", first_name: "Pwned",
    enabled: true, isPublished: true, amountCents: 100, kind: "payment", method: "cash", purpose: "tuition", memoCode: "ABCD1234", note: "QX_attack_note",
    answers: {}, emoji: "+1", reaction: "like", watchedSeconds: 10, durationSeconds: 100, extendedDueAt: new Date(Date.now() + 9 * 86400000).toISOString(),
    confirmCount: 1, permission: "edit", type: "private", visibility: "all", expiresInDays: 7, isAnswer: true, archived: true, locale: "fr",
    points: 10, code: "QXA", target_role: "teacher", send_at: new Date(Date.now() + 86400000).toISOString(), amount_cents: 100,
  };
}
