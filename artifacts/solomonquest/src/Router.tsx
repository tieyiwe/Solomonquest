import { reportLiveSessionJoin } from "@/lib/attendance";
import { t } from "@/i18n";
import { Suspense, useEffect, useState } from "react";
import { lazyPage } from "@/lib/lazyPage";
import { supabase } from "@/lib/supabase";
import { Link, Switch, Route, useParams, useLocation } from "wouter";
import { ProtectedRoute } from "@/components/layout/ProtectedRoute";
import { FeatureGate } from "@/components/layout/FeatureOff";
import { LoadFailed } from "@/components/common/States";
import { Button } from "@/components/ui/button";
const NotFound = lazyPage(() => import("@/pages/not-found"));

const Home = lazyPage(() => import("@/pages/Home"));
const Login = lazyPage(() => import("@/pages/auth/Login"));
const Register = lazyPage(() => import("@/pages/auth/Register"));
const OnboardingSetup = lazyPage(() => import("@/pages/onboarding/OnboardingSetup"));
const VerifyEmail = lazyPage(() => import("@/pages/auth/VerifyEmail"));
const AcceptTransfer = lazyPage(() => import("@/pages/ownership/AcceptTransfer"));
const OnboardingJoin = lazyPage(() => import("@/pages/onboarding/OnboardingJoin"));
const SchoolPublicPage = lazyPage(() => import("@/pages/school/SchoolPublicPage"));
const SchoolApply = lazyPage(() => import("@/pages/school/SchoolApply"));
const SchoolDonate = lazyPage(() => import("@/pages/school/SchoolDonate"));
const AdminGiving = lazyPage(() => import("@/pages/admin/AdminGiving"));
const SchoolEnroll = lazyPage(() => import("@/pages/school/SchoolEnroll"));

const AdminOverview = lazyPage(() => import("@/pages/admin/AdminOverview"));
const AdminUsers = lazyPage(() => import("@/pages/admin/AdminUsers"));
const AdminCourses = lazyPage(() => import("@/pages/admin/AdminCourses"));
const AdminCourseModules = lazyPage(() => import("@/pages/admin/AdminCourseModules"));
const AdminTuition = lazyPage(() => import("@/pages/admin/AdminTuition"));
const AdminAccounting = lazyPage(() => import("@/pages/admin/AdminAccounting"));
const AdminPrograms = lazyPage(() => import("@/pages/admin/AdminPrograms"));
const AdminTerms = lazyPage(() => import("@/pages/admin/AdminTerms"));
const AdminAdmissions = lazyPage(() => import("@/pages/admin/AdminAdmissions"));
const AdminWaitlist = lazyPage(() => import("@/pages/admin/AdminWaitlist"));
const AdminAdmissionSettings = lazyPage(() => import("@/pages/admin/AdminAdmissionSettings"));
const ApplicationStatus = lazyPage(() => import("@/pages/school/ApplicationStatus"));
const GuestApplicationStatus = lazyPage(() => import("@/pages/school/GuestApplicationStatus"));
const AdminSettings = lazyPage(() => import("@/pages/admin/AdminSettings"));
const AdminAnalytics = lazyPage(() => import("@/pages/admin/AdminAnalytics"));
const AdminActivity = lazyPage(() => import("@/pages/admin/AdminActivity"));
const AdminResources = lazyPage(() => import("@/pages/admin/AdminResources"));
const AdminReminders = lazyPage(() => import("@/pages/admin/AdminReminders"));
const AdminSchoolBranding = lazyPage(() => import("@/pages/admin/AdminSchoolBranding"));
const AdminMySchools = lazyPage(() => import("@/pages/admin/AdminMySchools"));

