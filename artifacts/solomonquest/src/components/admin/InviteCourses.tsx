import { Link } from "wouter";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useListCourses, useListPrograms } from "@workspace/api-client-react";
import { Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadFailed } from "@/components/common/States";
import { apiJson } from "@/lib/apiClient";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";

export interface InvitedCourse { id: string; title: string; hasTeacher?: boolean }
export interface TeacherInvite { id: string; email: string; courses: InvitedCourse[] }

const KEY = ["teacher-invites"] as const;

/** The school's teacher invitations nobody has taken up yet, with the courses chosen for them. */
export function useTeacherInvites(enabled = true) {
  return useQuery({
    queryKey: KEY,
    enabled,
    queryFn: async (): Promise<TeacherInvite[]> => {
      const { invitations } = await apiJson<{ invitations: { id: string; email: string; role: string; status: string; expires_at: string; archived?: boolean; courses?: InvitedCourse[] }[] }>("/api/invitations");
      return invitations
        .filter((i) => i.role === "teacher" && i.status === "pending" && new Date(i.expires_at) > new Date())
        .map((i) => ({ id: i.id, email: i.email, courses: i.courses ?? [] }));
    },
  });
}

/** After an invitation was sent, changed or taken away. */
export function useTeacherInvitesChanged() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: KEY });
}

/** Who is invited to teach this course. */
export const invitedTo = (invites: TeacherInvite[] | undefined, courseId: string | undefined) =>
  courseId ? (invites ?? []).find((i) => i.courses.some((c) => c.id === courseId)) : undefined;

const CoursesLink = () => <Link href="/dashboard/admin/courses" className="font-medium text-primary underline underline-offset-2">{t("admin.inviteCourses.go")}</Link>;

/**
 * The courses an invited teacher gets once they accept. One that has a teacher
 * can't be chosen (nobody's class is taken from them by an invitation); one
 * already on somebody else's invitation can, and says so.
 */
export function InviteCoursesPicker({ value, onChange, invitationId }: { value: string[]; onChange: (ids: string[]) => void; invitationId?: string }) {
  const { data: courses, isLoading, isError, refetch } = useListCourses();
  const { data: invites, isError: invitesFailed, refetch: refetchInvites } = useTeacherInvites();
  const { data: programs } = useListPrograms();
  const [search, setSearch] = useState("");
  const all = [...(courses ?? [])].sort((a, b) => Number(!!a.teacherId) - Number(!!b.teacherId) || a.title.localeCompare(b.title));
  const free = all.filter((c) => !c.teacherId).length;
  // Last term's class and this term's often have one name: what tells them apart is shown beside it.
  const called = (c: (typeof all)[number]) => `${c.title.trim()}|${c.code ?? ""}`.toLowerCase();
  const names = all.map(called);
  const twice = new Set(names.filter((n, i) => names.indexOf(n) !== i));
  const apart = (c: (typeof all)[number]) =>
    twice.has(called(c)) ? [c.term, [c.termStartDate, c.termEndDate].filter(Boolean).map((d) => formatDate(d!)).join(" – "), programs?.find((p) => p.id === c.programId)?.name].filter(Boolean).join(" · ") : "";
  const shown = all.filter((c) => value.includes(c.id) || `${c.title} ${c.code ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <fieldset className="min-w-0 space-y-1.5" data-testid="invite-courses">
      <legend className="mb-1.5 text-sm font-medium">{t("admin.inviteCourses.label")}</legend>
      <p className="text-xs text-muted-foreground">{t("admin.inviteCourses.hint")}</p>
      {isLoading ? <Skeleton className="h-24 w-full" /> : isError || (invitesFailed && !invites) ? <LoadFailed onRetry={() => { void refetch(); void refetchInvites(); }} /> : all.length === 0 ? (
        <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">{t("admin.inviteCourses.none")} <CoursesLink /></p>
      ) : (
        <>
          {all.length > 8 && (
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("admin.courses.search")} aria-label={t("admin.courses.search")} />
            </div>
          )}
          <ul className="max-h-52 divide-y overflow-y-auto rounded-md border">
            {shown.map((c) => {
              const other = invitedTo(invites?.filter((i) => i.id !== invitationId), c.id);
              const taken = !!c.teacherId && !value.includes(c.id);
              return (
                <li key={c.id}>
                  <label className={`flex items-start gap-3 px-3 py-2.5 text-sm ${taken ? "text-muted-foreground" : "cursor-pointer hover:bg-muted/50"}`}>
                    <Checkbox
                      className="mt-0.5"
                      checked={value.includes(c.id)}
                      disabled={taken}
                      onCheckedChange={(on) => onChange(on === true ? [...value, c.id] : value.filter((id) => id !== c.id))}
                    />
                    <span className="min-w-0">
                      <span className="block break-words">{c.title}{c.code ? ` (${c.code})` : ""}</span>
                      {apart(c) && <span className="block break-words text-xs text-muted-foreground" data-testid="invite-course-apart">{apart(c)}</span>}
                      {c.teacherId ? (
                        <span className="block text-xs text-muted-foreground">{t("admin.inviteCourses.taught", { name: c.teacherName ?? "" })}</span>
                      ) : other ? (
                        <span className="block break-words text-xs text-warning">{t("admin.inviteCourses.alsoInvited", { email: other.email })}</span>
                      ) : null}
                    </span>
                  </label>
                </li>
              );
            })}
            {shown.length === 0 && <li className="px-3 py-2.5 text-sm text-muted-foreground">{t("admin.inviteCourses.noMatch")}</li>}
          </ul>
          {free === 0 && !value.length ? (
            <p className="text-sm text-warning" role="status">{t("admin.inviteCourses.allTaught")} <CoursesLink /></p>
          ) : (
            <p className="text-xs text-muted-foreground" aria-live="polite" data-testid="invite-courses-count">{value.length ? t("admin.inviteCourses.chosen", { count: value.length }) : t("admin.inviteCourses.need")}</p>
          )}
        </>
      )}
    </fieldset>
  );
}

/** Changes the courses of an invitation that is still open. */
export function InviteCoursesDialog({ invite, onClose, onSaved }: { invite: TeacherInvite | null; onClose: () => void; onSaved: () => void }) {
  return (
    <Dialog open={!!invite} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words pr-6">{t("admin.inviteCourses.dialogTitle", { email: invite?.email ?? "" })}</DialogTitle>
        </DialogHeader>
        {invite && <InviteCoursesForm key={invite.id} invite={invite} onClose={onClose} onSaved={onSaved} />}
      </DialogContent>
    </Dialog>
  );
}

function InviteCoursesForm({ invite, onClose, onSaved }: { invite: TeacherInvite; onClose: () => void; onSaved: () => void }) {
  const changed = useTeacherInvitesChanged();
  // One that found a teacher since would not be given to them: it is left out here.
  const [ids, setIds] = useState(() => invite.courses.filter((c) => !c.hasTeacher).map((c) => c.id));
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await apiJson(`/api/invitations/${invite.id}/courses`, { method: "PUT", json: { courseIds: ids } });
      toast.success(t("admin.inviteCourses.saved"));
      void changed();
      onSaved();
      onClose();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <InviteCoursesPicker value={ids} onChange={setIds} invitationId={invite.id} />
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={saving}>{t("common.cancel")}</Button>
        <Button onClick={() => void save()} disabled={saving || !ids.length} data-testid="invite-courses-save">
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {t("common.save")}
        </Button>
      </DialogFooter>
    </>
  );
}
