import { LoadFailed } from "@/components/common/States";
import { okJson } from "@/lib/okJson";
import { useEffect, useRef, useState, useCallback } from "react";
import { mergeFresh } from "@/lib/freshForm";
import { AdminLayout } from "@/components/layout/AdminLayout";
import {
  useGetMySchool,
  useUpdateSchool,
  getGetMySchoolQueryKey,
  getGetMeQueryKey,
} from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { CountrySelect } from "@/components/forms/CountrySelect";
import { TimeZoneSelect } from "@/components/forms/TimeZoneSelect";
import { browserZone, nowIn, zoneLabel } from "@/lib/schoolDay";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Settings,
  Loader2,
  Building2,
  Shield,
  FileText,
  Bell,
  Plus,
  Trash2,
  ChevronUp,
  ChevronDown,
  Save,
  Info,
  Paintbrush,
  BookCheck,
  User,
  ArrowLeft,
  Sparkles,
} from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Link, useLocation, useSearch } from "wouter";
import { TransferCodeCard } from "@/components/ownership/TransferCodeCard";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { SUPPORTED_LANGUAGES, t, type Locale } from "@/i18n";
import { formatDate } from "@/i18n/format";
import { BackLink } from "@/components/layout/BackLink";

// ─── apiFetch helper ──────────────────────────────────────────────────────────

async function apiFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  return fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
}

// ─── Role Permissions Tab ─────────────────────────────────────────────────────

// Labels below are translation keys, translated at render.
const ROLES = [
  { key: "teacher", label: "admin.settings.roles.teacher" },
  { key: "student", label: "admin.settings.roles.student" },
  { key: "staff", label: "admin.settings.roles.staff" },
] as const;

// Every Role Permissions switch, grouped by area, with the roles it is offered
// for. Mirrors api-server lib/roleFeatures.ts FEATURE_ROLES (which enforces
// them) plus the three "student …" details for teachers (routes/users.ts).
const ALL3 = ["teacher", "student", "staff"] as const;
const FEATURE_GROUPS: { key: string; items: { key: string; roles: readonly RoleKey[] }[] }[] = [
  { key: "communication", items: [
    { key: "chat", roles: ALL3 }, { key: "forum", roles: ALL3 }, { key: "messages", roles: ALL3 }, { key: "announcements", roles: ALL3 },
  ] },
  { key: "learning", items: [
    { key: "assignments", roles: ALL3 }, { key: "quizzes", roles: ALL3 }, { key: "question_banks", roles: ["teacher"] },
    { key: "resources", roles: ALL3 }, { key: "video", roles: ALL3 }, { key: "attendance", roles: ALL3 }, { key: "classmates", roles: ["student", "staff"] },
  ] },
  { key: "records", items: [
    { key: "grades", roles: ALL3 }, { key: "certificates", roles: ["student", "staff"] }, { key: "reports", roles: ["teacher"] },
  ] },
  { key: "tools", items: [
    { key: "calendar", roles: ALL3 }, { key: "notes", roles: ALL3 }, { key: "reminders", roles: ["teacher"] },
    { key: "ai_assistant", roles: ["teacher", "staff"] }, { key: "sops", roles: ["teacher", "staff"] }, { key: "terms", roles: ["staff"] },
  ] },
  { key: "admissions", items: [{ key: "applications", roles: ALL3 }] },
  { key: "studentInfo", items: [
    { key: "student_contact_info", roles: ["teacher"] }, { key: "student_program_info", roles: ["teacher"] }, { key: "student_attendance", roles: ["teacher"] },
  ] },
];
const FEATURES = FEATURE_GROUPS.flatMap((g) => g.items);
const STUDENT_DETAILS = new Set(["student_contact_info", "student_program_info", "student_attendance"]);

type RoleKey = (typeof ROLES)[number]["key"];
type PermissionMatrix = Record<RoleKey, Record<string, boolean>>;

// What a school gets before it changes anything (the API's defaults): every
// feature switch is on (the server refuses a feature only once it is saved
// off); the three "student …" details are off for teachers until allowed.
const defaultsFor = (): Record<string, boolean> => Object.fromEntries(FEATURES.map((f) => [f.key, !STUDENT_DETAILS.has(f.key)]));
const DEFAULT_PERMS: PermissionMatrix = { teacher: defaultsFor(), student: defaultsFor(), staff: defaultsFor() };