const TeacherOverview = lazyPage(() => import("@/pages/teacher/TeacherOverview"));
const TeacherCourseDetail = lazyPage(() => import("@/pages/teacher/TeacherCourseDetail"));
const TeacherAssignments = lazyPage(() => import("@/pages/teacher/TeacherAssignments"));
const TeacherGradebook = lazyPage(() => import("@/pages/teacher/TeacherGradebook"));
const TeacherQuizBuilder = lazyPage(() => import("@/pages/teacher/TeacherQuizBuilder"));
const TeacherAnalytics = lazyPage(() => import("@/pages/teacher/TeacherAnalytics"));
const TeacherAttendance = lazyPage(() => import("@/pages/teacher/TeacherAttendance"));
const TeacherReminders = lazyPage(() => import("@/pages/teacher/TeacherReminders"));
const CalendarPage = lazyPage(() => import("@/pages/calendar/CalendarPage"));
const SchoolResources = lazyPage(() => import("@/pages/resources/SchoolResources"));
const MyTerms = lazyPage(() => import("@/pages/terms/MyTerms"));
const TeacherResources = lazyPage(() => import("@/pages/teacher/TeacherResources"));

const ParentOverview = lazyPage(() => import("@/pages/parent/ParentOverview"));
const ParentTuition = lazyPage(() => import("@/pages/parent/ParentTuition"));
const ReceiptPage = lazyPage(() => import("@/pages/receipts/ReceiptPage"));

const StudentOverview = lazyPage(() => import("@/pages/student/StudentOverview"));
const StudentCourseDetail = lazyPage(() => import("@/pages/student/StudentCourseDetail"));
const StudentAssignments = lazyPage(() => import("@/pages/student/StudentAssignments"));
const StudentQuizTake = lazyPage(() => import("@/pages/student/StudentQuizTake"));
const StudentTranscript = lazyPage(() => import("@/pages/student/StudentTranscript"));
const StudentQuizzes = lazyPage(() => import("@/pages/student/StudentQuizzes"));
const StudentTuition = lazyPage(() => import("@/pages/student/StudentTuition"));
const TranscriptVerifyPage = lazyPage(() => import("@/pages/transcripts/TranscriptVerifyPage"));
const StudentProfilePage = lazyPage(() => import("@/pages/dashboard/StudentProfilePage"));
const MyProfilePage = lazyPage(() => import("@/pages/profile/MyProfilePage"));

const ChatPage = lazyPage(() => import("@/pages/chat/ChatPage"));
const ForumPage = lazyPage(() => import("@/pages/forum/ForumPage"));
const ForumTopicPage = lazyPage(() => import("@/pages/forum/ForumTopicPage"));
const NotificationPreferences = lazyPage(() => import("@/pages/settings/NotificationPreferences"));
const NotificationsPage = lazyPage(() => import("@/pages/notifications/NotificationsPage"));
const MessagesPage = lazyPage(() => import("@/pages/messages/MessagesPage"));
const SuperAdminDashboard = lazyPage(() => import("@/pages/super-admin/SuperAdminDashboard"));
const AdminDangerZone = lazyPage(() => import("@/pages/admin/AdminDangerZone"));
const AdminDeletedWork = lazyPage(() => import("@/pages/admin/AdminDeletedWork"));
const SchoolRecordsPage = lazyPage(() => import("@/pages/records/SchoolRecordsPage"));
const AdminAuditLog = lazyPage(() => import("@/pages/admin/AdminAuditLog"));
const AdminStudentTranscript = lazyPage(() => import("@/pages/admin/AdminStudentTranscript"));
const AcceptInvitePage = lazyPage(() => import("@/pages/auth/AcceptInvitePage"));
const ResetPassword = lazyPage(() => import("@/pages/auth/ResetPassword"));
const HelpPage = lazyPage(() => import("@/pages/HelpPage"));
const AtRiskStudents = lazyPage(() => import("@/pages/reports/AtRiskStudents"));
const StudentProgressReport = lazyPage(() => import("@/pages/reports/StudentProgressReport"));
const AdminCertificates = lazyPage(() => import("@/pages/admin/AdminCertificates"));
const AdminBulkImport = lazyPage(() => import("@/pages/admin/AdminBulkImport"));
const AdminParentDigest = lazyPage(() => import("@/pages/admin/AdminParentDigest"));
const QuestionBanksPage = lazyPage(() => import("@/pages/question-banks/QuestionBanksPage"));
const StudentCertificates = lazyPage(() => import("@/pages/student/StudentCertificates"));
const CertificatePage = lazyPage(() => import("@/pages/certificates/CertificatePage"));
const VerifyCertificatePage = lazyPage(() => import("@/pages/certificates/VerifyCertificatePage"));
const HelpSessionsPage = lazyPage(() => import("@/pages/help-sessions/HelpSessionsPage"));
const SopHubPage = lazyPage(() => import("@/pages/sops/SopHubPage"));


