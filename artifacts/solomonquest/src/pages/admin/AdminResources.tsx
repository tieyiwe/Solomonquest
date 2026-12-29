import { LoadFailed } from "@/components/common/States";
import { useState, useEffect, useCallback } from "react";
import { Link } from "wouter";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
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
import {
  ArrowLeft,
  FolderOpen,
  Plus,
  Search,
  Link2,
  FileText,
  Image,
  Film,
  File,
  Trash2,
  ExternalLink,
  Upload,
  Globe,
  Lock,
  Loader2,
  Download,
} from "lucide-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { formatDate } from "@/i18n/format";
import { BackLink } from "@/components/layout/BackLink";

type ResourceFileType = "file" | "link" | "video" | "document" | "image";
type Visibility = "all" | "teachers" | "students" | "admin";

interface SchoolResource {
  id: string | number;
  title: string;
  description?: string;
  category: string;
  file_type: string;
  file_url: string;
  download_count: number;
  visibility: Visibility;
  uploaded_by: string;
  created_at: string;
}

// Stored category values; shown via categoryLabel().
const CATEGORIES = [
  "General",
  "Curriculum",
  "Forms & Documents",
  "Policies",
  "Media",
  "References",
];

function fileIconComponent(file_type: string) {
  const ft = (file_type || "").toLowerCase();
  if (["jpg", "jpeg", "png", "gif", "svg"].includes(ft))
    return <Image className="h-5 w-5 text-success" />;
  if (["mp4", "mov", "avi", "webm"].includes(ft))
    return <Film className="h-5 w-5 text-destructive" />;
  if (["pdf", "doc", "docx", "txt"].includes(ft))
    return <FileText className="h-5 w-5 text-warning" />;
  if (ft === "link") return <Link2 className="h-5 w-5 text-primary" />;
  return <File className="h-5 w-5 text-muted-foreground" />;
}

function fileBg(file_type: string) {
  const ft = (file_type || "").toLowerCase();
  if (["jpg", "jpeg", "png", "gif", "svg"].includes(ft)) return "bg-success/10";
  if (["mp4", "mov", "avi", "webm"].includes(ft)) return "bg-destructive/10";
  if (["pdf", "doc", "docx", "txt"].includes(ft)) return "bg-warning/10";
  if (ft === "link") return "bg-primary/10";
  return "bg-muted";
}

async function getToken(): Promise<string | null> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token ?? null;
}

interface AddResourceForm {
  title: string;
  description: string;
  file_type: string;
  file_url: string;
  category: string;
  visibility: Visibility;
}

const defaultForm: AddResourceForm = {
  title: "",
  description: "",
  file_type: "pdf",
  file_url: "",
  category: "General",
  visibility: "all",
};

const CATEGORY_KEYS: Record<string, string> = {
  General: "admin.resources.categories.General",
  Curriculum: "admin.resources.categories.Curriculum",
  "Forms & Documents": "admin.resources.categories.Forms",
  Policies: "admin.resources.categories.Policies",
  Media: "admin.resources.categories.Media",
  References: "admin.resources.categories.References",
};

function categoryLabel(cat: string): string {
  return CATEGORY_KEYS[cat] ? t(CATEGORY_KEYS[cat]) : cat;
}

function visibilityText(v: string): string {
  if (v === "all") return t("admin.resources.everyone");
  if (v === "teachers") return t("admin.resources.visTeachers");
  if (v === "students") return t("admin.resources.visStudents");
  if (v === "admin") return t("admin.resources.visAdmin");
  return v;
}

