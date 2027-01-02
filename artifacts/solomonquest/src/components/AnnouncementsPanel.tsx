import { okJson } from "@/lib/okJson";
import { LoadFailed } from "@/components/common/States";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { parseISO } from "date-fns";
import { t } from "@/i18n";
import { formatDistance } from "@/i18n/format";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { Loader2, Megaphone, Pin, Plus, Send, Trash2 } from "lucide-react";

// GET /announcements (enrichAnnouncements in routes/announcements.ts).
interface Announcement {
  id: string;
  courseId: string | null;
  title: string;
  content: string | null;
  isPinned: boolean;
  postedBy: string | null;
  postedByName: string | null;
  createdAt: string;
}

async function authHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {};
}

function ago(d: string) {
  try {
    return formatDistance(parseISO(d), { addSuffix: true });
  } catch {
    return "";
  }
}

/**
 * Announcements feed + composer. The API (GET/POST/DELETE /announcements)
 * existed but nothing in the app showed or posted announcements. With a
 * `courseId` it is that course's feed; without one it is the school-wide
 * feed (the API scopes what a student/parent may read).
 */
export function AnnouncementsPanel({
  courseId,
  canPost = false,
  title,
  limit,
  collapsibleComposer = false,
}: {
  courseId?: string;
  canPost?: boolean;
  title?: string;
  limit?: number;
  /** Show the composer only after "New announcement" is pressed (dashboard). */
  collapsibleComposer?: boolean;
}) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const key = ["announcements", courseId ?? "school"];
  const [composeTitle, setComposeTitle] = useState("");
  const [composeBody, setComposeBody] = useState("");
  const [posting, setPosting] = useState(false);
  const [composerOpen, setComposerOpen] = useState(!collapsibleComposer);

  const { data, isLoading, isError, refetch } = useQuery<Announcement[]>({
    queryKey: key,
    queryFn: async () => {
      const qs = courseId ? `?courseId=${encodeURIComponent(courseId)}` : "";
      const res = await fetch(`/api/announcements${qs}`, { headers: await authHeaders() });
      if (res.status === 403) return []; // not for this person: nothing to show
      return okJson<Announcement[]>(res);
    },
  });

  const post = async () => {
    if (!composeTitle.trim()) {
      toast.error(t("people.announcements.needTitle"));
      return;
    }
    setPosting(true);
    try {
      const res = await fetch("/api/announcements", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({ title: composeTitle.trim(), content: composeBody.trim() || null, courseId: courseId ?? null }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? t("people.announcements.postFailed"));
      setComposeTitle("");
      setComposeBody("");
      if (collapsibleComposer) setComposerOpen(false);
      toast.success(t("people.announcements.posted"));
      queryClient.invalidateQueries({ queryKey: ["announcements"] });
    } catch (err: any) {
      toast.error(err.message || t("people.announcements.postFailed"));
    } finally {
      setPosting(false);
    }
  };

  const remove = async (id: string) => {
    const res = await fetch(`/api/announcements/${id}`, { method: "DELETE", headers: await authHeaders() });
    if (!res.ok) {
      toast.error(t("people.announcements.deleteFailed"));
      return;
    }
    queryClient.invalidateQueries({ queryKey: ["announcements"] });
  };

  // School-wide view shows only school-wide items for staff (the API returns
  // every course's too for them); students already get just their own.
  const all = (data ?? []).filter((a) => courseId || !canPost || a.courseId == null);
  const items = limit ? all.slice(0, limit) : all;
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";

  return (
    <Card className="min-w-0" data-testid="announcements-panel">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-base flex items-center gap-2 min-w-0">
            <Megaphone className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
            <span className="truncate">{title ?? t("people.announcements.title")}</span>
          </CardTitle>
          {canPost && collapsibleComposer && !composerOpen && (
            <Button size="sm" variant="outline" className="h-9 shrink-0 rounded-full gap-1.5" onClick={() => setComposerOpen(true)} data-sq-action="new-announcement">
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              {t("people.announcements.new")}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {canPost && composerOpen && (
          <div className="space-y-2 rounded-xl border bg-muted/30 p-3">
            <Input
              id="announce"
              aria-label={t("people.announcements.titleLabel")}
              placeholder={t("people.announcements.titlePlaceholder")}
              value={composeTitle}
              onChange={(e) => setComposeTitle(e.target.value)}
              maxLength={200}
            />
            <Textarea
              aria-label={t("people.announcements.messageLabel")}
              placeholder={courseId ? t("people.announcements.courseMessage") : t("people.announcements.schoolMessage")}
              value={composeBody}
              onChange={(e) => setComposeBody(e.target.value)}
              rows={3}
            />
            <div className="flex justify-end gap-2">
              {collapsibleComposer && (
                <Button size="sm" variant="ghost" onClick={() => setComposerOpen(false)} disabled={posting}>
                  {t("common.cancel")}
                </Button>
              )}
              <Button size="sm" onClick={post} disabled={posting} className="gap-1.5">
                {posting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                {t("people.announcements.post")}
              </Button>
            </div>
          </div>
        )}

        {isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : isError && !data ? (
          <LoadFailed onRetry={() => void refetch()} />
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-6">{canPost ? t("people.announcements.emptyCanPost") : t("people.announcements.empty")}</p>
        ) : (
          <ul className="space-y-3">
            {items.map((a) => (
              <li key={a.id} className="rounded-xl border border-border/80 p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-sm text-foreground flex items-center gap-1.5">
                      {a.isPinned && <Pin className="h-3.5 w-3.5 text-primary shrink-0" aria-label={t("people.announcements.pinned")} />}
                      <span className="truncate">{a.title}</span>
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {a.postedByName ?? t("people.announcements.staff")} · {ago(a.createdAt)}
                      {!courseId && a.courseId && <Badge variant="outline" className="ml-2 text-[11px] py-0">{t("people.announcements.course")}</Badge>}
                    </p>
                  </div>
                  {canPost && (isAdmin || a.postedBy === user?.id) && (
                    <Button variant="ghost" size="icon" className="h-9 w-9 sm:h-7 sm:w-7 shrink-0" onClick={() => remove(a.id)} aria-label={t("people.announcements.delete")}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
                {a.content && <p className="text-sm text-foreground/90 mt-2 whitespace-pre-wrap break-words">{a.content}</p>}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
