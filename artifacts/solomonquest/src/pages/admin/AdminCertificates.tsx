import { mergeFresh } from "@/lib/freshForm";
import { boxNumber } from "@/lib/numberBox";
import { useEffect, useMemo, useRef, useState } from "react";
import { shrinkLogo, EXT_FOR_IMAGE_TYPE } from "@/lib/imageShrink";
import { SafeImage } from "@/components/common/SafeImage";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Award, CheckCircle2, Copy, ExternalLink, ImagePlus, Loader2, Palette, Plus, Search, ShieldOff, Trash2, Sparkles,
} from "lucide-react";
import { AdminLayout } from "@/components/layout/AdminLayout";
import PageHeader from "@/components/layout/PageHeader";
import { HelpLink } from "@/help/components/HelpLink";
import { EmptyState, LoadFailed, LoadingRows } from "@/components/common/States";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { supabase } from "@/lib/supabase";
import { ApiError, apiJson } from "@/lib/apiClient";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CertificateView, formatCertDate, renderCertificateTemplate, verifyUrlFor } from "@/components/certificates/CertificateView";
import type { CertificateSignatory } from "@/components/certificates/CertificateView";
import {
  PLACEHOLDERS, awardName, type Certificate, type CertificateSettings, type PendingCertificate,
} from "@/components/certificates/certApi";
import { t } from "@/i18n";

const GOLD = "#c9a054";
// Default wording (in the admin's language), saved as the school's template.
const defaultBody = () => t("admin.certificates.defaultBody");
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/** Uploads to school-assets/school-logos/<schoolId>/<name>.<ext> (the only
 *  path admins may write per storage-buckets.sql) and returns a fresh URL. */
async function uploadSchoolAsset(schoolId: string, name: string, file: File): Promise<string> {
  if (!IMAGE_TYPES.includes(file.type)) throw new Error(t("admin.certificates.imageType"));
  if (file.size > 5 * 1024 * 1024) throw new Error(t("admin.certificates.imageSize"));
  // Shrink to 1024px before upload (logos / signatures print small).
  const image = await shrinkLogo(file);
  const type = image.type || file.type;
  const ext = EXT_FOR_IMAGE_TYPE[type] ?? ((file.name.split(".").pop() || "png").toLowerCase().replace(/[^a-z0-9]/g, "") || "png");
  const path = `school-logos/${schoolId}/${name}.${ext}`;
  const { error } = await supabase.storage.from("school-assets").upload(path, image, { upsert: true, contentType: type });
  if (error) throw new Error(error.message);
  const { data } = supabase.storage.from("school-assets").getPublicUrl(path);
  return `${data.publicUrl}?v=${Date.now()}`;
}

function ImagePickButton({
  label, onPick, busy, disabled,
}: { label: string; onPick: (f: File) => void; busy?: boolean; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={ref}
        type="file"
        accept={IMAGE_TYPES.join(",")}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onPick(f);
        }}
      />
      <Button type="button" variant="outline" size="sm" disabled={busy || disabled} onClick={() => ref.current?.click()}>
        {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="mr-1.5 h-3.5 w-3.5" />}
        {label}
      </Button>
    </>
  );
}

// ---------------------------------------------------------------------------
// Settings tab
// ---------------------------------------------------------------------------

type Draft = {
  enabled: boolean;
  logoUrl: string | null;
  title: string;
  bodyTemplate: string;
  signatories: CertificateSignatory[];
  accentColor: string;
  issueMode: "approval" | "auto";
  /** "" while the box is empty. */
  passPercent: number | "";
};

function draftFrom(s: CertificateSettings): Draft {
  return {
    enabled: s.configured ? s.enabled : true,
    logoUrl: s.logoUrl,
    title: s.title,
    bodyTemplate: s.bodyTemplate || defaultBody(),
    signatories: s.signatories.length ? s.signatories : [{ name: "", title: t("admin.certificates.principal"), signatureUrl: null }],
    accentColor: s.accentColor || GOLD,
    issueMode: s.issueMode,
    passPercent: s.passPercent,
  };
}

