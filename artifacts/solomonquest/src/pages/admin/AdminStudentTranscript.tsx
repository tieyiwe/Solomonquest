import { useParams } from "wouter";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { TranscriptDocument } from "@/pages/student/StudentTranscript";
import { TranscriptSharePanel } from "@/components/transcript/TranscriptSharePanel";
import { PriorGradesEditor } from "@/components/transcript/PriorGradesEditor";
import { BackLink } from "@/components/layout/BackLink";
import { t } from "@/i18n";

export default function AdminStudentTranscript() {
  const params = useParams<{ id: string }>();
  const studentId = params.id;

  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin/users" label={t("admin.transcript.backToUsers")} />
      <div className="space-y-6 pb-6 sq-wrap-buttons">
        {/* Share codes for this student (the API checks the admin's school). */}
        <div className="print:hidden" data-testid="admin-transcript-share">
          <TranscriptSharePanel
            studentId={studentId}
            title={t("admin.transcript.shareTitle")}
            description={t("admin.transcript.shareDescription")}
          />
        </div>
        {/* Grades from before the school used SolomonQuest (admins only). */}
        <PriorGradesEditor studentId={studentId} />
        <TranscriptDocument studentId={studentId} bare />
      </div>
    </AdminLayout>
  );
}
