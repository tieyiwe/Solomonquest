import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { LiveCallPanel } from "@/components/calls/LiveCall";
import { Button } from "@/components/ui/button";
import { apiJson } from "@/lib/apiClient";
import { t } from "@/i18n";

export interface LiveClass { id: string; room_name: string; is_active: boolean }

export const liveClassKey = (courseId: string) => ["teacher-live-class", courseId];

/** The class running in this course now, or null. */
export const runningClass = async (courseId: string): Promise<LiveClass | null> => {
  const s = await apiJson<LiveClass | null>(`/api/video/sessions?course_id=${encodeURIComponent(courseId)}`);
  return s?.is_active && s.room_name ? s : null;
};

/** The class running now, else a new one: a second start would send whoever comes later to another room. */
export const startOrRejoin = async (courseId: string): Promise<LiveClass> =>
  (await runningClass(courseId)) ?? (await apiJson<LiveClass>("/api/video/sessions", { method: "POST", json: { course_id: courseId } }));

/** The teacher's side of a live class: the way in, and its end, for the students too. */
export function LiveClassHost({ courseId, live, onEnded }: { courseId: string; live: LiveClass; onEnded: () => void }) {
  const queryClient = useQueryClient();
  const [ending, setEnding] = useState(false);
  const end = async () => {
    setEnding(true);
    try {
      await apiJson(`/api/video/sessions/${encodeURIComponent(live.id)}/end`, { method: "PUT" });
      queryClient.setQueryData(liveClassKey(courseId), null);
      toast.success(t("chat.call.classOver"));
      onEnded();
    } catch {
      toast.error(t("chat.call.endFailed"));
    } finally {
      setEnding(false);
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="h-2 w-2 rounded-full bg-destructive animate-pulse motion-reduce:animate-none" />
          <span className="text-sm font-medium">{t("course.detail.liveActive")}</span>
        </div>
        <Button variant="destructive" size="sm" disabled={ending} onClick={() => void end()} data-testid="end-live-class">
          {ending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          {t("course.detail.endSession")}
        </Button>
      </div>
      <LiveCallPanel key={live.id} room={live.room_name} host />
    </div>
  );
}
