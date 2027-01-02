import { useEffect, useRef, useState } from "react";
import { useLatest } from "@/lib/latest";
import { loadFailed } from "@/lib/okJson";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Link } from "wouter";
import {
  AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Loader2, Upload, XCircle, RotateCcw, Send,
} from "lucide-react";
import { AdminLayout } from "@/components/layout/AdminLayout";
import PageHeader from "@/components/layout/PageHeader";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiJson } from "@/lib/apiClient";
import { nextDayTime, platformRefusal } from "@/lib/platformStatus";
import { supabase } from "@/lib/supabase";
import { downloadCsv, parseCsv, readTextFile } from "@/lib/csv";
import { HelpLink } from "@/help/components/HelpLink";
import { hasKey, t } from "@/i18n";

type Kind = "students" | "courses" | "prior-grades";
const MAX_ROWS: Record<Kind, number> = { students: 500, courses: 500, "prior-grades": 10000 };
const MAX_BYTES: Record<Kind, number> = { students: 5 * 1024 * 1024, courses: 5 * 1024 * 1024, "prior-grades": 8 * 1024 * 1024 };
/** The preview table renders at most this many rows (problems first when filtered). */
const PREVIEW_LIMIT = 500;

// `label` is the CSV column name (kept as is); `hint` is a translation key.
interface ColumnSpec { key: string; label: string; required?: boolean; aliases: string[]; hint: string; preview?: boolean }

const COLUMNS: Record<Kind, ColumnSpec[]> = {
  students: [
    { key: "name", label: "name", required: true, aliases: ["name", "fullname", "studentname", "student"], hint: "admin.bulk.hintName" },
    { key: "firstName", label: "first_name", aliases: ["firstname", "first", "givenname"], hint: "admin.bulk.hintInsteadOfName", preview: false },
    { key: "lastName", label: "last_name", aliases: ["lastname", "last", "surname", "familyname"], hint: "admin.bulk.hintInsteadOfName", preview: false },
    { key: "email", label: "email", required: true, aliases: ["email", "emailaddress", "mail", "studentemail"], hint: "onboard.import.hintStudentEmail" },
    { key: "studentId", label: "student_id", aliases: ["studentid", "uniquestudentid", "existingstudentid", "id"], hint: "onboard.import.hintStudentId" },
    { key: "program", label: "program", aliases: ["program", "programme", "programname", "programcode"], hint: "admin.bulk.hintStudentProgram" },
    { key: "courses", label: "courses", aliases: ["courses", "course", "coursecodes", "coursecode", "coursetitles"], hint: "admin.bulk.hintCourses" },
    { key: "parentEmails", label: "parent_emails", aliases: ["parentemails", "parentemail", "parents", "parent", "guardianemail", "guardianemails", "guardian"], hint: "onboard.import.hintParentEmails" },
    { key: "parentNames", label: "parent_names", aliases: ["parentnames", "parentname", "parentfullname", "parentfullnames", "guardiannames", "guardianname"], hint: "onboard.import.hintParentNames", preview: false },
  ],
  courses: [
    { key: "title", label: "title", required: true, aliases: ["title", "name", "coursetitle", "coursename", "course"], hint: "admin.bulk.hintTitle" },
    { key: "code", label: "code", aliases: ["code", "coursecode"], hint: "admin.bulk.hintCode" },
    { key: "description", label: "description", aliases: ["description", "summary", "details"], hint: "admin.bulk.hintOptional" },
    { key: "teacherEmail", label: "teacher_email", aliases: ["teacheremail", "teacher", "instructoremail", "instructor"], hint: "admin.bulk.hintTeacher" },
    { key: "program", label: "program", aliases: ["program", "programme", "programname", "programcode"], hint: "admin.bulk.hintProgram" },
    { key: "term", label: "term", aliases: ["term", "termname", "semester", "cycle"], hint: "admin.bulk.hintTerm" },
  ],
  "prior-grades": [
    { key: "studentEmail", label: "student_email", required: true, aliases: ["studentemail", "email", "emailaddress", "student"], hint: "onboard.import.hintPriorStudent" },
    { key: "studentId", label: "student_id", aliases: ["studentid", "uniquestudentid", "id"], hint: "onboard.import.hintPriorStudentId", preview: false },
    { key: "nameInFile", label: "student_name", aliases: ["studentname", "name", "fullname"], hint: "onboard.import.hintPriorName", preview: false },
    { key: "course", label: "course", required: true, aliases: ["course", "coursename", "coursetitle", "title", "subject"], hint: "onboard.import.hintPriorCourse" },
    { key: "courseCode", label: "course_code", aliases: ["coursecode", "code"], hint: "onboard.import.hintPriorCode" },
    { key: "term", label: "term", required: true, aliases: ["term", "termname", "semester", "period"], hint: "onboard.import.hintPriorTerm" },
    { key: "schoolYear", label: "school_year", aliases: ["schoolyear", "year", "academicyear"], hint: "onboard.import.hintPriorYear" },
    { key: "termStart", label: "term_start", aliases: ["termstart", "termstartdate", "startdate", "date"], hint: "onboard.import.hintPriorStart", preview: false },
    { key: "percent", label: "percent", aliases: ["percent", "percentage", "finalpercent", "score", "mark", "pct"], hint: "onboard.import.hintPriorPercent" },
    { key: "letter", label: "letter_grade", aliases: ["lettergrade", "letter", "grade", "finalgrade"], hint: "onboard.import.hintPriorLetter" },
    { key: "credits", label: "credits", aliases: ["credits", "credit", "credithours", "units"], hint: "onboard.import.hintPriorCredits" },
    { key: "completed", label: "completed", aliases: ["completed", "complete", "status"], hint: "onboard.import.hintPriorCompleted" },
    { key: "sourceInstitution", label: "source_institution", aliases: ["sourceinstitution", "source", "institution", "previousschool", "transferredfrom", "school"], hint: "onboard.import.hintPriorSource", preview: false },
    { key: "note", label: "note", aliases: ["note", "notes", "comment", "comments"], hint: "onboard.import.hintPriorNote", preview: false },
  ],
};

