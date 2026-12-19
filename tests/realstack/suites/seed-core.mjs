// The core seed (two schools, admins, teachers, students, parents, courses, enrolments).
export const seedObject = () => ({
    schools: [
      { id: "sA", name: "Alpha", slug: "alpha", is_active: true, default_locale: "en" },
      { id: "sB", name: "Beta", slug: "beta", is_active: true },
    ],
    profiles: [
      { id: "adminA", role: "admin", school_id: "sA", first_name: "Ada", last_name: "Admin", email: "adminA@x.test" },
      { id: "adminB", role: "admin", school_id: "sB", first_name: "Bea", last_name: "Admin", email: "adminB@x.test" },
      { id: "tA", role: "teacher", school_id: "sA", first_name: "Tom", last_name: "Teach", email: "tA@x.test" },
      { id: "tA2", role: "teacher", school_id: "sA", first_name: "Tia", last_name: "Other", email: "tA2@x.test" },
      { id: "tB", role: "teacher", school_id: "sB", first_name: "Tim", last_name: "Beta", email: "tB@x.test" },
      { id: "s1", role: "student", school_id: "sA", first_name: "Sam", last_name: "One", email: "s1@x.test", locale: "fr" },
      { id: "s2", role: "student", school_id: "sA", first_name: "Sue", last_name: "Two", email: "s2@x.test" },
      { id: "s3", role: "student", school_id: "sA", first_name: "Sid", last_name: "NotEnrolled", email: "s3@x.test" },
      { id: "sDrop", role: "student", school_id: "sA", first_name: "Dee", last_name: "Dropped", email: "sd@x.test" },
      { id: "sB1", role: "student", school_id: "sB", first_name: "Bo", last_name: "Beta", email: "sb1@x.test" },
      { id: "p1", role: "parent", school_id: "sA", first_name: "Pat", last_name: "Parent", email: "p1@x.test", locale: "pt" },
      { id: "p2", role: "parent", school_id: "sA", first_name: "Pia", last_name: "Unlinked", email: "p2@x.test" },
    ],
    courses: [
      { id: "cA", school_id: "sA", teacher_id: "tA", title: "Biology", is_published: true },
      { id: "cA2", school_id: "sA", teacher_id: "tA2", title: "History", is_published: true },
      { id: "cB", school_id: "sB", teacher_id: "tB", title: "Beta Course", is_published: true },
    ],
    course_enrollments: [
      { course_id: "cA", student_id: "s1", status: "active" },
      { course_id: "cA", student_id: "s2", status: "active" },
      { course_id: "cA", student_id: "sDrop", status: "dropped" },
      { course_id: "cA2", student_id: "s1", status: "active" },
      { course_id: "cB", student_id: "sB1", status: "active" },
    ],
    parent_student_links: [{ id: "l1", parent_id: "p1", student_id: "s1" }],
    assignments: [], submissions: [], transcripts: [], notifications: [], quizzes: [], quiz_questions: [], quiz_attempts: [],
  });
