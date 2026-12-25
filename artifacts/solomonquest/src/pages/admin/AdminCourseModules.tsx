import { Link, useParams, useSearch } from "wouter";
import { ArrowLeft } from "lucide-react";
import { useGetCourse, getGetCourseQueryKey } from "@workspace/api-client-react";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CourseModulesManager } from "@/components/modules/CourseModulesManager";
import { CourseProgressTable } from "@/components/modules/CourseProgressTable";
import { t } from "@/i18n";
import { CourseAssignmentsPanel } from "@/pages/teacher/TeacherAssignments";

/** Admin view of one course's modules and per-student progress. */
export default function AdminCourseModules() {
  const params = useParams();
  const courseId = params.id || "";
  // ?tab=assignments&assignment=<id>: a "new submission" notice opens that
  // assignment's submissions here (lib/submissionCopies.ts).
  const tab = new URLSearchParams(useSearch()).get("tab");
  const { data: course, isLoading } = useGetCourse(courseId, {
    query: { enabled: !!courseId, queryKey: getGetCourseQueryKey(courseId) },
  });

  return (
    <AdminLayout>
      <div className="mx-auto max-w-5xl space-y-6">
        <Button variant="ghost" size="sm" asChild className="-ml-2 text-muted-foreground">
          <Link href="/dashboard/admin/courses">
            <ArrowLeft className="mr-2 h-4 w-4" /> {t("admin.courseModules.courses")}
          </Link>
        </Button>
        <div>
          {isLoading ? (
            <Skeleton className="h-8 w-64" />
          ) : (
            <h1 className="font-serif text-2xl sm:text-3xl font-semibold tracking-tight break-words">{course?.title ?? t("admin.courseModules.course")}</h1>
          )}
          <p className="text-sm text-muted-foreground">{t("admin.courseModules.subtitle")}</p>
        </div>
        <Tabs defaultValue={tab === "assignments" || tab === "progress" ? tab : "modules"} className="space-y-4">
          <TabsList>
            <TabsTrigger value="modules">{t("admin.courseModules.modules")}</TabsTrigger>
            <TabsTrigger value="assignments">{t("admin.courseModules.assignments")}</TabsTrigger>
            <TabsTrigger value="progress">{t("admin.courseModules.progress")}</TabsTrigger>
          </TabsList>
          <TabsContent value="assignments">
            <CourseAssignmentsPanel courseId={courseId} courseName={course?.title ?? ""} />
          </TabsContent>
          <TabsContent value="modules">
            <CourseModulesManager courseId={courseId} />
          </TabsContent>
          <TabsContent value="progress">
            <CourseProgressTable courseId={courseId} />
          </TabsContent>
        </Tabs>
      </div>
    </AdminLayout>
  );
}