function StudentVideoSession() {
  const params = useParams<{ id: string }>();
  const courseId = params.id;
  // Join the room of the course's *active* session (POST /video/sessions
  // names it "solomonquest-<id>-<timestamp>"). This page used to embed a
  // made-up "solomonquest-course-<id>" room, so a student opening it sat in
  // an empty room while the class ran elsewhere.
  const [room, setRoom] = useState<string | null | undefined>(undefined);
  // A read that failed is not "no class": the class may well be running.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setRoom(undefined);
    setFailed(false);
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const res = await fetch(`/api/video/sessions?course_id=${encodeURIComponent(courseId ?? "")}`, {
          headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
        });
        if (!res.ok && res.status !== 403 && res.status !== 404) throw new Error();
        const data = res.ok ? await res.json() : null;
        if (!cancelled) setRoom(data?.is_active && data?.room_name ? data.room_name : null);
        // Opening the class records attendance for an enrolled student.
        if (!cancelled && data?.is_active && data?.id) void reportLiveSessionJoin(data.id);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => { cancelled = true; };
  }, [courseId, attempt]);

  return (
    <main className="min-h-screen flex flex-col items-center justify-center bg-background p-8">
      <h1 className="text-2xl font-bold mb-4">{t("course.detail.liveVideoClass")}</h1>
      {failed ? (
        <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />
      ) : room === undefined ? (
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" role="status" aria-label={t("common.loading")} />
      ) : room === null ? (
        <p className="text-muted-foreground text-center" data-testid="no-live-class">{t("student.course.noSessionHint")}</p>
      ) : (
        <div className="w-full max-w-4xl aspect-video bg-muted rounded-xl flex items-center justify-center border">
          <iframe
            src={`https://meet.jit.si/${room}`}
            allow="camera; microphone; fullscreen; display-capture"
            className="w-full h-full rounded-xl"
            title={t("course.detail.liveVideoClass")}
          />
        </div>
      )}
      <Button asChild variant="outline" className="mt-6">
        <Link href={courseId ? `/dashboard/student/courses/${courseId}` : "/"}>{t("common.back")}</Link>
      </Button>
    </main>
  );
}

/**
 * Top-level path segments that belong to the app itself (or are obvious
 * app-ish words), never to a school. The root /:slug routes below are a
 * catch-all placed after every specific route, so they can't shadow a real
 * route that is registered above them — this list additionally makes paths
 * like /login, /dashboard or /transcripts (which aren't routes here) render
 * a real 404 instead of a "school not found" page, and keeps any future
 * school slug from masquerading as an app page.
 */
const RESERVED_ROOT_SEGMENTS = new Set([
  "api", "auth", "login", "logout", "register", "signup", "onboarding",
  "schools", "dashboard", "admin", "super_admin", "teacher", "student", "parent",
  "chat", "forum", "invite", "messages", "calendar", "settings", "notifications",
  "profile", "transcript", "transcripts", "help", "assets", "static", "reports", "school-records",
  "verify", "certificates", "applications", "sops", "receipts", "help-sessions", "verify-email", "ownership-transfer",
]);

function RootSchoolRoute({ apply = false, enroll = false, donate = false }: { apply?: boolean; enroll?: boolean; donate?: boolean }) {
  const params = useParams<{ slug: string }>();
  const slug = (params.slug ?? "").toLowerCase();
  if (!slug || RESERVED_ROOT_SEGMENTS.has(slug)) return <NotFound />;
  if (enroll) return <SchoolEnroll />;
  if (donate) return <SchoolDonate />;
  return apply ? <SchoolApply /> : <SchoolPublicPage />;
}

const LoadingFallback = () => (
  <div className="min-h-screen flex items-center justify-center">
    <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
  </div>
);