function PermissionsTab({ schoolId }: { schoolId: string | undefined }) {
  const [perms, setPerms] = useState<PermissionMatrix>(DEFAULT_PERMS);
  const [loading, setLoading] = useState(false);
  const [toggling, setToggling] = useState<string | null>(null);
  const [activeRole, setActiveRole] = useState<RoleKey>("teacher");
  // Never the default switches when the saved ones couldn't be read: they'd show as on what the school turned off.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!schoolId) return;
    setLoading(true);
    setFailed(false);
    apiFetch(`/api/permissions?school_id=${schoolId}`)
      .then(okJson)
      .then((data) => {
        // The API answers { permissions: { teacher: { chat: false, ... } } }:
        // merging the reply itself kept every switch at its default, so a
        // saved change looked undone after a reload.
        const saved = data?.permissions;
        if (saved && typeof saved === "object") {
          setPerms((prev) => {
            const next = { ...prev };
            for (const r of ROLES) next[r.key] = { ...prev[r.key], ...(saved[r.key] ?? {}) };
            return next;
          });
        }
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [schoolId, attempt]);

  const toggle = useCallback(async (role: RoleKey, feature: string) => {
    const newValue = !perms[role]?.[feature];
    setPerms((p) => ({ ...p, [role]: { ...p[role], [feature]: newValue } }));
    const key = `${role}:${feature}`;
    setToggling(key);
    try {
      const res = await apiFetch("/api/permissions", {
        method: "PUT",
        body: JSON.stringify({ school_id: schoolId, role, feature, enabled: newValue }),
      });
      if (!res.ok) throw new Error("Failed");
    } catch {
      setPerms((p) => ({ ...p, [role]: { ...p[role], [feature]: !newValue } }));
      toast.error(t("admin.settings.permissionFailed"));
    } finally {
      setToggling(null);
    }
  }, [perms, schoolId]);

  if (failed) return <LoadFailed onRetry={() => setAttempt((n) => n + 1)} className="max-w-3xl" />;

  return (
    <div className="max-w-3xl space-y-4">
      <div className="flex items-center gap-2 p-3 rounded-lg bg-primary/10 border border-primary/30 text-primary text-sm">
        <Info className="h-4 w-4 shrink-0" />
        {t("admin.settings.immediate")}
      </div>

      <div className="flex flex-wrap gap-1 border-b pb-0">
        {ROLES.map((role) => (
          <button aria-pressed={activeRole === role.key}
            key={role.key}
            onClick={() => setActiveRole(role.key)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px ${
              activeRole === role.key
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground/80"
            }`}
          >
            {t(role.label)}
          </button>
        ))}
      </div>

      {ROLES.map((role) => (
        <div key={role.key} className={role.key === activeRole ? "" : "hidden"}>
          <Card className="border-0 shadow-sm">
            <CardHeader>
              <CardTitle className="text-base">{t(`admin.settings.roles.${role.key}Title`)}</CardTitle>
              <CardDescription>
                {t(`admin.settings.roles.${role.key}Desc`)}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="space-y-4">
                  {FEATURES.filter((f) => f.roles.includes(role.key)).map((f) => (
                    <div key={f.key} className="flex items-center justify-between">
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-6 w-10 rounded-full" />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-6">
                  {FEATURE_GROUPS.map((group) => {
                    const items = group.items.filter((f) => f.roles.includes(role.key));
                    if (!items.length) return null;
                    return (
                      <section key={group.key} aria-labelledby={`perm-group-${role.key}-${group.key}`} data-testid={`perm-group-${group.key}`}>
                        <h3 id={`perm-group-${role.key}-${group.key}`} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1">
                          {t(`admin.settings.featureGroups.${group.key}`)}
                        </h3>
                        <div className="divide-y">
                          {items.map((feature) => {
                            const key = `${role.key}:${feature.key}`;
                            const isToggling = toggling === key;
                            const label = t(`admin.settings.features.${feature.key}`);
                            return (
                              <div key={feature.key} className="flex items-start justify-between gap-4 py-3">
                                <div className="min-w-0">
                                  <p className="text-sm font-medium text-foreground">{label}</p>
                                  <p className="text-xs text-muted-foreground">{t(`admin.settings.featureDescs.${feature.key}`)}</p>
                                </div>
                                <div className="flex items-center gap-2 shrink-0 pt-0.5">
                                  {isToggling && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
                                  <Switch
                                    checked={perms[role.key]?.[feature.key] ?? false}
                                    onCheckedChange={() => toggle(role.key, feature.key)}
                                    disabled={isToggling}
                                    aria-label={label}
                                    data-testid={`perm-${feature.key}`}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      ))}
    </div>
  );
}

// ─── Application Form Tab ─────────────────────────────────────────────────────

type FieldType = "text" | "paragraph" | "dropdown" | "checkbox" | "date" | "file" | "number";

interface FormField {
  id: string;
  label: string;
  type: FieldType;
  required: boolean;
  options?: string[];
}

const FIELD_TYPES: FieldType[] = ["text", "paragraph", "dropdown", "checkbox", "date", "file", "number"];
const fieldTypeLabel = (type: FieldType) => t(`admin.settings.fieldTypes.${type}`);

// Starter fields, in the admin's language (saved as the school's form on Save).
const defaultFields = (): FormField[] => [
  { id: "1", label: t("admin.settings.defaultFullName"), type: "text", required: true },
  { id: "2", label: t("admin.settings.defaultEmail"), type: "text", required: true },
  { id: "3", label: t("admin.settings.defaultWhy"), type: "paragraph", required: true },
];

function ApplicationFormTab({ schoolId }: { schoolId: string | undefined }) {
  const [fields, setFields] = useState<FormField[]>(defaultFields);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  // Ids of fields that already exist in application_form_fields. Anything
  // else in `fields` (defaultFields(), or ones added in this session) is new
  // and gets POSTed on save; server ids missing from `fields` get DELETEd.
  const [serverIds, setServerIds] = useState<string[]>([]);

  // There is no /api/form-builder/schema route — the backend exposes the
  // form as per-field CRUD under /schools/:schoolId/application-form (the
  // same table SchoolApply reads), so load and save against that.
  // The starter questions are only for a school that has no form yet: shown
  // after a failed read, Save would add them to the school's real form.
  const [failed, setFailed] = useState(false);
  const loadFields = useCallback(async () => {
    if (!schoolId) return;
    setLoading(true);
    setFailed(false);
    try {
      const data = await okJson(await apiFetch(`/api/schools/${schoolId}/application-form`));
      if (Array.isArray(data) && data.length > 0) {
        setFields(
          data.map((f: { id: string; label: string; fieldType: FieldType; isRequired: boolean; options?: string[] | null }) => ({
            id: f.id,
            label: f.label,
            type: f.fieldType,
            required: !!f.isRequired,
            options: Array.isArray(f.options) ? f.options : undefined,
          }))
        );
      }
      if (Array.isArray(data)) setServerIds(data.map((f: { id: string }) => f.id));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [schoolId]);

  useEffect(() => {
    loadFields();
  }, [loadFields]);

  const addField = (type: FieldType = "text") => {
    setFields((f) => [
      ...f,
      { id: Date.now().toString(), label: t("admin.settings.newField"), type, required: false },
    ]);
  };

  const removeField = (id: string) => setFields((f) => f.filter((field) => field.id !== id));

  const updateField = <K extends keyof FormField>(id: string, key: K, value: FormField[K]) => {
    setFields((f) => f.map((field) => (field.id === id ? { ...field, [key]: value } : field)));
  };

  const moveField = (index: number, direction: "up" | "down") => {
    const next = direction === "up" ? index - 1 : index + 1;
    if (next < 0 || next >= fields.length) return;
    setFields((f) => {
      const arr = [...f];
      [arr[index], arr[next]] = [arr[next], arr[index]];
      return arr;
    });
  };

  // As typed; tidied on Save. Trimmed at every key, a space or a new line at
  // the end was taken away at once: only one option, of one word, could be typed.
  const updateOptions = (id: string, raw: string) => updateField(id, "options", raw.split("\n"));

  const handleSave = async () => {
    if (!schoolId) return;
    const wanted = fields.map((f) => ({ ...f, options: (f.options ?? []).map((o) => o.trim()).filter(Boolean) }));
    if (wanted.some((f) => f.type === "dropdown" && !f.options.length)) {
      toast.error(t("admin.settings.optionsRequired"));
      return;
    }
    setSaving(true);
    // What the server holds as this goes: a save that stops half way, tried
    // again, added the first questions a second time.
    let onServer = serverIds;
    try {
      const base = `/api/schools/${schoolId}/application-form/fields`;
      const keep = new Set(fields.map((f) => f.id));
      for (const id of serverIds) {
        if (keep.has(id)) continue;
        const res = await apiFetch(`${base}/${id}`, { method: "DELETE" });
        if (!res.ok && res.status !== 404) throw new Error(t("admin.settings.removeFieldFailed"));
        onServer = onServer.filter((x) => x !== id);
      }
      for (let i = 0; i < wanted.length; i++) {
        const f = wanted[i];
        const body = JSON.stringify({
          label: f.label,
          fieldType: f.type,
          isRequired: f.required,
          options: f.type === "dropdown" || f.type === "checkbox" ? f.options : null,
          sortOrder: i + 1,
        });
        const isExisting = serverIds.includes(f.id);
        const res = await apiFetch(isExisting ? `${base}/${f.id}` : base, {
          method: isExisting ? "PATCH" : "POST",
          body,
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || t("admin.settings.saveFailed"));
        }
        if (!isExisting) {
          const made = (await res.json().catch(() => null)) as { id?: string } | null;
          if (made?.id) {
            const id = made.id;
            onServer = [...onServer, id];
            setFields((all) => all.map((x) => (x.id === f.id ? { ...x, id } : x)));
          }
        }
      }
      await loadFields();
      toast.success(t("admin.settings.formSaved"));
    } catch (err: any) {
      toast.error(err.message || t("admin.settings.formSaveFailed"));
      setServerIds(onServer);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-2xl space-y-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-32 w-full rounded-xl" />
        ))}
      </div>
    );
  }
  if (failed) return <LoadFailed onRetry={() => void loadFields()} className="max-w-2xl" />;

  return (
    <div className="sq-wrap-buttons max-w-2xl space-y-6">
      <Card className="border-0 shadow-sm">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <CardTitle className="text-base">{t("admin.settings.formBuilder")}</CardTitle>
              <CardDescription>{t("admin.settings.formBuilderDesc")}</CardDescription>
            </div>
            <div className="flex max-w-full flex-wrap items-center gap-2">
              <select
                className="h-9 max-w-full rounded-md border border-input bg-card px-3 text-sm"
                defaultValue="text"
                id="add-field-type"
                aria-label={t("admin.settings.fieldType")}
              >
                {/* No new file questions: an applicant has nowhere to upload a file (SchoolApply asks for a link instead). */}
                {FIELD_TYPES.filter((val) => val !== "file").map((val) => (
                  <option key={val} value={val}>{fieldTypeLabel(val)}</option>
                ))}
              </select>
              <Button
                size="sm"
                onClick={() => {
                  const sel = document.getElementById("add-field-type") as HTMLSelectElement;
                  addField((sel?.value as FieldType) || "text");
                }}
              >
                <Plus className="mr-2 h-4 w-4" />
                {t("admin.settings.addField")}
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {fields.length === 0 ? (
            <div className="text-center py-10 text-muted-foreground text-sm">
              {t("admin.settings.noFields")}
            </div>
          ) : (
            <div className="space-y-3">
              {fields.map((field, index) => (
                <div
                  key={field.id}
                  className="flex flex-wrap items-start justify-between gap-2 p-3 sm:flex-nowrap sm:gap-3 sm:p-4 rounded-xl border bg-muted/30"
                >
                  <div className="flex gap-0.5 mt-1 shrink-0 sm:flex-col">
                    <Button aria-label={t("admin.settings.moveUp")}
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-muted-foreground hover:text-foreground/80"
                      onClick={() => moveField(index, "up")}
                      disabled={index === 0}
                    >
                      <ChevronUp className="h-3.5 w-3.5" />
                    </Button>
                    <Button aria-label={t("admin.settings.moveDown")}
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-muted-foreground hover:text-foreground/80"
                      onClick={() => moveField(index, "down")}
                      disabled={index === fields.length - 1}
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                    </Button>
                  </div>

                  <div className="order-last min-w-0 basis-full space-y-3 sm:order-none sm:flex-1 sm:basis-0">
                    <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
                      <div className="space-y-1">
                        <Label htmlFor={`adminsettings-field-label-${field.id}`} className="text-xs">{t("admin.settings.fieldLabel")}</Label>
                        <Input id={`adminsettings-field-label-${field.id}`}
                          value={field.label}
                          onChange={(e) => updateField(field.id, "label", e.target.value)}
                          className="h-8 text-sm"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`adminsettings-field-type-${field.id}`} className="text-xs">{t("admin.settings.fieldType")}</Label>
                        <select id={`adminsettings-field-type-${field.id}`}
                          value={field.type}
                          onChange={(e) => updateField(field.id, "type", e.target.value as FieldType)}
                          className="w-full h-8 rounded-md border border-input bg-card px-2 text-sm"
                        >
                          {FIELD_TYPES.filter((val) => val !== "file" || field.type === "file").map((val) => (
                            <option key={val} value={val}>{fieldTypeLabel(val)}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {(field.type === "dropdown" || field.type === "checkbox") && (
                      <div className="space-y-1">
                        <Label htmlFor={`adminsettings-options-one-per-line-${field.id}`} className="text-xs">{t("admin.settings.options")}</Label>
                        <Textarea id={`adminsettings-options-one-per-line-${field.id}`}
                          value={(field.options || []).join("\n")}
                          onChange={(e) => updateOptions(field.id, e.target.value)}
                          placeholder={t("admin.settings.optionsPlaceholder")}
                          rows={3}
                          className="text-sm"
                        />
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <Switch
                        checked={field.required}
                        onCheckedChange={(v) => updateField(field.id, "required", v)}
                        className="scale-75"
                        aria-label={t("admin.settings.requiredField")}
                      />
                      <Label className="text-xs text-muted-foreground cursor-pointer">
                        {t("admin.settings.requiredField")}
                      </Label>
                      {field.required && (
                        <Badge className="text-xs bg-destructive/10 text-destructive border-destructive/30 border">
                          {t("admin.settings.required")}
                        </Badge>
                      )}
                    </div>
                  </div>

                  <Button aria-label={t("common.delete")}
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0 text-destructive hover:text-destructive hover:bg-destructive/20 mt-0.5"
                    onClick={() => removeField(field.id)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Button onClick={handleSave} disabled={saving}>
        {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
        {t("admin.settings.saveForm")}
      </Button>
    </div>
  );
}

// ─── AI Agent Tab ──────────────────────────────────────────────────────────────

function AgentTab() {
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    setLoading(true);
    supabase.auth.getSession().then(({ data: { session } }) => {
      fetch("/api/agent/settings", {
        headers: { Authorization: `Bearer ${session?.access_token}` },
      })
        .then(okJson)
        .then((data) => { if (!cancelled && data.name) setName(data.name); })
        .catch(() => { if (!cancelled) setFailed(true); })
        .finally(() => { if (!cancelled) setLoading(false); });
    });
    return () => { cancelled = true; };
  }, [attempt]);

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error(t("admin.settings.agentNameEmpty"));
      return;
    }
    setSaving(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch("/api/agent/settings", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({ name: trimmed }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error ?? t("admin.settings.saveFailed"));
      setName(json.name ?? trimmed);
      toast.success(t("admin.settings.agentNameUpdated"));
    } catch (err: any) {
      toast.error(err.message || t("admin.settings.agentNameFailed"));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <Skeleton className="h-32 w-full max-w-md" />;
  }
  if (failed) return <LoadFailed onRetry={() => setAttempt((n) => n + 1)} className="max-w-md" />;

  return (
    <Card className="max-w-md">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Sparkles className="h-4 w-4 text-primary" />
          {t("admin.settings.aiAssistant")}
        </CardTitle>
        <CardDescription>
          {t("admin.settings.aiDesc")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="adminsettings-agent-name">{t("admin.settings.agentName")}</Label>
          <Input id="adminsettings-agent-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
            placeholder="Solomon"
          />
        </div>
        <Button onClick={handleSave} disabled={saving}>
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
          {t("common.save")}
        </Button>
      </CardContent>
    </Card>
  );
}

// ─── School Settings Tab ──────────────────────────────────────────────────────

function SchoolSettingsTab() {
  const queryClient = useQueryClient();
  const { data: school, isLoading, refetch: refetchSchool } = useGetMySchool();
  const updateSchool = useUpdateSchool();

  const [form, setForm] = useState({ name: "", logoUrl: "", description: "", website: "", country: "", timeZone: "" });
  const { user } = useAuth();
  // The school's default language, when the loaded school record carries it ("" = not known).
  const [defaultLocale, setDefaultLocale] = useState<string>("");
  // Who gets a copy of each submission (api-server lib/submissionCopies.ts).
  const [copies, setCopies] = useState<{ teacher: boolean; admins: boolean; staffIds: string[] }>({ teacher: true, admins: true, staffIds: [] });
  const [staffMembers, setStaffMembers] = useState<Array<{ id: string; firstName?: string | null; lastName?: string | null; email?: string | null }>>([]);
  const [staffFailed, setStaffFailed] = useState(false);
  const [staffAttempt, setStaffAttempt] = useState(0);
  const [routingSaving, setRoutingSaving] = useState(false);

  // What the boxes were last filled with: the page has two cards, and saving
  // one reads the school again, which emptied what was typed in the other.
  const filled = useRef<{ form: typeof form; defaultLocale: string; copies: typeof copies } | null>(null);
  useEffect(() => {
    if (school) {
      const now = { form: {
        name: school.name || "",
        logoUrl: (school as any).logoUrl || "",
        description: (school as any).description || "",
        website: (school as any).website || "",
        country: (school as any).country || "",
        timeZone: (school as any).timeZone || "",
      }, defaultLocale, copies };
      const loc =
        (school as any).default_locale ??
        (school as any).defaultLocale ??
        (user as { school?: { default_locale?: string | null } | null } | null)?.school?.default_locale;
      if (typeof loc === "string" && loc) now.defaultLocale = loc;
      const meta = (school as any).assignment_routing;
      const c = meta?.copies;
      if (c && typeof c === "object") {
        now.copies = ({ teacher: c.teacher !== false, admins: c.admins !== false, staffIds: Array.isArray(c.staffIds) ? c.staffIds : [] });
      } else if (meta?.mode === "admin") {
        now.copies = { teacher: true, admins: true, staffIds: [] };
      } else if (meta?.mode === "staff" && meta.reviewer_id) {
        now.copies = { teacher: true, admins: false, staffIds: [meta.reviewer_id] };
      }
      const from = filled.current ?? { form, defaultLocale, copies };
      setForm((v) => mergeFresh(v, from.form, now.form));
      setDefaultLocale((v) => (v === from.defaultLocale ? now.defaultLocale : v));
      setCopies((v) => mergeFresh(v, from.copies, now.copies));
      filled.current = now;
    }
  }, [school]);

  useEffect(() => {
    if (!school?.id) return;
    setStaffFailed(false);
    apiFetch(`/api/users?school_id=${school.id}&role=staff`)
      .then(okJson)
      .then((data) => setStaffMembers(Array.isArray(data) ? data : []))
      .catch(() => setStaffFailed(true));
  }, [school?.id, staffAttempt]);

  const saveRouting = async () => {
    if (!school?.id) return;
    setRoutingSaving(true);
    try {
      const res = await apiFetch(`/api/schools/${school.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignment_routing: { copies } }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || String(res.status));
      }
      queryClient.invalidateQueries({ queryKey: getGetMySchoolQueryKey() });
      toast.success(t("admin.settings.routingSaved"));
    } catch (err) {
      toast.error((err as Error).message && !/^\d+$/.test((err as Error).message) ? (err as Error).message : t("admin.settings.routingFailed"));
    } finally {
      setRoutingSaving(false);
    }
  };

  // null: not chosen; undefined: school-time-zone.sql hasn't been run, so there is nothing to choose yet.
  const savedZone = (school as { timeZone?: string | null } | undefined)?.timeZone;
  const here = browserZone();
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));

  const handleSave = () => {
    if (!school) return;
    if (!form.name.trim()) { toast.error(t("admin.settings.nameRequired")); return; }
    updateSchool.mutate(
      {
        id: school.id,
        data: {
          name: form.name,
          // A cleared box removes the logo (undefined left the old one in place).
          logoUrl: form.logoUrl.trim() || null,
          description: form.description.trim(),
          website: form.website.trim(),
          country: form.country.trim(),
          ...(savedZone !== undefined && form.timeZone !== (savedZone ?? "") ? { timeZone: form.timeZone || null } : {}),
          ...(defaultLocale ? { defaultLocale: defaultLocale as Locale } : {}),
        } as any,
      },
      {
        onSuccess: () => {
          toast.success(t("admin.settings.saved"));
          queryClient.invalidateQueries({ queryKey: getGetMySchoolQueryKey() });
          if (form.timeZone !== (savedZone ?? "")) {
            // Every page's "today", and what it says is overdue.
            queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
            queryClient.invalidateQueries({ queryKey: ["admin-dashboard"] });
          }
        },
        onError: (err: any) => toast.error(err.message || t("admin.settings.saveSettingsFailed")),
      }
    );
  };

  if (isLoading) {
    return (
      <div className="max-w-2xl space-y-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="space-y-1.5">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-10 w-full" />
          </div>
        ))}
      </div>
    );
  }

  if (!school) return <LoadFailed onRetry={() => void refetchSchool()} className="max-w-2xl" />;

  return (
    <div className="max-w-2xl space-y-6">
      <Card className="border-0 shadow-sm">
        <CardHeader>
          <CardTitle className="text-base">{t("admin.settings.identity")}</CardTitle>
          <CardDescription>{t("admin.settings.identityDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="adminsettings-school-name">{t("admin.settings.schoolName")}</Label>
            <Input id="adminsettings-school-name"
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="Westfield Academy"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="adminsettings-logo-url">{t("admin.settings.logoUrl")}</Label>
            <Input id="adminsettings-logo-url"
              value={form.logoUrl}
              onChange={(e) => set("logoUrl", e.target.value)}
              placeholder="https://example.com/logo.png"
            />
            <Link href="/dashboard/admin/branding" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-gold-ink underline-offset-4 hover:underline" data-testid="settings-branding-link">
              <Paintbrush className="h-4 w-4" aria-hidden="true" />
              {t("admin.settings.brandingLink")}
            </Link>
            {form.logoUrl && (
              <div className="mt-2 flex items-center gap-3">
                <img
                  src={form.logoUrl}
                  alt={t("admin.settings.schoolLogo")}
                  className="h-12 w-12 rounded-lg object-contain border bg-muted/50"
                  onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
                />
                <p className="text-xs text-muted-foreground">{t("admin.settings.logoPreview")}</p>
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="adminsettings-description">{t("admin.settings.description")}</Label>
            <Textarea id="adminsettings-description"
              value={form.description}
              onChange={(e) => set("description", e.target.value)}
              placeholder={t("admin.settings.descriptionPlaceholder")}
              rows={3}
            />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="adminsettings-website">{t("admin.settings.website")}</Label>
              <Input id="adminsettings-website" type="url" inputMode="url" maxLength={300}
                value={form.website}
                onChange={(e) => set("website", e.target.value)}
                placeholder="https://"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="adminsettings-country">{t("admin.settings.country")}</Label>
              <CountrySelect id="adminsettings-country" value={form.country} onChange={(v) => set("country", v)} />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="border-0 shadow-sm" data-testid="school-language-card">
        <CardHeader>
          <CardTitle className="text-base">{t("admin.settings.language")}</CardTitle>
          <CardDescription>{t("admin.settings.languageDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-1.5">
          <Label htmlFor="adminsettings-default-locale">{t("admin.settings.languageLabel")}</Label>
          <Select value={defaultLocale} onValueChange={setDefaultLocale}>
            <SelectTrigger id="adminsettings-default-locale" className="sm:max-w-xs" data-testid="school-language-select">
              <SelectValue placeholder={t("admin.settings.languagePlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              {SUPPORTED_LANGUAGES.map((l) => (
                <SelectItem key={l.code} value={l.code} lang={l.bcp47}>
                  {l.nativeLabel}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{t("admin.settings.languageHelp")}</p>
        </CardContent>
      </Card>

      {savedZone !== undefined && (
        <Card className="border-0 shadow-sm" data-testid="school-time-zone-card">
          <CardHeader>
            <CardTitle className="text-base">{t("admin.settings.timeZone")}</CardTitle>
            <CardDescription>{t("admin.settings.timeZoneDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <Label htmlFor="adminsettings-time-zone">{t("admin.settings.timeZoneLabel")}</Label>
            <TimeZoneSelect id="adminsettings-time-zone" value={form.timeZone} onChange={(v) => set("timeZone", v)} className="sm:max-w-sm" />
            {form.timeZone ? (
              <p className="text-xs text-muted-foreground" data-testid="school-time-zone-now">{t("admin.settings.timeZoneNow", { when: nowIn(form.timeZone) })}</p>
            ) : (
              <div className="space-y-1" data-testid="school-time-zone-unset">
                <p className="text-xs text-muted-foreground">{t("admin.settings.timeZoneUnset")}</p>
                {here && (
                  <Button type="button" variant="outline" size="sm" className="h-auto min-h-10 whitespace-normal text-left" onClick={() => set("timeZone", here)} data-testid="school-time-zone-suggest">
                    {t("admin.settings.timeZoneUse", { zone: zoneLabel(here) })}
                  </Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Button onClick={handleSave} disabled={updateSchool.isPending}>
        {updateSchool.isPending ? (
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        ) : (
          <Save className="mr-2 h-4 w-4" />
        )}
        {t("admin.settings.saveChanges")}
      </Button>

      {/* Assignment Routing */}
      <Card className="border-0 shadow-sm">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <BookCheck className="h-4 w-4 text-primary" />
            {t("admin.settings.routing")}
          </CardTitle>
          <CardDescription>
            {t("admin.settings.routingDesc")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4" data-testid="submission-copies">
          <div className="flex items-start justify-between gap-4">
            <Label htmlFor="copies-teacher" className="leading-snug">
              {t("admin.settings.copies.teacher")}
              <span className="block text-xs font-normal text-muted-foreground">{t("admin.settings.copies.teacherHint")}</span>
            </Label>
            <Switch id="copies-teacher" checked={copies.teacher} onCheckedChange={(v) => setCopies((c) => ({ ...c, teacher: v }))} />
          </div>
          <div className="flex items-start justify-between gap-4">
            <Label htmlFor="copies-admins" className="leading-snug">
              {t("admin.settings.copies.admins")}
              <span className="block text-xs font-normal text-muted-foreground">{t("admin.settings.copies.adminsHint")}</span>
            </Label>
            <Switch id="copies-admins" checked={copies.admins} onCheckedChange={(v) => setCopies((c) => ({ ...c, admins: v }))} />
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">{t("admin.settings.copies.staff")}</p>
            {staffFailed ? (
              <LoadFailed onRetry={() => setStaffAttempt((n) => n + 1)} />
            ) : staffMembers.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("admin.settings.noStaff")}</p>
            ) : (
              <ul className="space-y-1.5">
                {staffMembers.map((m) => {
                  const name = [m.firstName, m.lastName].filter(Boolean).join(" ") || m.email || "";
                  const on = copies.staffIds.includes(m.id);
                  return (
                    <li key={m.id} className="flex items-center gap-2">
                      <Checkbox
                        id={`copies-staff-${m.id}`}
                        checked={on}
                        onCheckedChange={(v) => setCopies((c) => ({ ...c, staffIds: v ? [...new Set([...c.staffIds, m.id])] : c.staffIds.filter((x) => x !== m.id) }))}
                      />
                      <Label htmlFor={`copies-staff-${m.id}`} className="font-normal">{name}</Label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{t("admin.settings.copies.what")}</p>
        </CardContent>
      </Card>

      <Button onClick={saveRouting} disabled={routingSaving}>
        {routingSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
        {t("admin.settings.saveRouting")}
      </Button>

      {/* The school's transfer code: its owner and super admins only (the API decides). */}
      <div id="transfer-code">
        <TransferCodeCard schoolId={school?.id} />
      </div>
    </div>
  );
}

// ─── Reminders Tab ────────────────────────────────────────────────────────────

// What GET/POST /api/reminders return (camelCase; the tab used to read
// target_user_id / send_at, so every row showed "To:" and no date).
interface Reminder {
  id: string;
  targetUserId: string | null;
  targetUserName: string | null;
  targetRole: string | null;
  message: string;
  sendAt: string;
  sent: boolean | null;
}

const ALL_TEACHERS = "__all__";

function RemindersTab({ schoolId }: { schoolId: string | undefined }) {
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  // The school's teachers to choose from (the API takes an id, never an e-mail).
  const [teachers, setTeachers] = useState<Array<{ id: string; firstName?: string | null; lastName?: string | null; email?: string | null }>>([]);

  const [form, setForm] = useState({
    target_user_id: "",
    message: "",
    send_before_hours: "24",
    class_date: "",
  });

  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Load reminders
  useEffect(() => {
    if (!schoolId) return;
    setLoading(true);
    setFailed(false);
    // "No reminders", or no teacher to choose, only when that is the answer.
    Promise.all([
      apiFetch(`/api/reminders?school_id=${schoolId}`).then(okJson).then((data) => setReminders(Array.isArray(data) ? data : [])),
      apiFetch(`/api/users?school_id=${schoolId}&role=teacher`).then(okJson).then((data) => setTeachers(Array.isArray(data) ? data : [])),
    ])
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [schoolId, attempt]);

  const setF = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const teacherName = (m: { firstName?: string | null; lastName?: string | null; email?: string | null }) =>
    [m.firstName, m.lastName].filter(Boolean).join(" ") || m.email || "";

  const handleAdd = async () => {
    if (!form.target_user_id.trim()) { toast.error(t("admin.settings.teacherRequired")); return; }
    if (!form.message.trim()) { toast.error(t("admin.settings.messageRequired")); return; }
    if (!form.class_date) { toast.error(t("admin.settings.classDateRequired")); return; }

    const classDate = new Date(form.class_date);
    const sendAt = new Date(classDate.getTime() - Number(form.send_before_hours || 24) * 60 * 60 * 1000);
    if (sendAt <= new Date()) { toast.error(t("admin.reminders.futureRequired")); return; }

    setSending(true);
    try {
      const res = await apiFetch("/api/reminders", {
        method: "POST",
        body: JSON.stringify({
          school_id: schoolId,
          ...(form.target_user_id === ALL_TEACHERS ? { target_role: "teacher" } : { target_user_id: form.target_user_id }),
          message: form.message.trim(),
          send_at: sendAt.toISOString(),
          type: "admin_to_teacher",
        }),
      });
      if (!res.ok) throw new Error(t("admin.settings.scheduleFailed"));
      const created = await res.json();
      setReminders((r) => [created, ...r]);
      setForm({ target_user_id: "", message: "", send_before_hours: "24", class_date: "" });
      toast.success(t("admin.settings.reminderScheduled"));
    } catch (err: any) {
      toast.error(err.message || t("admin.settings.scheduleFailed"));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="max-w-2xl space-y-6">
      <Card className="border-0 shadow-sm">
        <CardHeader>
          <CardTitle className="text-base">{t("admin.settings.scheduleTitle")}</CardTitle>
          <CardDescription>{t("admin.settings.scheduleDesc")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="adminsettings-teacher-user-id-or-email">{t("admin.settings.teacherPick")}</Label>
            <Select value={form.target_user_id} onValueChange={(v) => setF("target_user_id", v)}>
              <SelectTrigger id="adminsettings-teacher-user-id-or-email" data-testid="reminder-teacher">
                <SelectValue placeholder={t("admin.reminders.selectTeacher")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_TEACHERS}>{t("admin.reminders.allTeachers")}</SelectItem>
                {teachers.map((m) => (
                  <SelectItem key={m.id} value={m.id}>{teacherName(m)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="adminsettings-message">{t("admin.settings.message")}</Label>
            <Textarea id="adminsettings-message"
              value={form.message}
              onChange={(e) => setF("message", e.target.value)}
              placeholder={t("admin.settings.messagePlaceholder")}
              rows={3}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="adminsettings-class-date-amp-time">{t("admin.settings.classDateTime")}</Label>
              <Input id="adminsettings-class-date-amp-time"
                type="datetime-local"
                value={form.class_date}
                onChange={(e) => setF("class_date", e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="adminsettings-send-before-hours">{t("admin.settings.sendBefore")}</Label>
              <Input id="adminsettings-send-before-hours"
                type="number"
                min="1"
                value={form.send_before_hours}
                onChange={(e) => setF("send_before_hours", e.target.value)}
                placeholder="24"
              />
            </div>
          </div>
          <Button onClick={handleAdd} disabled={sending} className="w-full">
            {sending ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Bell className="mr-2 h-4 w-4" />
            )}
            {t("admin.settings.scheduleReminder")}
          </Button>
        </CardContent>
      </Card>

      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-foreground/80">{t("admin.settings.scheduledReminders")}</h3>
        {loading ? (
          <div className="space-y-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-16 w-full rounded-lg" />
            ))}
          </div>
        ) : failed ? (
          <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />
        ) : reminders.length === 0 ? (
          <div className="text-center py-10 text-muted-foreground text-sm border rounded-xl">
            {t("admin.settings.noReminders")}
          </div>
        ) : (
          <div className="space-y-2">
            {reminders.map((r) => (
              <div
                key={r.id}
                className="flex items-start justify-between p-4 rounded-xl border bg-muted/30"
              >
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-foreground">{r.message}</p>
                  <p className="text-xs text-muted-foreground">
                    {t("admin.settings.to", { to: r.targetUserName ?? (r.targetRole === "teacher" ? t("admin.reminders.allTeachers") : t("admin.reminders.unknown")) })}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t("admin.settings.sendAt", {
                      when: formatDate(r.sendAt, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
                    })}
                  </p>
                </div>
                <Badge variant="outline" className="text-xs shrink-0">
                  {r.sent ? t("admin.reminders.sent") : t("admin.reminders.pending")}
                </Badge>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

const SETTINGS_TABS = ["permissions", "form", "school", "reminders", "agent"];

export default function AdminSettings() {
  const { data: school } = useGetMySchool();
  const schoolId = school?.id;
  const [, setLocation] = useLocation();
  // ?tab=school opens a tab directly (links from the transfer notices and SOPs),
  // and the open tab stays in the address: Back from Branding returns to it.
  const wantedTab = new URLSearchParams(useSearch()).get("tab");
  const tab = wantedTab && SETTINGS_TABS.includes(wantedTab) ? wantedTab : "permissions";

  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin" label={t("admin.settings.backToDashboard")} />
      <div className="space-y-6">
        <div>
          <h1>{t("admin.settings.title")}</h1>
          <p className="text-muted-foreground mt-0.5">
            {t("admin.settings.subtitle")}
          </p>
        </div>

        {/* Manual: Branding is a page of its own, so moving along the tabs with the arrow keys must not open it. */}
        <Tabs
          value={tab}
          activationMode="manual"
          onValueChange={(v) => (v === "branding" ? setLocation("/dashboard/admin/branding") : setLocation(`/dashboard/admin/settings?tab=${v}`, { replace: true }))}
        >
          <TabsList className="w-full justify-start overflow-x-auto md:flex-wrap no-scrollbar border-b rounded-none bg-transparent p-0 h-auto gap-0">
            {[
              { value: "permissions", label: t("admin.settings.tabPermissions"), icon: Shield },
              { value: "form", label: t("admin.settings.tabForm"), icon: FileText },
              { value: "school", label: t("admin.settings.tabSchool"), icon: Building2 },
              { value: "branding", label: t("nav.branding"), icon: Paintbrush },
              { value: "reminders", label: t("admin.settings.tabReminders"), icon: Bell },
              { value: "agent", label: t("admin.settings.aiAssistant"), icon: Sparkles },
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <TabsTrigger
                  key={tab.value}
                  value={tab.value}
                  className="flex shrink-0 items-center gap-2 rounded-none border-b-2 border-transparent text-muted-foreground data-[state=active]:text-foreground data-[state=active]:border-gold data-[state=active]:bg-transparent data-[state=active]:shadow-none px-4 py-3 text-sm font-medium"
                >
                  <Icon className="h-4 w-4" />
                  {tab.label}
                </TabsTrigger>
              );
            })}
          </TabsList>

          <TabsContent value="permissions" className="mt-6">
            <PermissionsTab schoolId={schoolId} />
          </TabsContent>
          <TabsContent value="form" className="mt-6">
            <ApplicationFormTab schoolId={schoolId} />
          </TabsContent>
          <TabsContent value="school" className="mt-6">
            <SchoolSettingsTab />
          </TabsContent>
          <TabsContent value="reminders" className="mt-6">
            <RemindersTab schoolId={schoolId} />
          </TabsContent>
          <TabsContent value="agent" className="mt-6">
            <AgentTab />
          </TabsContent>
        </Tabs>
      </div>
    </AdminLayout>
  );
}
