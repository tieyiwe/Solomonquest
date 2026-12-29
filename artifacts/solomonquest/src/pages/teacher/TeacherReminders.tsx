import { useState, useEffect } from "react";
import { TeacherLayout } from "@/components/layout/TeacherLayout";
import { supabase } from "@/lib/supabase";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { ArrowLeft, Bell, Loader2, Trash2, Search } from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";
import { LoadFailed, EmptyState } from "@/components/common/States";
import { isoToLocalInput } from "@/components/assignments/Schedule";
import { t } from "@/i18n";
import { formatDateTime } from "@/i18n/format";

interface Reminder {
  id: string;
  targetUserId: string | null;
  targetUserName: string | null;
  targetRole: string | null;
  courseId: string | null;
  courseName: string | null;
  message: string;
  sendAt: string;
  sent: boolean;
  type: string;
  createdAt: string;
}

interface CourseOption {
  id: string;
  name: string;
}

interface StudentOption {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
}

async function getAuthHeaders() {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${session?.access_token ?? ""}`,
  };
}

export default function TeacherReminders() {
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [loadingReminders, setLoadingReminders] = useState(true);
  const [remindersFailed, setRemindersFailed] = useState(false);

  // Form state
  const [courses, setCourses] = useState<CourseOption[]>([]);
  const [selectedCourseId, setSelectedCourseId] = useState<string>("");
  const [targetType, setTargetType] = useState<"all" | "specific">("all");
  const [studentSearch, setStudentSearch] = useState("");
  const [students, setStudents] = useState<StudentOption[]>([]);
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [sendAt, setSendAt] = useState("");
  const [submitting, setSubmitting] = useState(false);

  /** `again`: the list is on the page already, which then says nothing itself when it can't be read. */
  const fetchReminders = async (again = false) => {
    setLoadingReminders(true);
    setRemindersFailed(false);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/reminders", { headers });
      if (!res.ok) throw new Error(t("teacher.reminders.loadError"));
      const data = await res.json();
      setReminders(data);
    } catch (err: any) {
      setRemindersFailed(true);
      if (again) toast.error(err.message || t("teacher.reminders.loadError"));
    } finally {
      setLoadingReminders(false);
    }
  };

  const fetchCourses = async () => {
    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/courses", { headers });
      if (!res.ok) return;
      const data = await res.json();
      setCourses(data.map((c: any) => ({ id: c.id, name: c.title })));
    } catch {
      // silently ignore
    }
  };

  useEffect(() => {
    fetchReminders();
    fetchCourses();
  }, []);

  useEffect(() => {
    if (targetType === "specific" && selectedCourseId && studentSearch.trim().length >= 1) {
      let wanted = true; // an answer for words since changed is dropped
      const timeout = setTimeout(async () => {
        setLoadingStudents(true);
        try {
          const headers = await getAuthHeaders();
          const res = await fetch(`/api/users?role=student`, { headers });
          if (!res.ok) throw new Error();
          const data = await res.json();
          const q = studentSearch.toLowerCase();
          const filtered = data.filter((u: any) => {
            const name = `${u.firstName ?? ""} ${u.lastName ?? ""} ${u.email ?? ""}`.toLowerCase();
            return name.includes(q);
          });
          if (wanted) setStudents(filtered.slice(0, 10));
        } catch {
          if (wanted) setStudents([]);
        } finally {
          if (wanted) setLoadingStudents(false);
        }
      }, 300);
      return () => {
        wanted = false;
        clearTimeout(timeout);
        setLoadingStudents(false);
      };
    } else {
      setStudents([]);
    }
  }, [studentSearch, targetType, selectedCourseId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!selectedCourseId) {
      toast.error(t("teacher.reminders.errCourse"));
      return;
    }
    if (!message.trim()) {
      toast.error(t("teacher.reminders.errMessage"));
      return;
    }
    if (!sendAt) {
      toast.error(t("teacher.reminders.errSendAt"));
      return;
    }
    if (new Date(sendAt) <= new Date()) {
      toast.error(t("teacher.reminders.errFuture"));
      return;
    }
    if (targetType === "specific" && !selectedStudentId) {
      toast.error(t("teacher.reminders.errStudent"));
      return;
    }

    setSubmitting(true);
    try {
      const headers = await getAuthHeaders();
      const body: Record<string, any> = {
        course_id: selectedCourseId,
        message: message.trim(),
        send_at: new Date(sendAt).toISOString(),
        type: "teacher_to_student",
      };

      if (targetType === "all") {
        body.target_role = "student";
      } else {
        body.target_user_id = selectedStudentId;
      }

      const res = await fetch("/api/reminders", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || t("teacher.reminders.createError"));
      }

      toast.success(t("teacher.reminders.scheduled"));
      setMessage("");
      setSendAt("");
      setStudentSearch("");
      setSelectedStudentId(null);
      setSelectedCourseId("");
      setTargetType("all");
      await fetchReminders(true);
    } catch (err: any) {
      toast.error(err.message || t("teacher.reminders.scheduleError"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/reminders/${id}`, {
        method: "DELETE",
        headers,
      });
      if (!res.ok) throw new Error(t("teacher.reminders.deleteError"));
      toast.success(t("teacher.reminders.deleted"));
      setReminders((prev) => prev.filter((r) => r.id !== id));
    } catch (err: any) {
      toast.error(err.message || t("teacher.reminders.deleteError"));
    }
  };

  const formatTarget = (r: Reminder) => {
    if (r.targetUserName) return r.targetUserName;
    if (r.targetRole === "student") return t("teacher.reminders.allStudents");
    return r.targetRole ?? t("common.unknown");
  };

  const minDateTime = isoToLocalInput(new Date(Date.now() + 60_000).toISOString());

  return (
    <TeacherLayout>
      <div className="hidden md:block px-6 pt-4 pb-0">
        <Link href="/dashboard/teacher" className="flex items-center gap-1.5 min-h-10 text-sm text-muted-foreground hover:text-foreground transition-colors">
            <ArrowLeft className="h-4 w-4" />
            {t("teacher.backToDashboard")}
          </Link>
      </div>
      <div className="space-y-6">
        {/* Header */}
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">{t("teacher.reminders.title")}</h1>
          <p className="text-muted-foreground mt-0.5">
            {t("teacher.reminders.description")}
          </p>
        </div>

        {/* Schedule Reminder Form */}
        <Card className="shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Bell className="h-4 w-4" />
              {t("teacher.reminders.schedule")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Course selector */}
              <div className="space-y-1.5">
                <Label>{t("teacher.attendance.course")}</Label>
                <Select
                  value={selectedCourseId}
                  onValueChange={(v) => { setSelectedCourseId(v); setSelectedStudentId(null); setStudentSearch(""); }}
                >
                  <SelectTrigger aria-label={t("teacher.attendance.course")}>
                    <SelectValue placeholder={t("teacher.attendance.selectCoursePlaceholder")} />
                  </SelectTrigger>
                  <SelectContent>
                    {courses.map((c) => (
                      <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Target */}
              <div className="space-y-1.5">
                <Label>{t("teacher.reminders.target")}</Label>
                <Select
                  value={targetType}
                  onValueChange={(v) => { setTargetType(v as "all" | "specific"); setSelectedStudentId(null); setStudentSearch(""); }}
                >
                  <SelectTrigger aria-label={t("teacher.reminders.target")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("teacher.reminders.allStudents")}</SelectItem>
                    <SelectItem value="specific">{t("teacher.reminders.specificStudent")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Student search */}
              {targetType === "specific" && (
                <div className="space-y-1.5">
                  <Label>{t("teacher.reminders.searchStudent")}</Label>
                  {!selectedCourseId && (
                    <p className="text-xs text-muted-foreground">{t("teacher.reminders.selectCourseFirst")}</p>
                  )}
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input aria-label={t("teacher.reminders.searchStudent")}
                      className="pl-9"
                      placeholder={t("teacher.reminders.searchPlaceholder")}
                      value={studentSearch}
                      disabled={!selectedCourseId}
                      onChange={(e) => { setStudentSearch(e.target.value); setSelectedStudentId(null); }}
                    />
                  </div>
                  {selectedStudentId && (
                    <p className="text-sm text-success font-medium">
                      {t("teacher.reminders.selected")} {students.find((s) => s.id === selectedStudentId)
                        ? `${students.find((s) => s.id === selectedStudentId)?.firstName ?? ""} ${students.find((s) => s.id === selectedStudentId)?.lastName ?? ""}`.trim()
                        : t("teacher.reminders.studentSelected")}
                    </p>
                  )}
                  {loadingStudents && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-3 w-3 animate-spin" /> {t("teacher.reminders.searching")}
                    </div>
                  )}
                  {!loadingStudents && students.length > 0 && !selectedStudentId && (
                    <div className="border rounded-md divide-y">
                      {students.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          className="w-full text-left px-3 py-2 text-sm hover:bg-muted/50 transition-colors"
                          onClick={() => {
                            setSelectedStudentId(s.id);
                            setStudentSearch(`${s.firstName ?? ""} ${s.lastName ?? ""}`.trim() || s.email || "");
                            setStudents([]);
                          }}
                        >
                          <span className="font-medium">{s.firstName} {s.lastName}</span>
                          {s.email && <span className="text-muted-foreground ml-2 text-xs">{s.email}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Message */}
              <div className="space-y-1.5">
                <Label htmlFor="teacherreminders-message">{t("teacher.reminders.message")}</Label>
                <Textarea id="teacherreminders-message"
                  placeholder={t("teacher.reminders.messagePlaceholder")}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  rows={3}
                />
              </div>

              {/* Send At */}
              <div className="space-y-1.5">
                <Label htmlFor="teacherreminders-send-at">{t("teacher.reminders.sendAt")}</Label>
                <Input id="teacherreminders-send-at"
                  type="datetime-local"
                  value={sendAt}
                  min={minDateTime}
                  onChange={(e) => setSendAt(e.target.value)}
                />
              </div>

              <Button type="submit" disabled={submitting} className="w-full sm:w-auto">
                {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {t("teacher.reminders.schedule")}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* Reminders List */}
        <Card className="shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("teacher.reminders.yours")}</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {loadingReminders ? (
              <div className="space-y-3 p-4">
                {Array.from({ length: 3 }).map((_, i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : remindersFailed && reminders.length === 0 ? (
              <LoadFailed onRetry={() => void fetchReminders()} className="m-4" />
            ) : reminders.length === 0 ? (
              <EmptyState
                icon={Bell}
                title={t("teacher.reminders.emptyTitle")}
                description={t("teacher.reminders.emptyBody")}
                className="m-4"
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/30">
                    <TableHead className="font-semibold">{t("teacher.reminders.target")}</TableHead>
                    <TableHead className="font-semibold">{t("teacher.attendance.course")}</TableHead>
                    <TableHead className="font-semibold">{t("teacher.reminders.message")}</TableHead>
                    <TableHead className="font-semibold">{t("teacher.reminders.sendAt")}</TableHead>
                    <TableHead className="font-semibold">{t("teacher.attendance.status")}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {reminders.map((r) => (
                    <TableRow key={r.id} className="hover:bg-muted/30">
                      <TableCell className="font-medium text-sm">{formatTarget(r)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{r.courseName ?? "-"}</TableCell>
                      <TableCell className="text-sm text-muted-foreground max-w-xs truncate">
                        {r.message.length > 80 ? r.message.slice(0, 80) + "..." : r.message}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                        {formatDateTime(r.sendAt)}
                      </TableCell>
                      <TableCell>
                        {r.sent ? (
                          <Badge className="bg-success/10 text-success border-success/30 border">{t("teacher.reminders.sent")}</Badge>
                        ) : (
                          <Badge className="bg-warning/10 text-warning border-warning/30 border">{t("teacher.reminders.pending")}</Badge>
                        )}
                      </TableCell>
                      <TableCell>
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button aria-label={t("common.delete")} variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-destructive">
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>{t("teacher.reminders.deleteTitle")}</AlertDialogTitle>
                              <AlertDialogDescription>
                                {t("teacher.reminders.deleteBody")}
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                              <AlertDialogAction
                                className="bg-destructive hover:bg-destructive/90"
                                onClick={() => handleDelete(r.id)}
                              >
                                {t("common.delete")}
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </TeacherLayout>
  );
}