export function Router() {
  return (
    <Suspense fallback={<LoadingFallback />}>
      <Switch>
        <Route path="/" component={Home} />
        <Route path="/auth/login" component={Login} />
        <Route path="/auth/register" component={Register} />
        <Route path="/auth/reset-password"><ResetPassword /></Route>

        <Route path="/verify-email">
          <ProtectedRoute><VerifyEmail /></ProtectedRoute>
        </Route>
        <Route path="/ownership-transfer/:id">
          <ProtectedRoute><AcceptTransfer /></ProtectedRoute>
        </Route>
        <Route path="/onboarding/setup">
          <ProtectedRoute><OnboardingSetup /></ProtectedRoute>
        </Route>
        <Route path="/onboarding/join" component={OnboardingJoin} />

        <Route path="/schools/:slug" component={SchoolPublicPage} />
        <Route path="/schools/:slug/apply" component={SchoolApply} />
        <Route path="/schools/:slug/donate" component={SchoolDonate} />
        <Route path="/schools/:slug/enroll/:courseId" component={SchoolEnroll} />

        {/* Admin Routes */}
        <Route path="/dashboard/admin">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminOverview /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/schools">
          <ProtectedRoute allowedRoles={["admin"]}><AdminMySchools /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/users">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminUsers /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/courses/:id/modules">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminCourseModules /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/courses">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminCourses /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/programs">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminPrograms /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/tuition">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminTuition /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/accounting">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminAccounting /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/giving">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminGiving /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/terms">
          <ProtectedRoute allowedRoles={["admin", "super_admin", "staff"]}><FeatureGate feature="terms"><AdminTerms /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/admissions">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminAdmissions /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/admissions/waitlist">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminWaitlist /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/admissions/settings">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminAdmissionSettings /></ProtectedRoute>
        </Route>
        {/* An application made without an account: its private link (#token) from the "received" email. */}
        <Route path="/applications/status" component={GuestApplicationStatus} />
        {/* An applicant's own application: status + "Pay now" for an application fee (Stripe returns here). */}
        <Route path="/applications/:id">
          <ProtectedRoute><ApplicationStatus /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/resources">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminResources /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/activity">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminActivity /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/analytics">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminAnalytics /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/reminders">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminReminders /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/settings">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminSettings /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/branding">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminSchoolBranding /></ProtectedRoute>
        </Route>

        {/* Teacher Routes */}
        <Route path="/dashboard/teacher">
          <ProtectedRoute allowedRoles={["teacher"]}><TeacherOverview /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/teacher/courses/:id">
          <ProtectedRoute allowedRoles={["teacher"]}><TeacherCourseDetail /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/teacher/courses/:id/assignments">
          <ProtectedRoute allowedRoles={["teacher"]}><FeatureGate feature="assignments"><TeacherAssignments /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/teacher/gradebook">
          <ProtectedRoute allowedRoles={["teacher"]}><FeatureGate feature="grades"><TeacherGradebook /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/teacher/assignments">
          <ProtectedRoute allowedRoles={["teacher"]}><FeatureGate feature="assignments"><TeacherAssignments /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/teacher/quiz-builder">
          <ProtectedRoute allowedRoles={["teacher"]}><FeatureGate feature="quizzes"><TeacherQuizBuilder /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/teacher/analytics">
          <ProtectedRoute allowedRoles={["teacher"]}><FeatureGate feature="reports"><TeacherAnalytics /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/teacher/attendance">
          <ProtectedRoute allowedRoles={["teacher"]}><FeatureGate feature="attendance"><TeacherAttendance /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/teacher/reminders">
          <ProtectedRoute allowedRoles={["teacher"]}><FeatureGate feature="reminders"><TeacherReminders /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/teacher/terms">
          <ProtectedRoute allowedRoles={["teacher"]}><MyTerms /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/student/terms">
          <ProtectedRoute allowedRoles={["student"]}><MyTerms /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/teacher/resources">
          <ProtectedRoute allowedRoles={["teacher"]}><FeatureGate feature="resources"><TeacherResources /></FeatureGate></ProtectedRoute>
        </Route>

        {/* Student Routes */}
        <Route path="/dashboard/student">
          <ProtectedRoute allowedRoles={["student", "staff"]}><StudentOverview /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/student/courses/:id">
          <ProtectedRoute allowedRoles={["student", "staff"]}><StudentCourseDetail /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/student/assignments">
          <ProtectedRoute allowedRoles={["student", "staff"]}><FeatureGate feature="assignments"><StudentAssignments /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/student/quiz/:id">
          <ProtectedRoute allowedRoles={["student", "staff"]}><FeatureGate feature="quizzes"><StudentQuizTake /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/student/quizzes">
          <ProtectedRoute allowedRoles={["student", "staff"]}><FeatureGate feature="quizzes"><StudentQuizzes /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/student/tuition">
          <ProtectedRoute allowedRoles={["student", "staff"]}><StudentTuition /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/student/quizzes/:id">
          <ProtectedRoute allowedRoles={["student", "staff"]}><FeatureGate feature="quizzes"><StudentQuizTake /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/student/transcript">
          <ProtectedRoute allowedRoles={["student", "staff"]}><FeatureGate feature="grades"><StudentTranscript /></FeatureGate></ProtectedRoute>
        </Route>

        {/* Teacher Quiz Route */}
        <Route path="/dashboard/teacher/quizzes">
          <ProtectedRoute allowedRoles={["teacher"]}><FeatureGate feature="quizzes"><TeacherQuizBuilder /></FeatureGate></ProtectedRoute>
        </Route>

        {/* Parent/Guardian Routes */}
        <Route path="/dashboard/parent">
          <ProtectedRoute allowedRoles={["parent"]}><ParentOverview /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/parent/tuition">
          <ProtectedRoute allowedRoles={["parent"]}><ParentTuition /></ProtectedRoute>
        </Route>

        {/* Tuition receipt (admin of the school, the student, or a linked parent; the API checks) */}
        <Route path="/receipts/:id">
          <ProtectedRoute><ReceiptPage /></ProtectedRoute>
        </Route>

        {/* Chat & Forum Routes */}
        <Route path="/chat">
          <ProtectedRoute><FeatureGate feature="chat"><ChatPage /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/forum">
          <ProtectedRoute><FeatureGate feature="forum"><ForumPage /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/forum/topics/:id">
          <ProtectedRoute><FeatureGate feature="forum"><ForumTopicPage /></FeatureGate></ProtectedRoute>
        </Route>

        {/* Invite Accept Route */}
        <Route path="/invite/:token" component={AcceptInvitePage} />

        {/* Student Video Route */}
        <Route path="/dashboard/student/courses/:id/video">
          <ProtectedRoute allowedRoles={["student", "staff", "teacher", "admin", "super_admin"]}>
            <FeatureGate feature="video"><StudentVideoSession /></FeatureGate>
          </ProtectedRoute>
        </Route>

        {/* Messages Route */}
        <Route path="/messages">
          <ProtectedRoute><FeatureGate feature="messages"><MessagesPage /></FeatureGate></ProtectedRoute>
        </Route>

        <Route path="/help-sessions">
          <ProtectedRoute allowedRoles={["admin", "teacher", "staff", "student", "parent"]}><HelpSessionsPage /></ProtectedRoute>
        </Route>

        {/* What the school shares with everyone, teachers or students; a notice opens one of them here. */}
        <Route path="/resources">
          <ProtectedRoute><FeatureGate feature="resources"><SchoolResources /></FeatureGate></ProtectedRoute>
        </Route>

        {/* Calendar Route — assignment due dates, live sessions, reminders in one feed */}
        <Route path="/calendar">
          <ProtectedRoute><FeatureGate feature="calendar"><CalendarPage /></FeatureGate></ProtectedRoute>
        </Route>

        {/* Super Admin Routes */}
        <Route path="/super_admin">
          <ProtectedRoute allowedRoles={["super_admin", "platform_supervisor"]}><SuperAdminDashboard /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/danger-zone">
          <ProtectedRoute allowedRoles={["admin","super_admin"]}><AdminDangerZone /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/audit-log">
          <ProtectedRoute allowedRoles={["admin","super_admin"]}><AdminAuditLog /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/deleted-work">
          <ProtectedRoute allowedRoles={["admin"]}><AdminDeletedWork /></ProtectedRoute>
        </Route>
        <Route path="/school-records">
          <ProtectedRoute><SchoolRecordsPage /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/students/:id/transcript">
          <ProtectedRoute allowedRoles={["admin","super_admin"]}><AdminStudentTranscript /></ProtectedRoute>
        </Route>

        {/* Settings Routes */}
        <Route path="/settings/notifications">
          <ProtectedRoute><NotificationPreferences /></ProtectedRoute>
        </Route>
        <Route path="/notifications">
          <ProtectedRoute><NotificationsPage /></ProtectedRoute>
        </Route>

        {/* Student Profile Route */}
        <Route path="/dashboard/student/profile">
          <ProtectedRoute allowedRoles={["student", "staff"]}><StudentProfilePage /></ProtectedRoute>
        </Route>

        {/* My Profile — shared editable profile page for every role */}
        <Route path="/profile">
          <ProtectedRoute><MyProfilePage /></ProtectedRoute>
        </Route>

        {/* Public Transcript Verification Route */}
        <Route path="/transcript" component={TranscriptVerifyPage} />

        {/* At-risk students + per-student progress reports (server enforces who may see which student) */}
        <Route path="/dashboard/admin/attendance">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><FeatureGate feature="attendance"><TeacherAttendance /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/at-risk">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><FeatureGate feature="reports"><AtRiskStudents /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/teacher/at-risk">
          <ProtectedRoute allowedRoles={["teacher"]}><FeatureGate feature="reports"><AtRiskStudents /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/reports/students/:id">
          <ProtectedRoute><FeatureGate feature="grades"><StudentProgressReport /></FeatureGate></ProtectedRoute>
        </Route>
        {/* Certificates, question banks, bulk import */}
        <Route path="/dashboard/admin/certificates">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminCertificates /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/parent-digest">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminParentDigest /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/bulk-import">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><AdminBulkImport /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/admin/question-banks">
          <ProtectedRoute allowedRoles={["admin", "super_admin"]}><QuestionBanksPage /></ProtectedRoute>
        </Route>
        <Route path="/dashboard/teacher/question-banks">
          <ProtectedRoute allowedRoles={["teacher"]}><FeatureGate feature="question_banks"><QuestionBanksPage /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/dashboard/student/certificates">
          <ProtectedRoute allowedRoles={["student", "staff"]}><FeatureGate feature="certificates"><StudentCertificates /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/certificates/:id">
          <ProtectedRoute><FeatureGate feature="certificates"><CertificatePage /></FeatureGate></ProtectedRoute>
        </Route>
        {/* Public certificate verification (no login) */}
        <Route path="/verify/:code" component={VerifyCertificatePage} />
        <Route path="/verify" component={VerifyCertificatePage} />

        {/* SOP hub — staff procedures. The API only returns the SOPs the viewer's
            role may read (admins: all; teachers/staff: theirs + all-staff). */}
        <Route path="/sops">
          <ProtectedRoute allowedRoles={["admin", "super_admin", "teacher", "staff"]}><FeatureGate feature="sops"><SopHubPage /></FeatureGate></ProtectedRoute>
        </Route>
        <Route path="/sops/:id">
          <ProtectedRoute allowedRoles={["admin", "super_admin", "teacher", "staff"]}><FeatureGate feature="sops"><SopHubPage /></FeatureGate></ProtectedRoute>
        </Route>

        {/* Help Center — public, so signed-out visitors get getting-started guides;
            HelpPage picks guides (and the layout) from the viewer's role. */}
        <Route path="/help" component={HelpPage} />
        <Route path="/help/:slug" component={HelpPage} />

        {/* School public homepage at the platform root, e.g. solomonquest.com/lincoln-academy.
            Placed last (before the 404 fallback) so it only matches when no more specific
            route above claimed the path — /schools/:slug above still works too. */}
        <Route path="/:slug/donate"><RootSchoolRoute donate /></Route>
        <Route path="/:slug/apply"><RootSchoolRoute apply /></Route>
        <Route path="/:slug/enroll/:courseId"><RootSchoolRoute enroll /></Route>
        <Route path="/:slug"><RootSchoolRoute /></Route>

        <Route component={NotFound} />
      </Switch>
    </Suspense>
  );
}