function ResourceCard({
  resource,
  onDelete,
  onDownload,
}: {
  resource: SchoolResource;
  onDelete: (id: string | number) => void;
  onDownload: (resource: SchoolResource) => void;
}) {
  return (
    <Card className="border border-border shadow-sm hover:shadow-md transition-shadow">
      <CardContent className="p-4">
        <div className="flex items-start gap-3">
          <div
            className={`h-10 w-10 rounded-xl ${fileBg(resource.file_type)} flex items-center justify-center shrink-0`}
          >
            {fileIconComponent(resource.file_type)}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <p className="min-w-0 break-words font-semibold text-foreground text-sm leading-tight">{resource.title}</p>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button aria-label={t("common.delete")}
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive hover:bg-destructive/20"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t("admin.resources.deleteTitle")}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {t("admin.resources.deleteDesc", { title: resource.title })}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                    <AlertDialogAction
                      className="bg-destructive hover:bg-destructive/90"
                      onClick={() => onDelete(resource.id)}
                    >
                      {t("common.delete")}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
            {resource.description && (
              <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                {resource.description}
              </p>
            )}
            <div className="flex items-center gap-2 mt-2 flex-wrap">
              <Badge variant="outline" className="text-xs capitalize">
                {categoryLabel(resource.category)}
              </Badge>
              <span className="uppercase text-xs text-muted-foreground">{resource.file_type}</span>
              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                {resource.visibility === "all" ? (
                  <Globe className="h-3 w-3" />
                ) : (
                  <Lock className="h-3 w-3" />
                )}
                <span className="capitalize">
                  {visibilityText(resource.visibility)}
                </span>
              </div>
              <span className="text-xs text-muted-foreground">
                {t("admin.resources.by", { name: resource.uploaded_by })}
              </span>
              <span className="text-xs text-muted-foreground">
                {formatDate(resource.created_at)}
              </span>
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <Download className="h-3 w-3" />
                {resource.download_count}
              </span>
            </div>
          </div>
        </div>
        <div className="mt-3 pt-3 border-t flex items-center justify-between">
          {resource.file_url && (
            <a
              href={resource.file_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
            >
              <ExternalLink className="h-3 w-3" />
              {t("admin.resources.openResource")}
            </a>
          )}
          <Button
            size="sm"
            variant="outline"
            className="flex items-center gap-1.5 ml-auto"
            onClick={() => onDownload(resource)}
          >
            <Download className="h-3.5 w-3.5" />
            {t("admin.resources.download")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export default function AdminResources() {
  const { user } = useAuth();
  const [resources, setResources] = useState<SchoolResource[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [visibilityFilter, setVisibilityFilter] = useState<"all" | Visibility>("all");
  const [addOpen, setAddOpen] = useState(false);
  const [addMode, setAddMode] = useState<"link" | "file">("link");
  const [form, setForm] = useState<AddResourceForm>(defaultForm);
  const [saving, setSaving] = useState(false);

  const schoolId = (user as any)?.schoolId ?? (user as any)?.school_id;

  const setField = (key: keyof AddResourceForm, value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  /** `again`: the list is on the page already, which then says nothing itself when it can't be read. */
  const fetchResources = useCallback(async (again = false) => {
    if (!schoolId) return;
    setLoading(true);
    setFailed(false);
    try {
      const token = await getToken();
      const res = await fetch(`/api/school-resources?school_id=${schoolId}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(t("admin.resources.fetchFailed"));
      const data = await res.json();
      setResources(Array.isArray(data) ? data : data.resources ?? []);
    } catch (err: any) {
      setFailed(true);
      if (again) toast.error(err.message || t("admin.resources.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [schoolId]);

  useEffect(() => {
    fetchResources();
  }, [fetchResources]);

  const handleDownload = async (resource: SchoolResource) => {
    try {
      const token = await getToken();
      const res = await fetch(`/api/school-resources/${resource.id}/download`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (res.ok) {
        const { downloadCount } = (await res.json()) as { downloadCount: number };
        setResources((prev) =>
          prev.map((r) => (r.id === resource.id ? { ...r, download_count: downloadCount } : r))
        );
      }
    } catch {
      // silently update count failed; still open the resource
    }
    if (resource.file_url) window.open(resource.file_url, "_blank");
  };

  const handleDelete = async (id: string | number) => {
    // Server errors used to be ignored: the resource vanished with
    // "Resource removed" and came back on the next visit.
    try {
      const token = await getToken();
      const res = await fetch(`/api/school-resources/${id}`, {
        method: "DELETE",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok && res.status !== 404) throw new Error(String(res.status));
    } catch {
      toast.error(t("admin.resources.removeFailed"));
      return;
    }
    setResources((r) => r.filter((res) => res.id !== id));
    toast.success(t("admin.resources.removed"));
  };

  const handleAdd = async () => {
    if (!form.title.trim()) { toast.error(t("admin.resources.titleRequired")); return; }
    if (addMode === "link" && !form.file_url.trim()) { toast.error(t("admin.resources.urlRequired")); return; }
    setSaving(true);
    try {
      const token = await getToken();
      const body: Record<string, unknown> = {
        school_id: schoolId,
        title: form.title,
        description: form.description,
        category: form.category,
        visibility: form.visibility,
        file_url: form.file_url,
        file_type: addMode === "link" ? "link" : form.file_type,
      };
      const res = await fetch("/api/school-resources", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(t("admin.resources.uploadResourceFailed"));
      toast.success(t("admin.resources.added"));
      setForm(defaultForm);
      setAddOpen(false);
      fetchResources(true);
    } catch (err: any) {
      toast.error(err.message || t("admin.resources.uploadFailed"));
    } finally {
      setSaving(false);
    }
  };

  const filtered = resources.filter((r) => {
    const matchSearch = `${r.title} ${r.description ?? ""}`.toLowerCase().includes(search.toLowerCase());
    const matchCat = categoryFilter === "all" || r.category === categoryFilter;
    const matchVis = visibilityFilter === "all" || r.visibility === visibilityFilter;
    return matchSearch && matchCat && matchVis;
  });

  const categoryCounts = CATEGORIES.reduce<Record<string, number>>((acc, cat) => {
    acc[cat] = resources.filter((r) => r.category === cat).length;
    return acc;
  }, {});

  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin" label={t("admin.resources.backToDashboard")} />
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1>{t("admin.resources.title")}</h1>
            <p className="text-muted-foreground mt-0.5">
              {t("admin.resources.subtitle")}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => { setAddMode("file"); setAddOpen(true); }}
            >
              <Upload className="mr-2 h-4 w-4" />
              {t("admin.resources.uploadFile")}
            </Button>
            <Button size="sm" onClick={() => { setAddMode("link"); setAddOpen(true); }}>
              <Plus className="mr-2 h-4 w-4" />
              {t("admin.resources.addResource")}
            </Button>
          </div>
        </div>

        {/* Category summary chips */}
        <div className="grid grid-cols-3 sm:grid-cols-7 gap-2">
          <button aria-pressed={categoryFilter === "all"}
            onClick={() => setCategoryFilter("all")}
            className={`p-3 rounded-xl border text-left transition-all ${
              categoryFilter === "all"
                ? "border-primary bg-primary/5 ring-1 ring-primary"
                : "border-border bg-card hover:border-input"
            }`}
          >
            <p className="text-lg font-bold text-foreground">{resources.length}</p>
            <p className="text-xs text-muted-foreground">{t("admin.resources.all")}</p>
          </button>
          {CATEGORIES.map((cat) => (
            <button aria-pressed={categoryFilter === cat}
              key={cat}
              onClick={() => setCategoryFilter(cat === categoryFilter ? "all" : cat)}
              className={`p-3 rounded-xl border text-left transition-all ${
                categoryFilter === cat
                  ? "border-primary bg-primary/5 ring-1 ring-primary"
                  : "border-border bg-card hover:border-input"
              }`}
            >
              <p className="text-lg font-bold text-foreground">{categoryCounts[cat] ?? 0}</p>
              <p className="text-xs text-muted-foreground truncate">{categoryLabel(cat)}</p>
            </button>
          ))}
        </div>

        {/* Search & Filters */}
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              className="pl-9"
              placeholder={t("admin.resources.search")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <Select value={categoryFilter} onValueChange={setCategoryFilter}>
            <SelectTrigger aria-label={t("admin.resources.category")} className="w-48">
              <SelectValue placeholder={t("admin.resources.category")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("admin.resources.allCategories")}</SelectItem>
              {CATEGORIES.map((cat) => (
                <SelectItem key={cat} value={cat}>{categoryLabel(cat)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={visibilityFilter}
            onValueChange={(v) => setVisibilityFilter(v as "all" | Visibility)}
          >
            <SelectTrigger aria-label={t("admin.resources.visibility")} className="w-40">
              <SelectValue placeholder={t("admin.resources.visibility")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("admin.resources.allAudiences")}</SelectItem>
              <SelectItem value="teachers">{t("admin.resources.teachersOnly")}</SelectItem>
              <SelectItem value="students">{t("admin.resources.studentsOnly")}</SelectItem>
              <SelectItem value="admin">{t("admin.resources.adminOnly")}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Resource Grid */}
        {loading ? (
          <div className="text-center py-20 text-muted-foreground">
            <Loader2 className="h-8 w-8 mx-auto mb-3 animate-spin opacity-40" />
            <p>{t("admin.resources.loading")}</p>
          </div>
        ) : failed && resources.length === 0 ? (
          <LoadFailed onRetry={() => void fetchResources()} />
        ) : filtered.length === 0 ? (
          <div className="text-center py-20 text-muted-foreground">
            <FolderOpen className="h-10 w-10 mx-auto mb-3 opacity-30" />
            <p className="font-medium">{t("admin.resources.noneFound")}</p>
            <p className="text-sm mt-1">
              {search || categoryFilter !== "all"
                ? t("admin.resources.adjustFilters")
                : t("admin.resources.addFirst")}
            </p>
            {!search && (
              <Button
                className="mt-4"
                size="sm"
                onClick={() => { setAddMode("link"); setAddOpen(true); }}
              >
                <Plus className="mr-2 h-4 w-4" />
                {t("admin.resources.addResource")}
              </Button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filtered.map((resource) => (
              <ResourceCard
                key={resource.id}
                resource={resource}
                onDelete={handleDelete}
                onDownload={handleDownload}
              />
            ))}
          </div>
        )}
      </div>

      {/* Add / Upload Dialog */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{addMode === "link" ? t("admin.resources.addResource") : t("admin.resources.uploadResource")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 mt-2">
            {/* Mode toggle */}
            <div className="flex rounded-lg border p-1 gap-1 bg-muted/50">
              <button aria-pressed={addMode === "link"}
                onClick={() => setAddMode("link")}
                className={`flex-1 flex items-center justify-center gap-2 py-1.5 rounded-md text-sm font-medium transition-colors ${
                  addMode === "link" ? "bg-card shadow-sm text-foreground" : "text-muted-foreground"
                }`}
              >
                <Link2 className="h-3.5 w-3.5" />
                {t("admin.resources.linkUrl")}
              </button>
              <button aria-pressed={addMode === "file"}
                onClick={() => setAddMode("file")}
                className={`flex-1 flex items-center justify-center gap-2 py-1.5 rounded-md text-sm font-medium transition-colors ${
                  addMode === "file" ? "bg-card shadow-sm text-foreground" : "text-muted-foreground"
                }`}
              >
                <Upload className="h-3.5 w-3.5" />
                {t("admin.resources.fileUrl")}
              </button>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="adminresources-title">{t("admin.resources.titleLabel")}</Label>
              <Input id="adminresources-title"
                placeholder={t("admin.resources.titlePlaceholder")}
                value={form.title}
                onChange={(e) => setField("title", e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="adminresources-description">{t("admin.resources.description")}</Label>
              <Textarea id="adminresources-description"
                placeholder={t("admin.resources.descriptionPlaceholder")}
                rows={2}
                value={form.description}
                onChange={(e) => setField("description", e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label>{addMode === "link" ? t("admin.resources.urlLabel") : t("admin.resources.fileUrlLabel")}</Label>
              <Input
                type="url"
                aria-label={addMode === "link" ? t("admin.resources.urlLabel") : t("admin.resources.fileUrlLabel")}
                placeholder="https://..."
                value={form.file_url}
                onChange={(e) => setField("file_url", e.target.value)}
              />
            </div>

            {addMode === "file" && (
              <div className="space-y-1.5">
                <Label htmlFor="adminresources-file-type">{t("admin.resources.fileType")}</Label>
                <Select value={form.file_type} onValueChange={(v) => setField("file_type", v)}>
                  <SelectTrigger id="adminresources-file-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "jpg", "png", "txt", "mp4", "other"].map((ft) => (
                      <SelectItem key={ft} value={ft}>{ft.toUpperCase()}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="adminresources-category">{t("admin.resources.category")}</Label>
                <Select value={form.category} onValueChange={(v) => setField("category", v)}>
                  <SelectTrigger id="adminresources-category">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CATEGORIES.map((cat) => (
                      <SelectItem key={cat} value={cat}>{categoryLabel(cat)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="adminresources-visible-to">{t("admin.resources.visibleTo")}</Label>
                <Select value={form.visibility} onValueChange={(v) => setField("visibility", v)}>
                  <SelectTrigger id="adminresources-visible-to">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("admin.resources.everyone")}</SelectItem>
                    <SelectItem value="teachers">{t("admin.resources.teachersOnly")}</SelectItem>
                    <SelectItem value="students">{t("admin.resources.studentsOnly")}</SelectItem>
                    <SelectItem value="admin">{t("admin.resources.adminOnly")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <Button className="w-full" onClick={handleAdd} disabled={saving}>
              {saving ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Plus className="mr-2 h-4 w-4" />
              )}
              {addMode === "link" ? t("admin.resources.addResource") : t("admin.resources.uploadResource")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </AdminLayout>
  );
}