const TEMPLATES: Record<Kind, string[][]> = {
  students: [
    ["name", "email", "student_id", "program", "courses", "parent_emails", "parent_names"],
    ["Amara Okafor", "amara.okafor@example.com", "", "High School Diploma", "", "ngozi.okafor@example.com", "Ngozi Okafor"],
    ["Priya Shah", "priya.shah@example.com", "", "", "MATH-201; HIST-110", "", ""],
  ],
  courses: [
    ["title", "code", "description", "teacher_email", "program", "term"],
    ["Algebra II", "MATH-201", "Quadratics, polynomials and functions.", "teacher@example.com", "High School Diploma", "Fall 2026"],
    ["World History", "HIST-110", "", "", "", ""],
  ],
  "prior-grades": [
    ["student_email", "student_id", "course", "course_code", "term", "school_year", "term_start", "percent", "letter_grade", "credits", "completed", "source_institution", "note"],
    ["amara.okafor@example.com", "", "Algebra I", "MATH-101", "Fall", "2024-2025", "2024-09-02", "91", "", "1", "yes", "Riverside High", ""],
    ["amara.okafor@example.com", "", "World History", "", "Spring", "2024-2025", "2025-01-13", "", "B+", "1", "yes", "Riverside High", ""],
    ["priya.shah@example.com", "", "Chemistry", "CHEM-1", "Fall", "2025-2026", "", "78.5", "C", "0.5", "no", "Lakeside Academy", "Transferred mid-year"],
  ],
};

interface Issue { code: string; message: string; params?: Record<string, string | number> }

interface PreviewRow {
  row: number;
  errors: string[];
  warnings: string[];
  errorCodes?: Issue[];
  warningCodes?: Issue[];
  action?: string | null;
  [k: string]: unknown;
}

interface CommitResult {
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  results: { row: number; label: string; success: boolean; skipped?: boolean; error?: string; code?: string; action?: string; invitationId?: string; held?: boolean }[];
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z]/g, "");

