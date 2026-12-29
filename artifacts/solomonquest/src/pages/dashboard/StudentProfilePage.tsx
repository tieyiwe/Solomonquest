import { LoadFailed } from "@/components/common/States";
import { useState, useEffect } from "react";
import { SchoolTopBar } from "@/components/schools/SchoolTopBar";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { toast } from "sonner";
import { Copy, BookOpen, ClipboardList } from "lucide-react";
import { Link } from "wouter";
import { t, hasKey } from "@/i18n";
import { formatDate } from "@/i18n/format";

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  const res = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as any).message ?? t("profile.student.requestFailed", { status: String(res.status) }));
  }
  return res.json() as Promise<T>;
}

interface Profile {
  id: string;
  firstName?: string;
  lastName?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  internalEmail?: string;
  uniqueStudentId?: string;
  avatarUrl?: string;
  avatar_url?: string;
  role?: string;
}

interface Course {
  id: string;
  title: string;
  status?: string;
}

// GET /api/applications returns the caller's own applications (camelCase)
// when the caller isn't an admin.
interface Application {
  id: string;
  schoolId?: string;
  status?: string;
  createdAt?: string;
}

export default function StudentProfilePage() {
  const { user } = useAuth();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!user) return;
    setFailed(false);
    Promise.all([
      apiFetch<Profile>(`/api/users/${user.id}`),
      // /courses/my = the courses this student is actually enrolled in
      // (/courses lists every course in the school).
      apiFetch<Course[]>("/api/courses/my"),
      // There is no /applications/my route — it fell through to
      // /applications/:id with id "my" and always 404'd, so this card never
      // showed. Plain /applications is already scoped to the caller.
      apiFetch<Application[]>("/api/applications").catch(() => []),
    ]).then(([prof, courseList, apps]) => {
      setProfile(prof);
      setCourses(courseList ?? []);
      setApplications(apps ?? []);
    }).catch((e) => {
      setFailed(true);
      toast.error(e.message ?? t("profile.student.loadFailed"));
    }).finally(() => setLoading(false));
  }, [user, attempt]);

  function copyUniqueId() {
    const uid = profile?.uniqueStudentId ?? "";
    navigator.clipboard.writeText(uid).then(() => toast.success(t("profile.student.idCopied")));
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="min-h-screen bg-background">
        <SchoolTopBar title={t("nav.profile")} />
        <main className="p-6">
          {failed ? (
            <LoadFailed onRetry={() => { setLoading(true); setAttempt((n) => n + 1); }} />
          ) : (
            <p className="py-16 text-center text-muted-foreground">{t("profile.student.notFound")}</p>
          )}
        </main>
      </div>
    );
  }

  const firstName = profile.firstName ?? profile.first_name ?? "";
  const lastName = profile.lastName ?? profile.last_name ?? "";
  const avatarUrl = profile.avatarUrl ?? profile.avatar_url ?? "";
  const uniqueId = profile.uniqueStudentId ?? "";
  const internalEmail = profile.internalEmail ?? "";
  const initials = `${firstName.charAt(0)}${lastName.charAt(0)}`.toUpperCase();

  const roleBadgeVariant: Record<string, "default" | "secondary" | "outline"> = {
    student: "default",
    staff: "secondary",
    teacher: "outline",
    admin: "outline",
  };

  return (
    <div className="min-h-screen bg-background">
    {/* The school (and the account), as at the top of every page. */}
    <SchoolTopBar title={t("nav.profile")} />
    <main className="p-6">
      <div className="max-w-2xl mx-auto space-y-6 sq-wrap-buttons">

        {/* Profile Card */}
        <Card>
          <CardContent className="pt-6">
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-6">
              <div className="relative">
                <Avatar className="h-24 w-24">
                  <AvatarImage src={avatarUrl} />
                  <AvatarFallback className="text-2xl bg-primary/10 text-primary">{initials}</AvatarFallback>
                </Avatar>
              </div>

              <div className="flex-1 text-center sm:text-left space-y-2">
                <h1 className="text-2xl font-bold">{firstName} {lastName}</h1>

                {profile.role && (
                  <Badge variant={roleBadgeVariant[profile.role] ?? "secondary"} className="capitalize">
                    {hasKey(`common.roles.${profile.role}`) ? t(`common.roles.${profile.role}`) : profile.role}
                  </Badge>
                )}

                {internalEmail && (
                  <p className="text-sm text-muted-foreground">{internalEmail}</p>
                )}

                {profile.email && profile.email !== internalEmail && (
                  <p className="text-sm text-muted-foreground">{profile.email}</p>
                )}
              </div>
            </div>

            {/* Unique ID */}
            {uniqueId && (
              <div className="mt-6 flex flex-wrap items-center gap-3 bg-muted rounded-lg p-4">
                <div className="min-w-0 flex-1 basis-40 break-words">
                  <p className="text-xs text-muted-foreground mb-1">{t("profile.student.uniqueId")}</p>
                  <p className="text-lg font-mono font-bold tracking-wider">{uniqueId}</p>
                </div>
                <Button variant="outline" size="sm" onClick={copyUniqueId} className="shrink-0">
                  <Copy className="h-4 w-4 mr-1" />
                  {t("common.copy")}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Enrolled Courses */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <BookOpen className="h-4 w-4" />
              {t("profile.student.enrolledCourses")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {courses.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">{t("profile.student.noCourses")}</p>
            ) : (
              <div className="space-y-2">
                {courses.map((c) => (
                  <Link key={c.id} href={`/dashboard/student/courses/${c.id}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg border hover:bg-muted transition-colors cursor-pointer">
                      <span className="font-medium text-sm">{c.title}</span>
                      {c.status && (
                        <Badge variant="outline" className="text-xs capitalize">{hasKey(`profile.student.courseStatus.${c.status}`) ? t(`profile.student.courseStatus.${c.status}`) : c.status}</Badge>
                      )}
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Applications */}
        {applications.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <ClipboardList className="h-4 w-4" />
                {t("profile.student.applicationStatuses")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-2">
                {applications.map((app) => (
                  <div key={app.id} className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg border">
                    <span className="text-sm text-muted-foreground">
                      {app.createdAt ? formatDate(app.createdAt, {}) : t("profile.student.application")}
                    </span>
                    <Badge
                      variant={
                        app.status === "approved" ? "default" :
                        app.status === "rejected" ? "destructive" :
                        "secondary"
                      }
                      className="capitalize"
                    >
                      {hasKey(`student.overview.appStatuses.${app.status ?? "pending"}`) ? t(`student.overview.appStatuses.${app.status ?? "pending"}`) : app.status}
                    </Badge>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </main>
    </div>
  );
}
