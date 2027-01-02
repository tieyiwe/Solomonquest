import { useState, useEffect } from "react";
import { AdminLayout } from "@/components/layout/AdminLayout";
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
import { ArrowLeft, Bell, Loader2, Trash2, Search, Users } from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";
import { LoadFailed, EmptyState } from "@/components/common/States";
import { isoToLocalInput } from "@/components/assignments/Schedule";
import { t } from "@/i18n";
import { formatDateTime } from "@/i18n/format";
import { roleText } from "./i18nHelpers";
import { BackLink } from "@/components/layout/BackLink";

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

interface UserOption {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
}

interface CourseOption {
  id: string;
  name: string;
}

/** "None": Radix keeps the empty value for "nothing chosen yet", so choosing None looked like choosing nothing. */
const NO_COURSE = "__none__";

async function getAuthHeaders() {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${session?.access_token ?? ""}`,
  };
}

export default function AdminReminders() {
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [loadingReminders, setLoadingReminders] = useState(true);
  const [remindersFailed, setRemindersFailed] = useState(false);

  // Form state
  const [targetType, setTargetType] = useState<"all" | "specific">("all");
  const [teacherSearch, setTeacherSearch] = useState("");
  const [teachers, setTeachers] = useState<UserOption[]>([]);
  const [loadingTeachers, setLoadingTeachers] = useState(false);
  const [selectedTeacherId, setSelectedTeacherId] = useState<string | null>(null);
  const [courses, setCourses] = useState<CourseOption[]>([]);
  const [selectedCourseId, setSelectedCourseId] = useState<string>("");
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
      if (!res.ok) throw new Error(t("admin.reminders.loadFailed"));
      const data = await res.json();
      setReminders(data);
    } catch (err: any) {
      setRemindersFailed(true);
      if (again) toast.error(err.message || t("admin.reminders.loadFailed"));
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
      // silently fail — course selection is optional
    }
  };

  useEffect(() => {
    fetchReminders();
    fetchCourses();
  }, []);

  useEffect(() => {
    if (targetType === "specific" && teacherSearch.trim().length >= 1) {
      let wanted = true; // an answer for words since changed is dropped
      const timeout = setTimeout(async () => {
        setLoadingTeachers(true);
        try {
          const headers = await getAuthHeaders();
          const res = await fetch(`/api/users?role=teacher`, { headers });
          if (!res.ok) throw new Error();
          const data = await res.json();
          const q = teacherSearch.toLowerCase();
          const filtered = data.filter((u: any) => {
            const name = `${u.firstName ?? ""} ${u.lastName ?? ""} ${u.email ?? ""}`.toLowerCase();
            return name.includes(q);
          });
          if (wanted) setTeachers(filtered.slice(0, 10));
        } catch {
          if (wanted) setTeachers([]);
        } finally {
          if (wanted) setLoadingTeachers(false);
        }
      }, 300);
      return () => {
        wanted = false;
        clearTimeout(timeout);
        setLoadingTeachers(false);
      };
    } else {
      setTeachers([]);
      return undefined;
    }
  }, [teacherSearch, targetType]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!message.trim()) {
      toast.error(t("admin.reminders.messageRequired"));
      return;
    }
    if (!sendAt) {
      toast.error(t("admin.reminders.sendAtRequired"));
      return;
    }
    if (new Date(sendAt) <= new Date()) {
      toast.error(t("admin.reminders.futureRequired"));
      return;
    }
    if (targetType === "specific" && !selectedTeacherId) {
      toast.error(t("admin.reminders.selectTeacher"));
      return;
    }

    setSubmitting(true);
    try {
      const headers = await getAuthHeaders();
      const body: Record<string, any> = {
        message: message.trim(),
        send_at: new Date(sendAt).toISOString(),
        type: "admin_to_teacher",
      };

      if (targetType === "all") {
        body.target_role = "teacher";
      } else {
        body.target_user_id = selectedTeacherId;
      }

      if (selectedCourseId) {
        body.course_id = selectedCourseId;
      }

      const res = await fetch("/api/reminders", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || t("admin.reminders.createFailed"));
      }

      toast.success(t("admin.reminders.scheduled"));
      setMessage("");
      setSendAt("");
      setTeacherSearch("");
      setSelectedTeacherId(null);
      setSelectedCourseId("");
      setTargetType("all");
      await fetchReminders(true);
    } catch (err: any) {
      toast.error(err.message || t("admin.reminders.scheduleFailed"));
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
      if (!res.ok) throw new Error(t("admin.reminders.deleteFailed"));
      toast.success(t("admin.reminders.deleted"));
      setReminders((prev) => prev.filter((r) => r.id !== id));
    } catch (err: any) {
      toast.error(err.message || t("admin.reminders.deleteFailed"));
    }
  };

  const formatTarget = (r: Reminder) => {
    if (r.targetUserName) return r.targetUserName;
    if (r.targetRole === "teacher") return t("admin.reminders.allTeachers");
    return r.targetRole ? roleText(r.targetRole) : t("admin.reminders.unknown");
  };

  const minDateTime = isoToLocalInput(new Date(Date.now() + 60_000).toISOString());

  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin" label={t("admin.reminders.backToDashboard")} />
      <div className="space-y-6">
        {/* Header */}
        <div>
          <h1>{t("admin.reminders.title")}</h1>
          <p className="text-muted-foreground mt-0.5">
            {t("admin.reminders.subtitle")}
          </p>
        </div>

        {/* Schedule Reminder Form */}
        <Card className="shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Bell className="h-4 w-4" />
              {t("admin.reminders.scheduleReminder")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Target */}
              <div className="space-y-1.5">
                <Label htmlFor="adminreminders-target">{t("admin.reminders.target")}</Label>
                <Select value={targetType} onValueChange={(v) => { setTargetType(v as "all" | "specific"); setSelectedTeacherId(null); setTeacherSearch(""); }}>
                  <SelectTrigger id="adminreminders-target">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("admin.reminders.allTeachers")}</SelectItem>
                    <SelectItem value="specific">{t("admin.reminders.specificTeacher")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Teacher search */}
              {targetType === "specific" && (
                <div className="space-y-1.5">
                  <Label htmlFor="adminreminders-search-teacher">{t("admin.reminders.searchTeacher")}</Label>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input id="adminreminders-search-teacher"
                      className="pl-9"
                      placeholder={t("admin.reminders.searchPlaceholder")}
                      value={teacherSearch}
                      onChange={(e) => { setTeacherSearch(e.target.value); setSelectedTeacherId(null); }}
                    />
                  </div>
                  {selectedTeacherId && (
                    <p className="text-sm text-success font-medium">
                      {t("admin.reminders.selected", {
                        name: teachers.find((tc) => tc.id === selectedTeacherId)
                          ? `${teachers.find((tc) => tc.id === selectedTeacherId)?.firstName ?? ""} ${teachers.find((tc) => tc.id === selectedTeacherId)?.lastName ?? ""}`.trim()
                          : t("admin.reminders.teacherSelected"),
                      })}
                    </p>
                  )}
                  {loadingTeachers && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-3 w-3 animate-spin" /> {t("admin.reminders.searching")}
                    </div>
                  )}
                  {!loadingTeachers && teachers.length > 0 && !selectedTeacherId && (
                    <div className="border rounded-md divide-y">
                      {teachers.map((tc) => (
                        <button
                          key={tc.id}
                          type="button"
                          className="w-full text-left px-3 py-2 text-sm hover:bg-muted/50 transition-colors"
                          onClick={() => {
                            setSelectedTeacherId(tc.id);
                            setTeacherSearch(`${tc.firstName ?? ""} ${tc.lastName ?? ""}`.trim() || tc.email || "");
                            setTeachers([]);
                          }}
                        >
                          <span className="font-medium">{tc.firstName} {tc.lastName}</span>
                          {tc.email && <span className="text-muted-foreground ml-2 text-xs">{tc.email}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Course (optional) */}
              <div className="space-y-1.5">
                <Label htmlFor="adminreminders-link-to-course">{t("admin.reminders.linkToCourse")} <span className="text-muted-foreground font-normal">{t("admin.reminders.optional")}</span></Label>
                <Select value={selectedCourseId || NO_COURSE} onValueChange={(v) => setSelectedCourseId(v === NO_COURSE ? "" : v)}>
                  <SelectTrigger id="adminreminders-link-to-course">
                    <SelectValue placeholder={t("admin.reminders.selectCourse")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_COURSE}>{t("admin.reminders.none")}</SelectItem>
                    {courses.map((c) => (
                      <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Message */}
              <div className="space-y-1.5">
                <Label htmlFor="adminreminders-message">{t("admin.reminders.message")}</Label>
                <Textarea id="adminreminders-message"
                  placeholder={t("admin.reminders.messagePlaceholder")}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  rows={3}
                />
              </div>

              {/* Send At */}
              <div className="space-y-1.5">
                <Label htmlFor="adminreminders-send-at">{t("admin.reminders.sendAt")}</Label>
                <Input id="adminreminders-send-at"
                  type="datetime-local"
                  value={sendAt}
                  min={minDateTime}
                  onChange={(e) => setSendAt(e.target.value)}
                />
              </div>

              <Button type="submit" disabled={submitting} className="w-full sm:w-auto">
                {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {t("admin.reminders.scheduleReminder")}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* Scheduled Reminders Table */}
        <Card className="shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Users className="h-4 w-4" />
              {t("admin.reminders.scheduledReminders")}
            </CardTitle>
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
                title={t("admin.reminders.emptyTitle")}
                description={t("admin.reminders.emptyDesc")}
                className="m-4"
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/30">
                    <TableHead className="font-semibold">{t("admin.reminders.target")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.reminders.message")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.reminders.course")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.reminders.sendAt")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.reminders.status")}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {reminders.map((r) => (
                    <TableRow key={r.id} className="hover:bg-muted/30">
                      <TableCell className="font-medium text-sm">{formatTarget(r)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground max-w-xs truncate">
                        {r.message.length > 80 ? r.message.slice(0, 80) + "..." : r.message}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">{r.courseName ?? "-"}</TableCell>
                      <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                        {formatDateTime(r.sendAt)}
                      </TableCell>
                      <TableCell>
                        {r.sent ? (
                          <Badge className="bg-success/10 text-success border-success/30 border">{t("admin.reminders.sent")}</Badge>
                        ) : (
                          <Badge className="bg-warning/10 text-warning border-warning/30 border">{t("admin.reminders.pending")}</Badge>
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
                              <AlertDialogTitle>{t("admin.reminders.deleteTitle")}</AlertDialogTitle>
                              <AlertDialogDescription>
                                {t("admin.reminders.deleteDesc")}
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
    </AdminLayout>
  );
}