function mapRows(kind: Kind, table: string[][]): { rows: Record<string, string>[]; unknown: string[]; missing: string[] } {
  const [header, ...body] = table;
  const specs = COLUMNS[kind];
  const index: Record<string, number> = {};
  const unknown: string[] = [];
  header.forEach((h, i) => {
    const n = norm(h);
    const spec = specs.find((s) => s.aliases.includes(n));
    if (spec && index[spec.key] === undefined) index[spec.key] = i;
    else if (h.trim()) unknown.push(h.trim());
  });
  const has = (k: string) => index[k] !== undefined;
  const missing = specs
    .filter((s) => s.required && !has(s.key))
    .filter((s) => {
      // Alternatives: a first name instead of name; a student ID instead of the email; a course code instead of the course name.
      if (kind === "students" && s.key === "name") return !has("firstName") && !has("studentId");
      if (kind === "students" && s.key === "email") return !has("studentId");
      if (kind === "prior-grades" && s.key === "studentEmail") return !has("studentId");
      if (kind === "prior-grades" && s.key === "course") return !has("courseCode");
      return true;
    })
    .map((s) => s.label);
  const rows = body.map((cells) => {
    const r: Record<string, string> = {};
    for (const s of specs) if (has(s.key)) r[s.key] = (cells[index[s.key]] ?? "").trim();
    // A "student" column may hold a student ID instead of an email.
    if (kind === "prior-grades" && r.studentEmail && !r.studentEmail.includes("@") && !r.studentId) {
      r.studentId = r.studentEmail;
      r.studentEmail = "";
    }
    return r;
  });
  return { rows, unknown, missing };
}

/** A row problem in the page's language when the server sent a known code. */
function issueText(i: Issue | undefined, fallback: string): string {
  if (i && hasKey(`onboard.issue.${i.code}`)) return t(`onboard.issue.${i.code}`, i.params);
  return fallback;
}

function StatusIcon({ r }: { r: PreviewRow }) {
  if (r.errors.length) return <XCircle className="h-4 w-4 text-destructive" aria-label={t("admin.bulk.statusError")} />;
  if (r.warnings.length) return <AlertTriangle className="h-4 w-4 text-warning" aria-label={t("admin.bulk.statusWarning")} />;
  return <CheckCircle2 className="h-4 w-4 text-success" aria-label={t("admin.bulk.statusOk")} />;
}

function ActionBadge({ action }: { action?: string | null }) {
  if (!action) return null;
  const update = action !== "invite" && action !== "create";
  return (
    <Badge variant="outline" className={update ? "border-primary/40 text-primary" : "border-success/40 text-success"}>
      {t(`onboard.import.action.${action}`)}
    </Badge>
  );
}

