import { useState, useEffect, useCallback } from "react";
import { Link } from "wouter";
import { ArrowLeft, CalendarCheck } from "lucide-react";
import { TeacherLayout } from "@/components/layout/TeacherLayout";
import { useGetMyCourses, getGetCourseAttendanceQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import PageHeader from "@/components/layout/PageHeader";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";

interface StudentAttendance {
  id: string;
  name: string | null;
  unique_student_id: string | null;
  checked_in: boolean;
  checked_in_at: string | null;
  attendance_id: string | null;
}

interface AttendanceResponse {
  total_enrolled: number;
  total_checked_in: number;
  students: StudentAttendance[];
}

function formatTime(isoString: string | null): string {
  if (!isoString) return "—";
  return formatDate(isoString, { hour: "2-digit", minute: "2-digit" });
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

// Nothing in the app ever writes a "token" key to local/sessionStorage —
// the session lives in the Supabase client — so reading it from there sent
// every request unauthenticated (401).
async function authHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export default function TeacherAttendance() {
  const { data: coursesData, isLoading: coursesLoading } = useGetMyCourses();
  const queryClient = useQueryClient();
  const courses = (coursesData as { id: string; name: string }[] | undefined) ?? [];

  const [selectedCourse, setSelectedCourse] = useState<string>("");
  const [selectedDate, setSelectedDate] = useState<string>(todayISO());
  const [attendance, setAttendance] = useState<AttendanceResponse | null>(null);
  const [loadingAttendance, setLoadingAttendance] = useState(false);
  const [attError, setAttError] = useState<string | null>(null);
  const [overrideLoading, setOverrideLoading] = useState<Record<string, boolean>>({});

  const fetchAttendance = useCallback(async () => {
    if (!selectedCourse) return;
    setLoadingAttendance(true);
    setAttError(null);
    try {
      const res = await fetch(
        `/api/attendance/live-class?course_id=${encodeURIComponent(selectedCourse)}`,
        { headers: await authHeaders() }
      );
      if (!res.ok) {
        const json = await res.json();
        setAttError(json.error ?? t("teacher.attendance.loadError"));
        setAttendance(null);
      } else {
        setAttendance(await res.json());
      }
    } catch {
      setAttError(t("course.checkin.networkError"));
    } finally {
      setLoadingAttendance(false);
    }
  }, [selectedCourse, selectedDate]);

  useEffect(() => {
    fetchAttendance();
  }, [fetchAttendance]);

  async function handleOverride(studentId: string, attendanceId: string | null, newStatus: "present" | "absent") {
    if (!selectedCourse) return;
    setOverrideLoading((prev) => ({ ...prev, [studentId]: true }));
    try {
      // There is no PUT /attendance/:id route. POST /courses/:id/attendance
      // upserts on (course_id, student_id, session_date), so it covers both
      // creating a record and overriding an existing one.
      void attendanceId;
      await fetch(`/api/courses/${selectedCourse}/attendance`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({
          studentId,
          sessionDate: selectedDate,
          status: newStatus,
        }),
      });
      // The course page caches attendance; refresh it after an override.
      queryClient.invalidateQueries({ queryKey: getGetCourseAttendanceQueryKey(selectedCourse) });
      await fetchAttendance();
    } catch {
      // silently refresh
      await fetchAttendance();
    } finally {
      setOverrideLoading((prev) => ({ ...prev, [studentId]: false }));
    }
  }

  const pct =
    attendance && attendance.total_enrolled > 0
      ? Math.round((attendance.total_checked_in / attendance.total_enrolled) * 100)
      : 0;

  return (
    <TeacherLayout>
      <div className="px-6 pt-4 pb-0">
        <Link href="/dashboard/teacher">
          <button className="flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
            <ArrowLeft className="h-4 w-4" />
            {t("teacher.backToDashboard")}
          </button>
        </Link>
      </div>
      <div className="space-y-6 max-w-5xl mx-auto">
        <PageHeader
          icon={CalendarCheck}
          title={t("teacher.attendance.title")}
          description={t("teacher.attendance.description")}
        />

        {/* Filters */}
        <Card>
          <CardContent className="pt-5 flex flex-col sm:flex-row gap-4">
            <div className="flex-1 space-y-1">
              <Label>{t("teacher.attendance.course")}</Label>
              {coursesLoading ? (
                <Skeleton className="h-9 w-full" />
              ) : (
                <Select value={selectedCourse} onValueChange={setSelectedCourse}>
                  <SelectTrigger>
                    <SelectValue placeholder={t("teacher.attendance.selectCoursePlaceholder")} />
                  </SelectTrigger>
                  <SelectContent>
                    {courses.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            <div className="space-y-1">
              <Label htmlFor="teacherattendance-date">{t("teacher.attendance.date")}</Label>
              <Input id="teacherattendance-date"
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="w-44"
              />
            </div>

            <div className="flex items-end">
              <Button onClick={fetchAttendance} disabled={!selectedCourse || loadingAttendance} variant="outline">
                {loadingAttendance ? t("common.loading") : t("teacher.attendance.refresh")}
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Summary */}
        {attendance && !loadingAttendance && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">
                {t("teacher.attendance.summary", { checked: attendance.total_checked_in, total: attendance.total_enrolled, pct })}
              </CardTitle>
              <CardDescription>
                {selectedDate === todayISO() ? t("teacher.attendance.todaySession") : t("teacher.attendance.sessionOn", { date: formatDate(`${selectedDate}T12:00:00`) })}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="w-full bg-muted rounded-full h-2.5">
                <div
                  className="bg-success h-2.5 rounded-full transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </CardContent>
          </Card>
        )}

        {/* Attendance Table */}
        {!selectedCourse && (
          <p className="text-muted-foreground text-sm">{t("teacher.attendance.selectCourse")}</p>
        )}

        {selectedCourse && loadingAttendance && (
          <div className="space-y-2">
            {[1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full" />)}
          </div>
        )}

        {attError && (
          <p className="text-destructive text-sm">{attError}</p>
        )}

        {attendance && !loadingAttendance && (
          <Card>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("common.roles.student")}</TableHead>
                  <TableHead>{t("teacher.attendance.id")}</TableHead>
                  <TableHead>{t("teacher.attendance.status")}</TableHead>
                  <TableHead>{t("teacher.attendance.checkinTime")}</TableHead>
                  <TableHead className="text-right">{t("teacher.attendance.override")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {attendance.students.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-muted-foreground py-8">
                      {t("teacher.attendance.noStudents")}
                    </TableCell>
                  </TableRow>
                )}
                {attendance.students.map((student) => (
                  <TableRow key={student.id}>
                    <TableCell className="font-medium">{student.name ?? "—"}</TableCell>
                    <TableCell className="text-muted-foreground text-sm">{student.unique_student_id ?? "—"}</TableCell>
                    <TableCell>
                      {student.checked_in ? (
                        <Badge className="bg-success/10 text-success border-success/30">{t("teacher.attendance.present")}</Badge>
                      ) : (
                        <Badge variant="outline" className="text-muted-foreground">{t("teacher.attendance.notCheckedIn")}</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-sm">{formatTime(student.checked_in_at)}</TableCell>
                    <TableCell className="text-right space-x-2">
                      {overrideLoading[student.id] ? (
                        <span className="text-xs text-muted-foreground">{t("teacher.attendance.updating")}</span>
                      ) : (
                        <>
                          <Button
                            size="sm"
                            variant={student.checked_in ? "outline" : "default"}
                            className={student.checked_in ? "" : "bg-success hover:bg-success/90 text-success-foreground"}
                            onClick={() => handleOverride(student.id, student.attendance_id, "present")}
                            disabled={student.checked_in}
                          >
                            {t("teacher.attendance.markPresent")}
                          </Button>
                          <Button
                            size="sm"
                            variant={!student.checked_in ? "outline" : "destructive"}
                            onClick={() => handleOverride(student.id, student.attendance_id, "absent")}
                            disabled={!student.checked_in}
                          >
                            {t("teacher.attendance.markAbsent")}
                          </Button>
                        </>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        )}
      </div>
    </TeacherLayout>
  );
}