function SettingsTab({ settings }: { settings: CertificateSettings }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft>(() => draftFrom(settings));
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const schoolName = settings.school?.name || t("admin.certificates.yourSchool");

  // Read again meanwhile (another tab saved, the school got a new name): what is being typed stays.
  const filled = useRef(draftFrom(settings));
  useEffect(() => {
    const from = filled.current, now = draftFrom(settings);
    filled.current = now;
    setDraft((d) => mergeFresh(d, from, now));
  }, [settings]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const setSig = (i: number, patch: Partial<CertificateSignatory>) =>
    setDraft((d) => ({ ...d, signatories: d.signatories.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));

  const insertPlaceholder = (p: string) => {
    const el = bodyRef.current;
    const v = draft.bodyTemplate;
    const start = el?.selectionStart ?? v.length;
    const end = el?.selectionEnd ?? v.length;
    set("bodyTemplate", v.slice(0, start) + p + v.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + p.length, start + p.length);
    });
  };

  const upload = async (key: string, name: string, file: File, apply: (url: string) => void) => {
    setUploading(key);
    try {
      apply(await uploadSchoolAsset(settings.schoolId, name, file));
      toast.success(t("admin.certificates.imageUploaded"));
    } catch (e) {
      toast.error((e as Error).message || t("admin.certificates.uploadFailed"));
    } finally {
      setUploading(null);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await apiJson("/api/certificates/settings", {
        method: "PUT",
        json: {
          ...draft,
          signatories: draft.signatories.filter((s) => s.name.trim() || s.title.trim() || s.signatureUrl),
        },
      });
      toast.success(draft.enabled ? t("admin.certificates.savedEnabled") : t("admin.certificates.saved"));
      qc.invalidateQueries({ queryKey: ["cert-settings"] });
      qc.invalidateQueries({ queryKey: ["cert-pending"] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const sampleDate = formatCertDate(new Date());
  const preview = {
    title: draft.title || t("admin.certificates.defaultTitle"),
    body: renderCertificateTemplate(draft.bodyTemplate, {
      studentName: "Amara Okafor",
      courseName: "Algebra II",
      programName: "High School Diploma",
      schoolName,
      date: sampleDate,
    }),
    studentName: "Amara Okafor",
    schoolName,
    logoUrl: draft.logoUrl,
    accentColor: draft.accentColor,
    signatories: draft.signatories.filter((s) => s.name.trim() || s.title.trim() || s.signatureUrl),
    issuedAt: new Date().toISOString(),
    verificationCode: "SQ-SAMP-LE00-0000",
    verifyUrl: verifyUrlFor("SQ-SAMP-LE00-0000"),
  };

  const swatches = [
    { label: t("admin.certificates.gold"), value: GOLD },
    ...(settings.school?.secondaryColor ? [{ label: t("admin.certificates.schoolAccent"), value: settings.school.secondaryColor }] : []),
    ...(settings.school?.primaryColor ? [{ label: t("admin.certificates.schoolColour"), value: settings.school.primaryColor }] : []),
  ].filter((s, i, a) => /^#[0-9a-fA-F]{6}$/.test(s.value) && a.findIndex((x) => x.value.toLowerCase() === s.value.toLowerCase()) === i);

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
      <div className="sq-wrap-buttons space-y-5 min-w-0">
        <Card>
          <CardContent className="flex items-start justify-between gap-4 pt-6">
            <div>
              <Label htmlFor="cert-enabled" className="text-sm font-semibold">{t("admin.certificates.issueCertificates")}</Label>
              <p className="mt-1 text-xs text-muted-foreground">{t("admin.certificates.issueOffNote")}</p>
            </div>
            <Switch id="cert-enabled" checked={draft.enabled} onCheckedChange={(v) => set("enabled", v)} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("admin.certificates.logo")}</CardTitle>
            <CardDescription>{t("admin.certificates.logoDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-3">
            <div className="flex h-16 w-28 items-center justify-center rounded-md border bg-muted/40">
              <SafeImage src={draft.logoUrl ?? undefined} alt={t("admin.certificates.certLogo")} className="max-h-14 max-w-24 object-contain" fallback={<span className="text-xs text-muted-foreground">{t("admin.certificates.noLogo")}</span>} />
            </div>
            <div className="flex flex-wrap gap-2">
              <ImagePickButton
                label={t("admin.certificates.uploadLogo")}
                busy={uploading === "logo"}
                onPick={(f) => upload("logo", "certificate-logo", f, (url) => set("logoUrl", url))}
              />
              {settings.school?.logoUrl && draft.logoUrl !== settings.school.logoUrl && (
                <Button type="button" variant="ghost" size="sm" onClick={() => set("logoUrl", settings.school!.logoUrl)}>{t("admin.certificates.useSchoolLogo")}</Button>
              )}
              {draft.logoUrl && (
                <Button type="button" variant="ghost" size="sm" onClick={() => set("logoUrl", null)}>{t("common.remove")}</Button>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("admin.certificates.wording")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="cert-title">{t("admin.certificates.certTitle")}</Label>
              <Input id="cert-title" value={draft.title} maxLength={120} onChange={(e) => set("title", e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cert-body">{t("admin.certificates.bodyText")}</Label>
              <Textarea id="cert-body" ref={bodyRef} rows={4} maxLength={1000} value={draft.bodyTemplate} onChange={(e) => set("bodyTemplate", e.target.value)} />
              <div className="flex flex-wrap gap-1.5 pt-1" aria-label={t("admin.certificates.insertPlaceholder")}>
                {PLACEHOLDERS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => insertPlaceholder(p)}
                    className="rounded-full border border-border bg-muted/50 px-2.5 py-2 sm:py-1 font-mono text-[11px] text-foreground hover:border-gold hover:bg-gold/10"
                  >
                    {p}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {t("admin.certificates.placeholderHelp")}
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("admin.certificates.signatories")}</CardTitle>
            <CardDescription>{t("admin.certificates.signatoriesDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {draft.signatories.map((s, i) => (
              <div key={i} className="space-y-3 rounded-lg border p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("admin.certificates.signatoryN", { n: i + 1 })}</span>
                  <Button
                    type="button" variant="ghost" size="icon" className="h-9 w-9 sm:h-7 sm:w-7" aria-label={t("admin.certificates.removeSignatory", { n: i + 1 })}
                    onClick={() => set("signatories", draft.signatories.filter((_, j) => j !== i))}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor={`sig-name-${i}`} className="text-xs">{t("admin.certificates.name")}</Label>
                    <Input id={`sig-name-${i}`} value={s.name} maxLength={120} placeholder="Dr. Jane Mensah" onChange={(e) => setSig(i, { name: e.target.value })} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`sig-title-${i}`} className="text-xs">{t("admin.certificates.title")}</Label>
                    <Input id={`sig-title-${i}`} value={s.title} maxLength={120} placeholder={t("admin.certificates.principal")} onChange={(e) => setSig(i, { title: e.target.value })} />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {s.signatureUrl && (
                    <div className="flex h-10 w-28 items-center justify-center rounded border bg-white">
                      <SafeImage src={s.signatureUrl} alt={t("admin.certificates.signature")} loading="lazy" className="max-h-9 max-w-26 object-contain" fallback={<span className="text-xs text-muted-foreground">{t("admin.certificates.unavailable")}</span>} />
                    </div>
                  )}
                  <ImagePickButton
                    label={s.signatureUrl ? t("admin.certificates.replaceSignature") : t("admin.certificates.uploadSignature")}
                    busy={uploading === `sig${i}`}
                    onPick={(f) => upload(`sig${i}`, `certificate-signature-${i + 1}`, f, (url) => setSig(i, { signatureUrl: url }))}
                  />
                  {s.signatureUrl && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setSig(i, { signatureUrl: null })}>{t("common.remove")}</Button>
                  )}
                </div>
              </div>
            ))}
            {draft.signatories.length < 2 && (
              <Button type="button" variant="outline" size="sm" onClick={() => set("signatories", [...draft.signatories, { name: "", title: "", signatureUrl: null }])}>
                <Plus className="mr-1.5 h-3.5 w-3.5" /> {t("admin.certificates.addSignatory")}
              </Button>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><Palette className="h-4 w-4" /> {t("admin.certificates.accentColour")}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-2">
            {swatches.map((s) => (
              <button
                key={s.value}
                type="button"
                title={s.label}
                aria-label={`${s.label} ${s.value}`}
                aria-pressed={draft.accentColor.toLowerCase() === s.value.toLowerCase()}
                onClick={() => set("accentColor", s.value)}
                className={`h-9 w-9 rounded-full border-2 ${draft.accentColor.toLowerCase() === s.value.toLowerCase() ? "border-foreground" : "border-transparent"} ring-1 ring-border`}
                style={{ background: s.value }}
              />
            ))}
            <input
              type="color"
              aria-label={t("admin.certificates.customColour")}
              value={/^#[0-9a-fA-F]{6}$/.test(draft.accentColor) ? draft.accentColor : GOLD}
              onChange={(e) => set("accentColor", e.target.value)}
              className="h-9 w-12 cursor-pointer rounded border bg-transparent"
            />
            <Input aria-label={t("admin.certificates.hexColour")} className="w-28 font-mono" value={draft.accentColor} maxLength={7} onChange={(e) => set("accentColor", e.target.value)} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t("admin.certificates.issuing")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <RadioGroup value={draft.issueMode} onValueChange={(v) => set("issueMode", v as Draft["issueMode"])} className="space-y-2">
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[button[data-state=checked]]:border-primary">
                <RadioGroupItem value="approval" id="mode-approval" className="mt-0.5" />
                <div>
                  <div className="text-sm font-medium">{t("admin.certificates.modeApproval")}</div>
                  <div className="text-xs text-muted-foreground">{t("admin.certificates.modeApprovalDesc")}</div>
                </div>
              </label>
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[button[data-state=checked]]:border-primary">
                <RadioGroupItem value="auto" id="mode-auto" className="mt-0.5" />
                <div>
                  <div className="text-sm font-medium">{t("admin.certificates.modeAuto")}</div>
                  <div className="text-xs text-muted-foreground">{t("admin.certificates.modeAutoDesc")}</div>
                </div>
              </label>
            </RadioGroup>
            <div className="space-y-1.5">
              <Label htmlFor="cert-pass">{t("admin.certificates.passMark")}</Label>
              <Input id="cert-pass" type="number" min={0} max={100} className="w-28" value={draft.passPercent} onChange={(e) => set("passPercent", boxNumber(e.target.value))} />
              <p className="text-xs text-muted-foreground">
                {t("admin.certificates.passMarkHelp")}
              </p>
            </div>
          </CardContent>
        </Card>

        <div className="sticky bottom-20 z-10 flex justify-end sq-wrap-buttons md:bottom-4">
          <Button onClick={save} disabled={saving || !!uploading} size="lg" className="max-w-full shadow-lg max-[400px]:h-auto max-[400px]:min-h-11">
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("admin.certificates.saveSettings")}
          </Button>
        </div>
      </div>

      <div className="min-w-0">
        <div className="xl:sticky xl:top-20 space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-muted-foreground">{t("admin.certificates.livePreview")}</h2>
            <span className="text-xs text-muted-foreground">{t("admin.certificates.sampleNote")}</span>
          </div>
          <div data-testid="cert-preview">
            <CertificateView data={preview} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The student dropped it (they may have since the page was opened): said clearly, and asked before a certificate is made. */
const saysDropped = (e: unknown) => e instanceof ApiError && (e.body as { code?: string } | null)?.code === "student_dropped";

function DroppedDialog({ name, busy, onConfirm, onClose }: { name: string | null; busy: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <AlertDialog open={name !== null} onOpenChange={(v) => !v && !busy && onClose()}>
      <AlertDialogContent data-testid="certificate-dropped-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("admin.certificates.droppedTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("admin.certificates.droppedDesc", { name: name ?? "" })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={(e) => { e.preventDefault(); onConfirm(); }}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} {t("admin.certificates.droppedConfirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ---------------------------------------------------------------------------
// Pending approval
// ---------------------------------------------------------------------------

function PendingTab({ ready }: { ready: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<PendingCertificate | null>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ["cert-pending"],
    queryFn: () => apiJson<{ pending: PendingCertificate[] }>("/api/certificates/pending"),
    enabled: ready,
  });

  if (!ready) return <SetupPrompt compact />;
  if (isLoading) return <LoadingRows rows={4} />;
  if (error) return <p role="alert" className="text-sm text-destructive">{(error as Error).message}</p>;
  const rows = data?.pending ?? [];
  if (rows.length === 0) {
    return <EmptyState icon={CheckCircle2} title={t("admin.certificates.nothingPending")} description={t("admin.certificates.nothingPendingDesc")} />;
  }

  const approve = async (p: PendingCertificate, confirmDropped = false) => {
    const k = `${p.studentId}:${p.courseId}`;
    setBusy(k);
    try {
      await apiJson("/api/certificates/issue", { method: "POST", json: { studentId: p.studentId, courseId: p.courseId, approved: true, confirmDropped } });
      setAsking(null);
      toast.success(t("admin.certificates.issuedTo", { name: p.studentName }));
      qc.invalidateQueries({ queryKey: ["cert-pending"] });
      qc.invalidateQueries({ queryKey: ["cert-list"] });
    } catch (e) {
      if (saysDropped(e)) setAsking(p);
      else toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2">
      {rows.map((p) => {
        const k = `${p.studentId}:${p.courseId}`;
        return (
          <div key={k} className="flex flex-col gap-3 rounded-lg border bg-card p-3 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{p.studentName}</div>
              <div className="truncate text-sm text-muted-foreground">
                {p.courseTitle}{p.courseCode ? ` · ${p.courseCode}` : ""}{p.studentEmail ? ` · ${p.studentEmail}` : ""}
              </div>
            </div>
            {p.finalPercent != null && <Badge variant="outline" className="w-fit">{Math.round(p.finalPercent)}%</Badge>}
            <Button size="sm" onClick={() => approve(p)} disabled={busy === k}>
              {busy === k ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Award className="mr-1.5 h-3.5 w-3.5" />}
              {t("admin.certificates.approveIssue")}
            </Button>
          </div>
        );
      })}
      <DroppedDialog name={asking?.studentName ?? null} busy={!!busy} onConfirm={() => asking && void approve(asking, true)} onClose={() => setAsking(null)} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Issued
// ---------------------------------------------------------------------------

interface Person { id: string; firstName?: string | null; lastName?: string | null; email?: string | null }
interface CourseLite { id: string; title: string; code?: string | null }
interface ProgramLite { id: string; name: string }

function IssueDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<"course" | "program">("course");
  const [targetId, setTargetId] = useState("");
  const [studentId, setStudentId] = useState("");
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const courses = useQuery({ queryKey: ["cert-courses"], queryFn: () => apiJson<CourseLite[]>("/api/courses"), enabled: open });
  const programs = useQuery({ queryKey: ["cert-programs"], queryFn: () => apiJson<ProgramLite[]>("/api/programs"), enabled: open });
  const students = useQuery({
    queryKey: ["cert-students", kind, targetId],
    queryFn: () =>
      kind === "course" && targetId
        ? apiJson<Person[]>(`/api/courses/${targetId}/students`)
        : apiJson<Person[]>("/api/users?role=student"),
    enabled: open && (kind === "program" || !!targetId),
  });

  // A list that couldn't be read is not an empty one.
  const unread = [kind === "course" ? courses : programs, students].find((x) => x.isError && !x.data);

  useEffect(() => { setStudentId(""); }, [kind, targetId]);
  useEffect(() => { if (!open) { setTargetId(""); setStudentId(""); } }, [open]);

  const submit = async (confirmDropped = false) => {
    setSaving(true);
    try {
      await apiJson("/api/certificates/issue", {
        method: "POST",
        json: { studentId, confirmDropped, ...(kind === "course" ? { courseId: targetId } : { programId: targetId }) },
      });
      setAsking(null);
      toast.success(t("admin.certificates.issued"));
      qc.invalidateQueries({ queryKey: ["cert-list"] });
      qc.invalidateQueries({ queryKey: ["cert-pending"] });
      onOpenChange(false);
    } catch (e) {
      const who = (students.data ?? []).find((p) => p.id === studentId);
      if (saysDropped(e)) setAsking(who ? personName(who) : t("admin.certificates.student"));
      else toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const personName = (p: Person) => `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim() || p.email || t("admin.certificates.student");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("admin.certificates.issueTitle")}</DialogTitle>
          <DialogDescription>{t("admin.certificates.issueDesc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <RadioGroup value={kind} onValueChange={(v) => { setKind(v as "course" | "program"); setTargetId(""); }} className="flex gap-4">
            <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="course" /> {t("admin.certificates.course")}</label>
            <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="program" /> {t("admin.certificates.program")}</label>
          </RadioGroup>
          {unread && <LoadFailed onRetry={() => void unread.refetch()} />}
          <div className="space-y-1.5">
            <Label>{kind === "course" ? t("admin.certificates.course") : t("admin.certificates.program")}</Label>
            <Select value={targetId} onValueChange={setTargetId}>
              <SelectTrigger aria-label={kind === "course" ? t("admin.certificates.course") : t("admin.certificates.program")}><SelectValue placeholder={kind === "course" ? t("admin.certificates.chooseCourse") : t("admin.certificates.chooseProgram")} /></SelectTrigger>
              <SelectContent>
                {kind === "course"
                  ? (courses.data ?? []).map((c) => <SelectItem key={c.id} value={c.id}>{c.title}{c.code ? ` (${c.code})` : ""}</SelectItem>)
                  : (programs.data ?? []).map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>{t("admin.certificates.student")}</Label>
            <Select value={studentId} onValueChange={setStudentId} disabled={kind === "course" && !targetId}>
              <SelectTrigger aria-label={t("admin.certificates.student")}><SelectValue placeholder={kind === "course" && !targetId ? t("admin.certificates.chooseCourseFirst") : t("admin.certificates.chooseStudent")} /></SelectTrigger>
              <SelectContent>
                {(students.data ?? []).map((p) => <SelectItem key={p.id} value={p.id}>{personName(p)}</SelectItem>)}
              </SelectContent>
            </Select>
            {kind === "course" && targetId && students.data && students.data.length === 0 && (
              <p className="text-xs text-muted-foreground">{t("admin.certificates.noStudents")}</p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button onClick={() => void submit()} disabled={!studentId || !targetId || saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} {t("admin.certificates.issueCertificate")}
          </Button>
        </DialogFooter>
        <DroppedDialog name={asking} busy={saving} onConfirm={() => void submit(true)} onClose={() => setAsking(null)} />
      </DialogContent>
    </Dialog>
  );
}

function RevokeDialog({ cert, onClose }: { cert: Certificate | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => setReason(""), [cert]);
  const submit = async () => {
    if (!cert) return;
    setSaving(true);
    try {
      await apiJson(`/api/certificates/${cert.id}/revoke`, { method: "POST", json: { reason } });
      toast.success(t("admin.certificates.revoked"));
      qc.invalidateQueries({ queryKey: ["cert-list"] });
      qc.invalidateQueries({ queryKey: ["cert-pending"] });
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={!!cert} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("admin.certificates.revokeTitle")}</DialogTitle>
          <DialogDescription>
            {cert ? `${t("admin.certificates.revokeWho", { name: cert.studentName, award: awardName(cert) })} ` : ""}{t("admin.certificates.revokeDesc")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="revoke-reason">{t("admin.certificates.revokeReason")}</Label>
          <Textarea id="revoke-reason" rows={2} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="destructive" onClick={submit} disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} {t("admin.certificates.revoke")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function IssuedTab({ ready }: { ready: boolean }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"all" | "valid" | "revoked">("all");
  const [issueOpen, setIssueOpen] = useState(false);
  const [revoking, setRevoking] = useState<Certificate | null>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ["cert-list"],
    queryFn: () => apiJson<Certificate[]>("/api/certificates"),
  });
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data ?? []).filter(
      (c) =>
        (status === "all" || c.status === status) &&
        (!needle || [c.studentName, awardName(c), c.verificationCode].some((v) => v?.toLowerCase().includes(needle))),
    );
  }, [data, q, status]);

  const copy = (c: Certificate) => {
    navigator.clipboard?.writeText(verifyUrlFor(c.verificationCode)).then(
      () => toast.success(t("admin.certificates.linkCopied")),
      () => toast.error(t("admin.certificates.copyFailed")),
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("admin.certificates.searchPlaceholder")} className="pl-9" aria-label={t("admin.certificates.searchLabel")} />
        </div>
        <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
          <SelectTrigger className="sm:w-36" aria-label={t("admin.certificates.statusFilter")}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("admin.certificates.all")}</SelectItem>
            <SelectItem value="valid">{t("admin.certificates.valid")}</SelectItem>
            <SelectItem value="revoked">{t("admin.certificates.revokedStatus")}</SelectItem>
          </SelectContent>
        </Select>
        <Button onClick={() => setIssueOpen(true)} disabled={!ready}>
          <Plus className="mr-1.5 h-4 w-4" /> {t("admin.certificates.issueCertificate")}
        </Button>
      </div>
      {!ready && <SetupPrompt compact />}
      {isLoading ? (
        <LoadingRows rows={4} />
      ) : error ? (
        <p role="alert" className="text-sm text-destructive">{(error as Error).message}</p>
      ) : rows.length === 0 ? (
        <EmptyState icon={Award} title={data?.length ? t("admin.certificates.noMatch") : t("admin.certificates.noneIssued")} compact />
      ) : (
        <div className="space-y-2">
          {rows.map((c) => (
            <div key={c.id} className="flex flex-col gap-3 rounded-lg border bg-card p-3 md:flex-row md:items-center">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate font-medium">{c.studentName}</span>
                  {c.status === "revoked" ? <Badge variant="destructive">{t("admin.certificates.revokedStatus")}</Badge> : <Badge variant="outline" className="border-success/40 text-success">{t("admin.certificates.valid")}</Badge>}
                </div>
                <div className="truncate text-sm text-muted-foreground">
                  {awardName(c)} · {formatCertDate(c.issuedAt)} · <span className="font-mono text-xs">{c.verificationCode}</span>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button asChild size="sm" variant="outline">
                  <Link href={`/certificates/${c.id}`}><ExternalLink className="mr-1.5 h-3.5 w-3.5" /> {t("admin.certificates.view")}</Link>
                </Button>
                <Button size="sm" variant="ghost" onClick={() => copy(c)}><Copy className="mr-1.5 h-3.5 w-3.5" /> {t("admin.certificates.link")}</Button>
                {c.status === "valid" && (
                  <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setRevoking(c)}>
                    <ShieldOff className="mr-1.5 h-3.5 w-3.5" /> {t("admin.certificates.revoke")}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <IssueDialog open={issueOpen} onOpenChange={setIssueOpen} />
      <RevokeDialog cert={revoking} onClose={() => setRevoking(null)} />
    </div>
  );
}

function SetupPrompt({ compact = false, onSetup }: { compact?: boolean; onSetup?: () => void }) {
  return (
    <div className={`flex flex-col gap-3 rounded-xl border border-gold/50 bg-gold/10 ${compact ? "p-4" : "p-5"} sm:flex-row sm:items-center`} role="status">
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gold/20 text-foreground">
        <Sparkles className="h-5 w-5" />
      </div>
      <div className="flex-1">
        <div className="font-semibold">{t("admin.certificates.setupTitle")}</div>
        <p className="text-sm text-muted-foreground">
          {t("admin.certificates.setupDesc")}
        </p>
      </div>
      {onSetup && <Button onClick={onSetup}>{t("admin.certificates.setupNow")}</Button>}
    </div>
  );
}

export default function AdminCertificates() {
  const [tab, setTab] = useState("settings");
  const { data: settings, isLoading, error } = useQuery({
    queryKey: ["cert-settings"],
    queryFn: () => apiJson<CertificateSettings>("/api/certificates/settings"),
  });
  const ready = !!settings?.configured && !!settings?.enabled;

  return (
    <AdminLayout>
      <PageHeader
        icon={Award}
        title={t("admin.certificates.pageTitle")}
        actions={<HelpLink slug="admin-certificate-settings" label={t("admin.certificates.help")} />}
        description={t("admin.certificates.pageDesc")}
      />
      {isLoading ? (
        <LoadingRows rows={5} />
      ) : error || !settings ? (
        <EmptyState icon={Award} title={t("admin.certificates.loadFailed")} description={(error as Error)?.message} />
      ) : (
        <div className="space-y-5">
          {!settings.configured && <SetupPrompt onSetup={tab === "settings" ? undefined : () => setTab("settings")} />}
          {settings.configured && !settings.enabled && (
            <p className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
              {t("admin.certificates.turnedOff")}
            </p>
          )}
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="w-full justify-start overflow-x-auto sm:w-auto">
              <TabsTrigger value="settings">{t("admin.certificates.tabSettings")}</TabsTrigger>
              <TabsTrigger value="pending">{t("admin.certificates.tabPending")}</TabsTrigger>
              <TabsTrigger value="issued">{t("admin.certificates.tabIssued")}</TabsTrigger>
            </TabsList>
            <TabsContent value="settings" className="mt-5"><SettingsTab settings={settings} /></TabsContent>
            <TabsContent value="pending" className="mt-5"><PendingTab ready={ready} /></TabsContent>
            <TabsContent value="issued" className="mt-5"><IssuedTab ready={ready} /></TabsContent>
          </Tabs>
        </div>
      )}
    </AdminLayout>
  );
}
