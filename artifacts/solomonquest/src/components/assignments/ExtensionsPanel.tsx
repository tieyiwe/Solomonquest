import { LoadFailed } from "@/components/common/States";
import { useEffect, useState, useCallback } from "react";
import { format } from "date-fns";
import { CalendarClock, Loader2, Trash2, Plus } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { t } from "@/i18n";
import { formatDate, formatDateTime } from "@/i18n/format";
import { useBulkSelection } from "@/components/bulk/useBulkSelection";
import { BulkHeaderCheckbox, BulkRowCheckbox } from "@/components/bulk/BulkActionBar";
import { BulkRunDialog, postBulk, type BulkItem } from "@/components/bulk/BulkRunDialog";

export interface StudentExtension {
  id: string;
  assignmentId: string;
  studentId: string;
  studentName: string | null;
  extendedDueAt: string;
  waivePenalty: boolean;
  reason: string | null;
}

interface ExtensionsResponse {
  available: boolean;
  extensions: StudentExtension[];
  students: { studentId: string; studentName: string }[];
}

async function api(path: string, init: RequestInit = {}) {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${data.session?.access_token ?? ""}`,
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? t("course.errors.requestFailed", { status: String(res.status) }));
  }
  return res.status === 204 ? null : res.json();
}

/** Local "yyyy-MM-ddTHH:mm" for a datetime-local input. */
function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : format(d, "yyyy-MM-dd'T'HH:mm");
}

/**
 * Teacher UI for per-student extensions on one assignment: pick a student,
 * a new due date, optionally waive the late penalty. Shown inside the
 * assignment's submissions panel.
 */
export function ExtensionsPanel({
  assignmentId,
  dueDate,
  onChanged,
}: {
  assignmentId: string;
  dueDate?: string | null;
  onChanged?: () => void;
}) {
  const [data, setData] = useState<ExtensionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [studentId, setStudentId] = useState("");
  const [when, setWhen] = useState("");
  const [waive, setWaive] = useState(false);
  const [reason, setReason] = useState("");
  // "Several students": the same new date for everyone ticked (POST /bulk/assignments/:id/extensions).
  const [many, setMany] = useState(false);
  const [bulkItems, setBulkItems] = useState<BulkItem[] | null>(null);
  // Frozen when the confirm opens, so clearing the form after the run can't change it.
  const [bulkPayload, setBulkPayload] = useState<{ extendedDueAt: string; waivePenalty: boolean; reason: string | null } | null>(null);
  const roster = data?.students ?? [];
  const selection = useBulkSelection(roster.map((s) => s.studentId));

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api(`/assignments/${assignmentId}/extensions`));
    } catch (err: any) {
      toast.error(err.message || t("assignment.extensions.loadError"));
    } finally {
      setLoading(false);
    }
  }, [assignmentId]);

  useEffect(() => {
    load();
  }, [load]);

  const startEdit = (ext: StudentExtension) => {
    setStudentId(ext.studentId);
    setWhen(toLocalInput(ext.extendedDueAt));
    setWaive(ext.waivePenalty);
    setReason(ext.reason ?? "");
  };

  const saveMany = () => {
    if (selection.count === 0) {
      toast.error(t("bulk.extensions.chooseStudents"));
      return;
    }
    if (!when || isNaN(Date.parse(when))) {
      toast.error(t("assignment.extensions.chooseDate"));
      return;
    }
    const nameById = new Map(roster.map((s) => [s.studentId, s.studentName]));
    setBulkPayload({ extendedDueAt: new Date(when).toISOString(), waivePenalty: waive, reason: reason || null });
    setBulkItems(selection.selectedIds.map((id) => ({ id, label: nameById.get(id) ?? id })));
  };

  const save = async () => {
    if (!studentId) {
      toast.error(t("assignment.extensions.chooseStudent"));
      return;
    }
    if (!when || isNaN(Date.parse(when))) {
      toast.error(t("assignment.extensions.chooseDate"));
      return;
    }
    setSaving(true);
    try {
      await api(`/assignments/${assignmentId}/extensions/${studentId}`, {
        method: "PUT",
        body: JSON.stringify({ extendedDueAt: new Date(when).toISOString(), waivePenalty: waive, reason: reason || null }),
      });
      toast.success(t("assignment.extensions.saved"));
      setStudentId("");
      setWhen("");
      setWaive(false);
      setReason("");
      await load();
      onChanged?.();
    } catch (err: any) {
      toast.error(err.message || t("assignment.extensions.saveError"));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (ext: StudentExtension) => {
    try {
      await api(`/assignments/${assignmentId}/extensions/${ext.studentId}`, { method: "DELETE" });
      toast.success(t("assignment.extensions.removed"));
      await load();
      onChanged?.();
    } catch (err: any) {
      toast.error(err.message || t("assignment.extensions.removeError"));
    }
  };

  return (
    <div className="space-y-3 rounded-lg border bg-card p-3" data-testid="extensions-panel">
      <div className="flex items-center gap-2">
        <CalendarClock className="h-4 w-4 text-primary" />
        <p className="text-sm font-semibold">{t("assignment.extensions.title")}</p>
        {dueDate && (
          <span className="text-xs text-muted-foreground ml-auto">
            {t("assignment.extensions.classDue", { date: formatDate(dueDate, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) })}
          </span>
        )}
      </div>

      {loading ? (
        <p className="text-xs text-muted-foreground flex items-center gap-1">
          <Loader2 className="h-3 w-3 animate-spin" /> {t("common.loading")}
        </p>
      ) : !data ? (
        <LoadFailed onRetry={() => void load()} />
      ) : !data.available ? (
        <p className="text-xs text-muted-foreground">
          {t("assignment.extensions.unavailable")}
        </p>
      ) : (
        <>
          {data && data.extensions.length > 0 ? (
            <ul className="divide-y rounded-md border">
              {data.extensions.map((ext) => (
                <li key={ext.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="font-medium">{ext.studentName ?? t("common.roles.student")}</span>
                  <span className="text-xs text-muted-foreground">
                    {t("assignment.extensions.due", { date: formatDateTime(ext.extendedDueAt) })}
                  </span>
                  {ext.waivePenalty && (
                    <Badge variant="outline" className="text-[11px] border-success/40 text-success">
                      {t("assignment.extensions.penaltyWaived")}
                    </Badge>
                  )}
                  <div className="ml-auto flex gap-1">
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => startEdit(ext)}>
                      {t("common.edit")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-destructive hover:text-destructive"
                      aria-label={t("assignment.extensions.removeFor", { name: ext.studentName ?? t("assignment.extensions.studentLower") })}
                      onClick={() => remove(ext)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">{t("assignment.extensions.none")}</p>
          )}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex items-center gap-2 sm:col-span-2">
              <Switch id={`ext-many-${assignmentId}`} checked={many} onCheckedChange={(v) => { setMany(v); selection.clear(); }} data-testid="ext-many" />
              <Label htmlFor={`ext-many-${assignmentId}`} className="text-xs">{t("bulk.extensions.several")}</Label>
            </div>
            {many ? (
              <div className="space-y-1 sm:col-span-2" data-testid="ext-many-list">
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <BulkHeaderCheckbox selection={selection} />
                  {t("bulk.extensions.selectedOf", { count: selection.count, total: roster.length })}
                </label>
                <ul className="max-h-48 overflow-y-auto rounded-md border divide-y">
                  {roster.map((s) => (
                    <li key={s.studentId}>
                      <label className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer">
                        <BulkRowCheckbox selection={selection} id={s.studentId} name={s.studentName} />
                        <span className="truncate">{s.studentName}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
            <div className="space-y-1">
              <Label className="text-xs">{t("common.roles.student")}</Label>
              <Select value={studentId} onValueChange={setStudentId}>
                <SelectTrigger className="h-8 text-xs" aria-label={t("common.roles.student")}>
                  <SelectValue placeholder={t("assignment.extensions.chooseStudent")} />
                </SelectTrigger>
                <SelectContent>
                  {(data?.students ?? []).map((s) => (
                    <SelectItem key={s.studentId} value={s.studentId}>
                      {s.studentName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            )}
            <div className="space-y-1">
              <Label htmlFor={`ext-when-${assignmentId}`} className="text-xs">{t("assignment.extensions.newDueDate")}</Label>
              <Input
                id={`ext-when-${assignmentId}`}
                type="datetime-local"
                className="h-8 text-xs"
                value={when}
                onChange={(e) => setWhen(e.target.value)}
              />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor={`ext-reason-${assignmentId}`} className="text-xs">{t("assignment.extensions.reason")}</Label>
              <Input
                id={`ext-reason-${assignmentId}`}
                className="h-8 text-xs"
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <div className="flex items-center gap-2">
              <Switch id={`ext-waive-${assignmentId}`} checked={waive} onCheckedChange={setWaive} />
              <Label htmlFor={`ext-waive-${assignmentId}`} className="text-xs">{t("assignment.extensions.waive")}</Label>
            </div>
            <div className="flex justify-end">
              {many ? (
                <Button size="sm" className="h-8" onClick={saveMany} data-testid="ext-many-save">
                  <Plus className="h-3.5 w-3.5 mr-1" />
                  {t("bulk.extensions.grantN", { count: selection.count })}
                </Button>
              ) : (
              <Button size="sm" className="h-8" onClick={save} disabled={saving}>
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Plus className="h-3.5 w-3.5 mr-1" />}
                {t("assignment.extensions.save")}
              </Button>
              )}
            </div>
          </div>
        </>
      )}
      {bulkItems && bulkPayload && (
        <BulkRunDialog
          open
          onOpenChange={(o) => !o && setBulkItems(null)}
          items={bulkItems}
          title={t("bulk.extensions.title", { count: bulkItems.length })}
          description={t("bulk.extensions.desc", { date: formatDateTime(bulkPayload.extendedDueAt) })}
          confirmLabel={t("bulk.extensions.confirm", { count: bulkItems.length })}
          doneLabel={t("bulk.extensions.granted")}
          run={postBulk(`/bulk/assignments/${assignmentId}/extensions`, bulkPayload, "studentIds")}
          onFinished={async () => {
            selection.clear();
            setWhen("");
            setWaive(false);
            setReason("");
            await load();
            onChanged?.();
          }}
        />
      )}
    </div>
  );
}
