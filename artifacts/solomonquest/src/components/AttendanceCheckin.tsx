import { useMyFeatures } from "@/lib/roleFeatures";
import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/lib/supabase";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";

interface LiveCourse {
  id: string;
  name: string;
  class_date: string; // "YYYY-MM-DD" (courses.class_date) or an ISO datetime
  /** Already recorded today (teacher's mark, an earlier check-in or joining the class call). */
  status?: string | null;
  checked_in_at?: string | null;
}

interface AttendanceCheckinProps {
  courses: LiveCourse[];
}

function formatTime(isoString: string): string {
  const date = new Date(isoString);
  return formatDate(date, { hour: "2-digit", minute: "2-digit" });
}

interface CheckinState {
  [courseId: string]: { loading: boolean; checked_in_at: string | null; error: string | null; recorded?: boolean };
}

export default function AttendanceCheckin({ courses }: AttendanceCheckinProps) {
  const { attendance_checkin: mayCheckIn } = useMyFeatures();
  const [states, setStates] = useState<CheckinState>({});

  if (!courses || courses.length === 0) return null;

  async function handleCheckin(courseId: string) {
    setStates((prev) => ({
      ...prev,
      [courseId]: { loading: true, checked_in_at: null, error: null },
    }));

    try {
      // The session lives in the Supabase client; no "token" key is ever
      // written to local/sessionStorage, so this used to send no auth.
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      const res = await fetch("/api/attendance/checkin", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ course_id: courseId }),
      });

      const json = await res.json().catch(() => ({}));

      if (!res.ok) {
        // The server's messages are English; show the student theirs.
        const error =
          res.status === 400
            ? t("course.checkin.noClassToday")
            : res.status === 403
            ? t("course.checkin.notEnrolled")
            : t("course.checkin.failed");
        setStates((prev) => ({
          ...prev,
          [courseId]: { loading: false, checked_in_at: null, error },
        }));
        return;
      }

      setStates((prev) => ({
        ...prev,
        // alreadyRecorded: the teacher (or an earlier check-in) already
        // marked today's attendance; that mark stands.
        [courseId]: { loading: false, checked_in_at: json.checked_in_at ?? null, error: null, recorded: json.alreadyRecorded === true || !!json.checked_in_at },
      }));
    } catch (err) {
      setStates((prev) => ({
        ...prev,
        [courseId]: { loading: false, checked_in_at: null, error: t("course.checkin.networkError") },
      }));
    }
  }

  return (
    <div className="space-y-3">
      {courses.map((course) => {
        const state = states[course.id];
        const checkedIn = !!state?.checked_in_at || !!state?.recorded || !!course.status;
        const checkedInAt = state?.checked_in_at ?? course.checked_in_at ?? null;
        const loading = !!state?.loading;
        const error = state?.error;

        return (
          <Card key={course.id} className="border-warning/30 bg-warning/10">
            <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4 px-5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
                <Badge className="bg-destructive text-destructive-foreground animate-pulse">{t("course.checkin.live")}</Badge>
                <div className="min-w-0 break-words">
                  <p className="font-semibold text-foreground">{t("course.checkin.liveToday")}</p>
                  <p className="text-sm text-muted-foreground">
                    {course.name}
                    {/* courses.class_date is a DATE column — only show a time when one is present. */}
                    {course.class_date.includes("T") ? ` ${t("course.checkin.atTime", { time: formatTime(course.class_date) })}` : ""}
                  </p>
                  {error && <p role="alert" className="text-xs text-destructive mt-1">{error}</p>}
                </div>
              </div>

              <div className="flex items-center gap-3">
                {checkedIn ? (
                  <span className="flex items-center gap-1.5 text-success font-medium text-sm">
                    <svg className="w-5 h-5 text-success" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                    </svg>
                    {checkedInAt
                      ? t("course.checkin.checkedInAt", { time: formatTime(checkedInAt) })
                      : t("course.checkin.alreadyRecorded")}
                  </span>
                ) : (
                  mayCheckIn && (
                    <Button
                      onClick={() => handleCheckin(course.id)}
                      disabled={loading}
                      className="bg-warning hover:bg-warning/90 text-warning-foreground"
                    >
                      {loading ? t("course.checkin.checkingIn") : t("course.checkin.checkIn")}
                    </Button>
                  )
                )}
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