async function downloadPriorExport() {
  const { data } = await supabase.auth.getSession();
  const res = await fetch("/api/prior-grades/export", { headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}` } });
  if (!res.ok) throw new Error(t("onboard.import.exportFailed"));
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "past-grades.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function AdminBulkImport() {
  const qc = useQueryClient();
  const [kind, setKind] = useState<Kind>("students");
  const [fileName, setFileName] = useState("");
  const [raw, setRaw] = useState<Record<string, string>[] | null>(null);
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [busy, setBusy] = useState<"validate" | "commit" | "send" | null>(null);
  const [result, setResult] = useState<CommitResult | null>(null);
  const [showOnly, setShowOnly] = useState<"all" | "problems">("all");
  const [sendNow, setSendNow] = useState(true);
  /** What the school may still e-mail today (null: no limit). */
  const [daily, setDaily] = useState<{ limit: number; left: number } | null>(null);
  const [sentCount, setSentCount] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Half an import: the browser asks before leaving.
  useEffect(() => {
    if (busy !== "commit") return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  const reset = () => {
    setFileName(""); setRaw(null); setPreview(null); setNotes([]); setResult(null); setShowOnly("all"); setSentCount(null);
  };

  /** The server's check of these rows, shown under "Check before importing". */
  const latest = useLatest();
  const check = async (rows: Record<string, string>[]) => {
    const stillWanted = latest();
    setBusy("validate");
    try {
      const r = await apiJson<{ rows: PreviewRow[]; invitations?: { limit: number; left: number } | null }>(`/api/bulk-import/${kind}/validate`, { method: "POST", json: { rows } });
      if (stillWanted()) { setPreview(r.rows); setDaily(r.invitations ?? null); }
    } catch (e) {
      if (stillWanted()) toast.error((e as Error).message);
    } finally {
      if (stillWanted()) setBusy(null);
    }
  };

  const onFile = async (file: File) => {
    // One file at a time: the rows that are imported are the ones on the screen.
    if (busy) return;
    const stillWanted = latest();
    reset();
    setFileName(file.name);
    if (file.size > MAX_BYTES[kind]) { toast.error(t("onboard.import.tooLarge", { mb: MAX_BYTES[kind] / 1024 / 1024 })); return; }
    const text = await readTextFile(file);
    const table = parseCsv(text);
    if (table.length < 2) { toast.error(t("admin.bulk.noRows")); return; }
    const { rows, unknown, missing } = mapRows(kind, table);
    if (missing.length) {
      toast.error(t("admin.bulk.missingColumns", { count: missing.length, columns: missing.join(", ") }));
      return;
    }
    if (rows.length > MAX_ROWS[kind]) {
      toast.error(t("admin.bulk.tooManyRows", { rows: rows.length, max: MAX_ROWS[kind] }));
      return;
    }
    if (!stillWanted()) return;
    setNotes(unknown.length ? [t("admin.bulk.ignoredColumns", { count: unknown.length, columns: unknown.join(", ") })] : []);
    setRaw(rows);
    await check(rows);
  };

  const valid = (preview ?? []).filter((r) => r.errors.length === 0);
  const withErrors = (preview ?? []).filter((r) => r.errors.length > 0);
  const withWarnings = (preview ?? []).filter((r) => r.errors.length === 0 && r.warnings.length > 0);
  const toSend = valid.filter((r) => r.action === "invite").length;
  const updates = valid.filter((r) => r.action && r.action !== "invite" && r.action !== "create").length;

  const commit = async () => {
    if (!raw) return;
    setBusy("commit");
    try {
      const r = await apiJson<CommitResult>(`/api/bulk-import/${kind}/commit`, {
        method: "POST",
        json: { rows: raw, ...(kind === "students" ? { sendInvitations: sendNow } : {}) },
      });
      setResult(r);
      qc.invalidateQueries();
      if (kind === "students") {
        const invited = r.results.filter((x) => x.action === "invited");
        // One whose e-mail didn't leave is held too: it isn't counted as sent.
        const sent = invited.filter((x) => !x.held).length;
        toast.success(sendNow && (sent > 0 || !invited.length) ? t("admin.bulk.invitationsSent", { count: sent }) : t("onboard.import.invitationsHeld", { count: invited.length }));
      } else if (kind === "courses") toast.success(t("admin.bulk.coursesCreated", { count: r.succeeded }));
      else toast.success(t("onboard.import.gradesSaved", { count: r.succeeded }));
      setBusy(null);
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(null);
      // The answer was lost, not necessarily the import: check again, so that
      // what is there already says so instead of being made twice.
      if (loadFailed(e)) await check(raw);
    }
  };

  const heldIds = (result?.results ?? []).filter((x) => x.success && x.held && x.invitationId).map((x) => x.invitationId!) ;
  const sendHeld = async () => {
    setBusy("send");
    let done = 0;
    try {
      for (let i = 0; i < heldIds.length; i += 200) {
        const r = await apiJson<{ succeeded: number }>("/api/bulk/invitations/send", { method: "POST", json: { ids: heldIds.slice(i, i + 200) } });
        done += r.succeeded;
      }
      setSentCount(done);
      toast.success(t("admin.bulk.invitationsSent", { count: done }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const specs = COLUMNS[kind];
  const header = specs.filter((s) => s.preview !== false);
  // The preview's own field names for the prior-grades kind.
  const previewKey = (k: string) => (kind === "prior-grades" && k === "studentEmail" ? "student" : k);

  const downloadErrors = () => {
    const rowLabel = (src: Record<string, string>, s: ColumnSpec) =>
      src[s.key] ?? (s.key === "name" ? `${src.firstName ?? ""} ${src.lastName ?? ""}`.trim() : "");
    if (result) {
      const bad = result.results.filter((r) => !r.success);
      downloadCsv(t("admin.bulk.errorsCsv", { kind }), [
        [t("admin.bulk.csvRow"), ...specs.map((s) => s.label), t("admin.bulk.csvError")],
        ...bad.map((b) => [b.row, ...specs.map((s) => rowLabel(raw?.[b.row - 2] ?? {}, s)), platformRefusal(b.code) ?? b.error ?? ""]),
      ]);
    } else if (preview) {
      downloadCsv(t("admin.bulk.errorsCsv", { kind }), [
        [t("admin.bulk.csvRow"), ...specs.map((s) => s.label), t("admin.bulk.csvError")],
        ...withErrors.map((r) => [r.row, ...specs.map((s) => rowLabel(raw?.[r.row - 2] ?? {}, s)), r.errors.map((e, i) => issueText(r.errorCodes?.[i], e)).join("; ")]),
      ]);
    }
  };

  const filtered = (preview ?? []).filter((r) => showOnly === "all" || r.errors.length > 0 || r.warnings.length > 0);
  const shown = filtered.slice(0, PREVIEW_LIMIT);
  const chooseLabel = kind === "students" ? t("admin.bulk.chooseStudents") : kind === "courses" ? t("admin.bulk.chooseCourses") : t("onboard.import.choosePrior");
  const commitLabel =
    kind === "students"
      ? sendNow ? t("admin.bulk.inviteStudents", { count: valid.length }) : t("onboard.import.importStudents", { count: valid.length })
      : kind === "courses" ? t("admin.bulk.createCourses", { count: valid.length }) : t("onboard.import.importGrades", { count: valid.length });

  return (
    <AdminLayout>
      <PageHeader
        icon={Upload}
        title={t("admin.bulk.title")}
        actions={<HelpLink slug="admin-bulk-import" label={t("admin.bulk.help")} />}
        description={t("admin.bulk.description")}
      />

      <Tabs value={kind} onValueChange={(v) => { if (busy === "commit" || busy === "send") return; latest(); setBusy(null); setKind(v as Kind); reset(); }} className="sq-wrap-buttons">
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="students">{t("admin.bulk.tabStudents")}</TabsTrigger>
          <TabsTrigger value="courses">{t("admin.bulk.tabCourses")}</TabsTrigger>
          <TabsTrigger value="prior-grades" data-testid="tab-prior-grades">{t("onboard.import.tabPrior")}</TabsTrigger>
        </TabsList>
      </Tabs>
      {kind === "prior-grades" && (
        <p className="mt-3 text-sm text-muted-foreground">{t("onboard.import.priorIntro")}</p>
      )}

      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-5">
          {!result && (
            <Card>
              <CardContent className="pt-6">
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  data-testid="csv-input"
                  onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }}
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) onFile(f); }}
                  className="flex w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border px-4 py-10 text-center transition-colors hover:border-primary/50 hover:bg-muted/40"
                >
                  {busy === "validate" ? <Loader2 className="h-8 w-8 animate-spin text-primary" /> : <FileSpreadsheet className="h-8 w-8 text-primary" />}
                  <span className="font-medium break-all">{fileName ? fileName : chooseLabel}</span>
                  <span className="text-sm text-muted-foreground">{t("admin.bulk.dragHere", { max: MAX_ROWS[kind] })}</span>
                </button>
                {notes.map((n) => <p key={n} className="mt-3 text-xs text-muted-foreground">{n}</p>)}
              </CardContent>
            </Card>
          )}

          {preview && !result && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">{t("admin.bulk.checkBefore")}</CardTitle>
                <CardDescription>
                  {kind === "students"
                    ? sendNow ? t("admin.bulk.checkStudents") : t("onboard.import.checkStudentsHeld")
                    : kind === "courses" ? t("admin.bulk.checkCourses") : t("onboard.import.checkPrior")}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap gap-2 text-sm" data-testid="import-summary">
                  <Badge variant="outline" className="gap-1 border-success/40 text-success"><CheckCircle2 className="h-3.5 w-3.5" /> {t("admin.bulk.ready", { count: valid.length })}</Badge>
                  {updates > 0 && <Badge variant="outline" className="gap-1 border-primary/40 text-primary">{t("onboard.import.updatesCount", { count: updates })}</Badge>}
                  {withWarnings.length > 0 && <Badge variant="outline" className="gap-1 border-warning/40 text-warning"><AlertTriangle className="h-3.5 w-3.5" /> {t("admin.bulk.withWarnings", { count: withWarnings.length })}</Badge>}
                  {withErrors.length > 0 && <Badge variant="outline" className="gap-1 border-destructive/40 text-destructive"><XCircle className="h-3.5 w-3.5" /> {t("admin.bulk.withErrors", { count: withErrors.length })}</Badge>}
                  <div className="ml-auto flex gap-1">
                    <Button size="sm" variant={showOnly === "all" ? "secondary" : "ghost"} aria-pressed={showOnly === "all"} onClick={() => setShowOnly("all")}>{t("admin.bulk.allRows")}</Button>
                    <Button size="sm" variant={showOnly === "problems" ? "secondary" : "ghost"} aria-pressed={showOnly === "problems"} onClick={() => setShowOnly("problems")}>{t("admin.bulk.problems")}</Button>
                  </div>
                </div>

                <div className="max-h-[55vh] overflow-auto rounded-lg border" data-testid="import-preview">
                  <table className="w-full min-w-[640px] text-sm">
                    <thead className="sticky top-0 bg-muted text-left text-xs uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="w-10 px-3 py-2">{t("admin.bulk.row")}</th>
                        <th className="w-8 px-1 py-2"><span className="sr-only">{t("admin.bulk.status")}</span></th>
                        {kind !== "courses" && <th className="px-3 py-2">{t("onboard.import.colAction")}</th>}
                        {header.map((s) => <th key={s.key} className="px-3 py-2">{s.label}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((r) => (
                        <tr key={r.row} className={`border-t align-top ${r.errors.length ? "bg-destructive/5" : r.warnings.length ? "bg-warning/5" : ""}`}>
                          <td className="px-3 py-2 text-muted-foreground">{r.row}</td>
                          <td className="px-1 py-2"><StatusIcon r={r} /></td>
                          {kind !== "courses" && <td className="px-3 py-2"><ActionBadge action={r.action} /></td>}
                          {header.map((s, i) => (
                            <td key={s.key} className="max-w-[220px] px-3 py-2">
                              <div className="truncate">{String(r[previewKey(s.key)] ?? "") || <span className="text-muted-foreground">—</span>}</div>
                              {i === 0 && kind === "prior-grades" && typeof r.studentName === "string" && r.studentName && (
                                <div className="truncate text-xs text-muted-foreground">{r.studentName}</div>
                              )}
                              {i === 0 && (r.errors.length > 0 || r.warnings.length > 0) && (
                                <ul className="mt-1 space-y-0.5 text-xs">
                                  {r.errors.map((e, k) => <li key={`e${k}`} className="text-destructive">{issueText(r.errorCodes?.[k], e)}</li>)}
                                  {r.warnings.map((w, k) => <li key={`w${k}`} className="text-warning">{issueText(r.warningCodes?.[k], w)}</li>)}
                                </ul>
                              )}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {filtered.length > shown.length && (
                  <p className="text-xs text-muted-foreground">{t("onboard.import.previewLimited", { shown: shown.length, total: filtered.length })}</p>
                )}

                {kind === "students" && (
                  <div className="flex items-start gap-3 rounded-lg border p-3">
                    <Switch id="send-now" checked={sendNow} onCheckedChange={setSendNow} data-testid="send-now" />
                    <div className="min-w-0">
                      <Label htmlFor="send-now" className="font-medium">{t("onboard.import.sendNow")}</Label>
                      <p className="text-xs text-muted-foreground">{sendNow ? t("onboard.import.sendNowOn") : t("onboard.import.sendNowOff")}</p>
                      {sendNow && daily && toSend > daily.left && (
                        <p className="mt-1 text-sm text-warning" role="status" data-testid="over-daily-limit">{t("onboard.import.overDailyLimit", { left: daily.left, limit: daily.limit, count: toSend, time: nextDayTime() })}</p>
                      )}
                    </div>
                  </div>
                )}

                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
                  <Button variant="ghost" disabled={busy === "commit"} onClick={() => { latest(); setBusy(null); reset(); }}><RotateCcw className="mr-1.5 h-4 w-4" /> {t("admin.bulk.startOver")}</Button>
                  {withErrors.length > 0 && (
                    <Button variant="outline" onClick={downloadErrors}><Download className="mr-1.5 h-4 w-4" /> {t("admin.bulk.downloadErrors")}</Button>
                  )}
                  <Button onClick={commit} disabled={valid.length === 0 || !!busy} data-testid="import-commit">
                    {busy === "commit" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {commitLabel}
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {result && (
            <Card data-testid="import-result">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <CheckCircle2 className="h-5 w-5 text-success" /> {t("admin.bulk.finished")}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-3 gap-3 text-center">
                  <div className="rounded-lg border p-3"><div className="text-2xl font-bold text-success">{result.succeeded}</div><div className="text-xs text-muted-foreground">{kind === "students" ? t("onboard.import.doneStudents") : kind === "courses" ? t("admin.bulk.created") : t("onboard.import.doneGrades")}</div></div>
                  <div className="rounded-lg border p-3"><div className="text-2xl font-bold text-muted-foreground">{result.skipped}</div><div className="text-xs text-muted-foreground">{t("admin.bulk.skipped")}</div></div>
                  <div className="rounded-lg border p-3"><div className="text-2xl font-bold text-destructive">{result.failed}</div><div className="text-xs text-muted-foreground">{t("admin.bulk.failed")}</div></div>
                </div>
                {kind === "prior-grades" && (
                  <p className="text-sm text-muted-foreground" data-testid="prior-result-detail">
                    {t("onboard.import.gradesDetail", {
                      created: result.results.filter((r) => r.action === "created").length,
                      updated: result.results.filter((r) => r.action === "updated").length,
                    })}
                  </p>
                )}
                {result.results.some((r) => !r.success) && (
                  <ul className="max-h-60 space-y-1 overflow-auto rounded-lg border p-2 text-sm">
                    {result.results.filter((r) => !r.success).slice(0, PREVIEW_LIMIT).map((r) => (
                      <li key={r.row} className="flex gap-2"><span className="w-12 shrink-0 text-muted-foreground">{t("admin.bulk.rowN", { row: r.row })}</span><span className="truncate font-medium">{r.label}</span><span className="text-destructive">{platformRefusal(r.code) ?? r.error}</span></li>
                    ))}
                  </ul>
                )}
                {kind === "students" && result.succeeded > 0 && heldIds.length === 0 && (
                  <p className="text-sm text-muted-foreground">{t("admin.bulk.invitedNote")}</p>
                )}
                {kind === "students" && heldIds.length > 0 && (
                  <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm" data-testid="held-invitations">
                    {sentCount === null ? (
                      <>
                        <p>{t("onboard.import.heldNote", { count: heldIds.length })}</p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <Button size="sm" onClick={sendHeld} disabled={busy === "send"} data-testid="send-held">
                            {busy === "send" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Send className="mr-1.5 h-4 w-4" />}
                            {t("onboard.import.sendHeld", { count: heldIds.length })}
                          </Button>
                          <Button size="sm" variant="outline" asChild>
                            <Link href="/dashboard/admin/users?tab=invitations">{t("onboard.import.sendLater")}</Link>
                          </Button>
                        </div>
                      </>
                    ) : (
                      <p>{t("admin.bulk.invitationsSent", { count: sentCount })}</p>
                    )}
                  </div>
                )}
                {kind === "prior-grades" && result.succeeded > 0 && (
                  <p className="text-sm text-muted-foreground">{t("onboard.import.gradesNote")}</p>
                )}
                <div className="flex flex-wrap justify-end gap-2">
                  {result.results.some((r) => !r.success) && (
                    <Button variant="outline" onClick={downloadErrors}><Download className="mr-1.5 h-4 w-4" /> {t("admin.bulk.downloadErrorsCsv")}</Button>
                  )}
                  <Button onClick={reset}>{t("admin.bulk.importAnother")}</Button>
                </div>
              </CardContent>
            </Card>
          )}
        </div>

        <Card className="h-fit">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("admin.bulk.csvFormat")}</CardTitle>
            <CardDescription>{t("admin.bulk.firstRow")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Button variant="outline" className="w-full" onClick={() => downloadCsv(`${kind}-template.csv`, TEMPLATES[kind])} data-testid="download-template">
              <Download className="mr-1.5 h-4 w-4" />
              {kind === "students" ? t("admin.bulk.downloadStudentsTemplate") : kind === "courses" ? t("admin.bulk.downloadCoursesTemplate") : t("onboard.import.downloadPriorTemplate")}
            </Button>
            {kind === "prior-grades" && (
              <Button
                variant="ghost"
                className="w-full"
                onClick={() => downloadPriorExport().catch((e) => toast.error((e as Error).message))}
                data-testid="export-prior"
              >
                <Download className="mr-1.5 h-4 w-4" /> {t("onboard.import.exportPrior")}
              </Button>
            )}
            <dl className="space-y-2.5 text-sm">
              {specs.map((s) => (
                <div key={s.key}>
                  <dt className="font-mono text-xs font-semibold">{s.label}{s.required ? <span className="text-destructive"> *</span> : null}</dt>
                  <dd className="text-xs text-muted-foreground">{t(s.hint)}</dd>
                </div>
              ))}
            </dl>
            {kind === "students" && (
              <p className="rounded-md bg-muted/60 p-2.5 text-xs text-muted-foreground">
                {t("admin.bulk.noPasswords")} {t("onboard.import.reimportNote")}
              </p>
            )}
            {kind === "prior-grades" && (
              <p className="rounded-md bg-muted/60 p-2.5 text-xs text-muted-foreground">{t("onboard.import.gpaNote")}</p>
            )}
          </CardContent>
        </Card>
      </div>
    </AdminLayout>
  );
}
