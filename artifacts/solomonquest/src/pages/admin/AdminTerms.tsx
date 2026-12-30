import { useMyFeatures } from "@/lib/roleFeatures";
import { LoadFailed } from "@/components/common/States";
import { okJson } from "@/lib/okJson";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { RoleLayout } from "@/components/layout/RoleLayout";
import { useAuth } from "@/contexts/AuthContext";
import { dashboardPathForRole } from "@/lib/roleHome";
import { supabase } from "@/lib/supabase";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import { BackLink } from "@/components/layout/BackLink";
import { CalendarRange, Info, Plus, Pencil, Trash2, Loader2, Users } from "lucide-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";
import { isEnglish } from "./i18nHelpers";

interface Term {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  status: "upcoming" | "active" | "completed" | "archived";
  createdAt: string;
}

interface TermCourse {
  id: string;
  title: string;
  code: string | null;
  isPublished: boolean;
  teacherId: string | null;
  teacherName: string | null;
}

async function apiFetch(path: string, options: RequestInit = {}) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session?.access_token ?? ""}`,
      ...(options.headers ?? {}),
    },
  });
}

const statusStyles: Record<Term["status"], string> = {
  upcoming: "bg-primary/10 text-primary border-primary/30",
  active: "bg-success/10 text-success border-success/30",
  completed: "bg-muted text-muted-foreground border-border",
  archived: "bg-muted text-muted-foreground border-border",
};

interface TermFormData {
  name: string;
  startDate: string;
  endDate: string;
  status: Term["status"];
}

function termStatusText(status: Term["status"]): string {
  return isEnglish() ? status : t(`admin.terms.${status}`);
}

const defaultForm: TermFormData = { name: "", startDate: "", endDate: "", status: "upcoming" };

/** Where a class is put in a term: on the course form. Schools looked for it here. */
function CourseFormNote({ go = false }: { go?: boolean }) {
  const { user } = useAuth();
  const isStaff = user?.role === "staff"; // staff manage terms, and have no Courses page
  const courses = t("nav.courses");
  return (
    <div role="note" data-testid="terms-course-note" className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm flex gap-2.5">
      <Info className="h-4 w-4 mt-0.5 shrink-0 text-primary" aria-hidden="true" />
      <div className="min-w-0 space-y-1">
        <p>{t("admin.terms.linkNote", { courses, field: t("admin.courses.semesterTerm") })}{isStaff && ` ${t("admin.terms.linkAdmin")}`}</p>
        {go && !isStaff && (
          <Link href="/dashboard/admin/courses" className="inline-flex min-h-6 items-center font-medium text-primary underline">
            {t("admin.terms.linkGo", { courses })}
          </Link>
        )}
      </div>
    </div>
  );
}

function TermFormDialog({
  term,
  open,
  onOpenChange,
  onSaved,
}: {
  term: Term | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<TermFormData>(defaultForm);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (term) {
      setForm({ name: term.name, startDate: term.startDate, endDate: term.endDate, status: term.status });
    } else {
      setForm(defaultForm);
    }
  }, [term, open]);

  const handleSave = async () => {
    if (!form.name.trim() || !form.startDate || !form.endDate) {
      toast.error(t("admin.terms.required"));
      return;
    }
    if (new Date(form.endDate) < new Date(form.startDate)) {
      toast.error(t("admin.terms.endBeforeStart"));
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch(term ? `/api/terms/${term.id}` : "/api/terms", {
        method: term ? "PATCH" : "POST",
        body: JSON.stringify(form),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || t("admin.terms.saveFailed"));
      }
      toast.success(term ? t("admin.terms.updated") : t("admin.terms.created"));
      onOpenChange(false);
      onSaved();
    } catch (err: any) {
      toast.error(err.message || t("admin.terms.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{term ? t("admin.terms.editTerm") : t("admin.terms.newTerm")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 mt-2">
          <div className="space-y-1.5">
            <Label htmlFor="adminterms-name">{t("admin.terms.name")}</Label>
            <Input id="adminterms-name"
              placeholder={t("admin.terms.namePlaceholder")}
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </div>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="adminterms-start-date">{t("admin.terms.startDate")}</Label>
              <Input id="adminterms-start-date"
                type="date"
                value={form.startDate}
                onChange={(e) => setForm((f) => ({ ...f, startDate: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="adminterms-end-date">{t("admin.terms.endDate")}</Label>
              <Input id="adminterms-end-date"
                type="date"
                value={form.endDate}
                onChange={(e) => setForm((f) => ({ ...f, endDate: e.target.value }))}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="adminterms-status">{t("admin.terms.status")}</Label>
            <Select value={form.status} onValueChange={(v) => setForm((f) => ({ ...f, status: v as Term["status"] }))}>
              <SelectTrigger id="adminterms-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="upcoming">{t("admin.terms.upcoming")}</SelectItem>
                <SelectItem value="active">{t("admin.terms.active")}</SelectItem>
                <SelectItem value="completed">{t("admin.terms.completed")}</SelectItem>
                <SelectItem value="archived">{t("admin.terms.archived")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <CourseFormNote />
        </div>
        <DialogFooter>
          <Button onClick={handleSave} disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {term ? t("admin.terms.saveChanges") : t("admin.terms.createTerm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TermScheduleDialog({ term }: { term: Term }) {
  const [open, setOpen] = useState(false);
  const [courses, setCourses] = useState<TermCourse[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    apiFetch(`/api/terms/${term.id}/courses`)
      .then(okJson)
      .then((rows) => { setCourses(rows); setFailed(false); })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [open, term.id, attempt]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 w-8 p-0" title={t("admin.terms.viewSchedule")} aria-label={t("admin.terms.viewSchedule")}>
          <Users className="h-3.5 w-3.5" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("admin.terms.schedule", { name: term.name })}</DialogTitle>
        </DialogHeader>
        <div className="border rounded-lg divide-y max-h-96 overflow-y-auto">
          {loading ? (
            <div className="p-4 space-y-2">
              <Skeleton className="h-5 w-full" />
              <Skeleton className="h-5 w-3/4" />
            </div>
          ) : failed ? (
            <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />
          ) : !courses || courses.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{t("admin.terms.noClasses")}</p>
          ) : (
            courses.map((c) => (
              <div key={c.id} className="p-3 flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium">{c.title}</p>
                  {c.code && <p className="text-xs text-muted-foreground font-mono">{c.code}</p>}
                </div>
                <div className="text-right">
                  <p className="text-sm">{c.teacherName ?? <span className="text-muted-foreground italic">{t("admin.terms.unassigned")}</span>}</p>
                  <Badge variant="outline" className="text-xs mt-0.5">
                    {c.isPublished ? t("admin.terms.published") : t("admin.terms.draft")}
                  </Badge>
                </div>
              </div>
            ))
          )}
        </div>
        <CourseFormNote go />
      </DialogContent>
    </Dialog>
  );
}

export default function AdminTerms() {
  const { terms_manage: mayManage } = useMyFeatures();
  // Staff can manage terms too (Router allows admin/super_admin/staff); they
  // get their own (student/staff) layout and back-link — the admin sidebar
  // was all links ProtectedRoute bounces a staff user away from.
  const { user } = useAuth();
  const [terms, setTerms] = useState<Term[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [editTerm, setEditTerm] = useState<Term | null>(null);

  const [failed, setFailed] = useState(false);

  const fetchTerms = () => {
    setIsLoading(true);
    setFailed(false);
    apiFetch("/api/terms")
      .then(okJson)
      .then(setTerms)
      .catch(() => setFailed(true))
      .finally(() => setIsLoading(false));
  };

  useEffect(fetchTerms, []);

  const handleDelete = async (id: string) => {
    const res = await apiFetch(`/api/terms/${id}`, { method: "DELETE" });
    if (!res.ok) {
      toast.error(t("admin.terms.deleteFailed"));
      return;
    }
    toast.success(t("admin.terms.deleted"));
    fetchTerms();
  };

  return (
    <RoleLayout>
      <BackLink href={dashboardPathForRole(user?.role)} label={t("admin.terms.backToDashboard")} />
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1>
              {t("admin.terms.title")}
            </h1>
            <p className="text-muted-foreground mt-0.5">
              {t("admin.terms.subtitle")}
            </p>
          </div>
          {mayManage && (
            <Button
              onClick={() => {
                setEditTerm(null);
                setFormOpen(true);
              }}
            >
              <Plus className="mr-2 h-4 w-4" />
              {t("admin.terms.newTerm")}
            </Button>
          )}
        </div>

        <CourseFormNote go />

        <Card className="border-0 shadow-sm">
          <CardContent className="p-0">
            {isLoading ? (
              <div className="p-4 space-y-3">
                {[1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : failed ? (
              <LoadFailed onRetry={fetchTerms} className="m-4" />
            ) : terms.length === 0 ? (
              <p className="p-10 text-center text-sm text-muted-foreground">
                {t("admin.terms.empty")}
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/30">
                    <TableHead className="font-semibold">{t("admin.terms.name")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.terms.dates")}</TableHead>
                    <TableHead className="font-semibold">{t("admin.terms.status")}</TableHead>
                    <TableHead className="font-semibold text-right">{t("admin.terms.actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {terms.map((term) => (
                    <TableRow key={term.id} className="hover:bg-muted/30">
                      <TableCell className="font-medium text-sm">{term.name}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDate(term.startDate)}
                        {" – "}
                        {formatDate(term.endDate)}
                      </TableCell>
                      <TableCell>
                        <Badge className={`border text-xs ${statusStyles[term.status]}`}>{termStatusText(term.status)}</Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <TermScheduleDialog term={term} />
                          {mayManage && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 w-8 p-0"
                              aria-label={t("admin.terms.editLabel", { name: term.name })}
                              onClick={() => {
                                setEditTerm(term);
                                setFormOpen(true);
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          {mayManage && (
                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button variant="ghost" size="sm" aria-label={t("admin.terms.deleteLabel", { name: term.name })} className="h-8 w-8 p-0 text-destructive hover:text-destructive hover:bg-destructive/20">
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>{t("admin.terms.deleteTitle", { name: term.name })}</AlertDialogTitle>
                                  <AlertDialogDescription>
                                    {t("admin.terms.deleteDesc")}
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                                  <AlertDialogAction onClick={() => handleDelete(term.id)}>{t("common.delete")}</AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      <TermFormDialog term={editTerm} open={formOpen} onOpenChange={setFormOpen} onSaved={fetchTerms} />
    </RoleLayout>
  );
}
