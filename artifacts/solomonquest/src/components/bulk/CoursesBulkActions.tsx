import { useState } from "react";
import { Eye, EyeOff, UserCog } from "lucide-react";
import { useListUsers } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BulkActionBar } from "./BulkActionBar";
import { BulkRunDialog, postBulk, type BulkItem } from "./BulkRunDialog";
import type { BulkSelection } from "./useBulkSelection";
import { t } from "@/i18n";

/** Admin courses list: assign one teacher, publish or unpublish several courses. */
export function CoursesBulkActions({
  courses,
  selection,
  onFinished,
}: {
  courses: { id: string; title: string }[];
  selection: BulkSelection;
  onFinished: () => void;
}) {
  const [action, setAction] = useState<null | "teacher" | "publish" | "unpublish">(null);
  const [items, setItems] = useState<BulkItem[]>([]);
  const [teacherId, setTeacherId] = useState("");
  const { data: teachers } = useListUsers({ role: "teacher" }, { query: { enabled: action === "teacher" } as never });
  const titleById = new Map(courses.map((c) => [c.id, c.title]));

  const open = (a: "teacher" | "publish" | "unpublish") => {
    setItems(selection.selectedIds.map((id) => ({ id, label: titleById.get(id) ?? id })));
    setTeacherId("");
    setAction(a);
  };
  const common = {
    open: action !== null,
    onOpenChange: (o: boolean) => !o && setAction(null),
    items,
    onFinished: () => {
      selection.clear();
      onFinished();
    },
  };

  return (
    <>
      <BulkActionBar selection={selection} label={t("bulk.courses.barLabel")}>
        <Button size="sm" variant="outline" className="rounded-full" onClick={() => open("teacher")} data-testid="bulk-courses-teacher">
          <UserCog className="mr-1.5 h-4 w-4" />{t("bulk.courses.assignTeacher")}
        </Button>
        <Button size="sm" variant="outline" className="rounded-full" onClick={() => open("publish")} data-testid="bulk-courses-publish">
          <Eye className="mr-1.5 h-4 w-4" />{t("bulk.courses.publish")}
        </Button>
        <Button size="sm" variant="outline" className="rounded-full" onClick={() => open("unpublish")} data-testid="bulk-courses-unpublish">
          <EyeOff className="mr-1.5 h-4 w-4" />{t("bulk.courses.unpublish")}
        </Button>
      </BulkActionBar>

      {action === "teacher" && (
        <BulkRunDialog
          {...common}
          title={t("bulk.courses.teacherTitle", { count: items.length })}
          description={t("bulk.courses.teacherDesc")}
          confirmLabel={t("bulk.courses.teacherConfirm", { count: items.length })}
          canRun={!!teacherId}
          run={postBulk("/bulk/courses/update", { teacherId })}
        >
          <div className="space-y-1.5">
            <Label htmlFor="bulk-teacher">{t("bulk.courses.teacher")}</Label>
            <Select value={teacherId} onValueChange={setTeacherId}>
              <SelectTrigger id="bulk-teacher" data-testid="bulk-teacher-select"><SelectValue placeholder={t("bulk.courses.chooseTeacher")} /></SelectTrigger>
              <SelectContent>
                {(teachers ?? []).map((u) => (
                  <SelectItem key={u.id} value={u.id}>{`${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.email}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </BulkRunDialog>
      )}
      {(action === "publish" || action === "unpublish") && (
        <BulkRunDialog
          {...common}
          title={action === "publish" ? t("bulk.courses.publishTitle", { count: items.length }) : t("bulk.courses.unpublishTitle", { count: items.length })}
          description={action === "publish" ? t("bulk.courses.publishDesc") : t("bulk.courses.unpublishDesc")}
          confirmLabel={action === "publish" ? t("bulk.courses.publishConfirm", { count: items.length }) : t("bulk.courses.unpublishConfirm", { count: items.length })}
          run={postBulk("/bulk/courses/update", { isPublished: action === "publish" })}
        />
      )}
    </>
  );
}
