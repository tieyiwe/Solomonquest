import { useLatest } from "@/lib/latest";
import { useState, useEffect, useCallback, useRef } from "react";
import { OwnerOnlyNote, OwnerPowerGate, useOwnerPowers } from "@/components/ownerPowers/ownerPowers";
import { shrinkLogo, EXT_FOR_IMAGE_TYPE } from "@/lib/imageShrink";
import { CoverPicker, removeUnusedCovers } from "@/components/schools/CoverPicker";
import { isLibraryCover } from "@/lib/coverLibrary";
import { SafeImage, sizedImageUrl } from "@/components/common/SafeImage";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import {
  Plus,
  Trash2,
  ChevronUp,
  ChevronDown,
  ExternalLink,
  Eye,
  Globe,
  Facebook,
  Instagram,
  Linkedin,
  Youtube,
  Twitter,
  School,
  Users,
  BookOpen,
  Award,
  Star,
  Clock,
  Loader2,
  ArrowLeft,
  ImagePlus,
} from "lucide-react";
import { SchoolTopBar } from "@/components/schools/SchoolTopBar";
import { Link } from "wouter";
import { LoadFailed, LoadingRows } from "@/components/common/States";
import { okJson } from "@/lib/okJson";
import { useQueryClient } from "@tanstack/react-query";
import { getGetMySchoolQueryKey } from "@workspace/api-client-react";
import { buildSchoolTheme, contrast, hslHex, type Hsl, type ModeTokens } from "@/lib/schoolTheme";
import { Rich } from "@/components/accounting/Rich";
import { t } from "@/i18n";

// ─── Types ────────────────────────────────────────────────────────────────────

interface HeroSlide {
  id: string;
  image_url: string;
  title: string;
  subtitle: string;
  cta_text: string;
  cta_url: string;
  overlay_color: string;
  overlay_opacity: number;
}

interface StatItem {
  id: string;
  icon: string;
  label: string;
  value: string;
}

interface FeatureItem {
  id: string;
  icon: string;
  title: string;
  description: string;
}

interface Testimonial {
  id: string;
  name: string;
  role: string;
  quote: string;
  avatar_url: string;
}

interface Branding {
  logo_url: string;
  school_name: string;
  tagline: string;
  slug: string;
  banner_slides: HeroSlide[];
  hero_settings: {
    animation: "fade" | "slide" | "zoom" | "none";
    auto_advance: boolean;
    interval_seconds: number;
  };
  primary_color: string;
  secondary_color: string;
  accent_color: string;
  heading_text_color: string;
  heading_font: string;
  body_font: string;
  border_radius: "sharp" | "rounded" | "pill";
  stats_visible: boolean;
  stats: StatItem[];
  features: FeatureItem[];
  testimonials: Testimonial[];
  show_announcement: boolean;
  announcement_text: string;
  announcement_bg_color: string;
  social_website: string;
  social_facebook: string;
  social_twitter: string;
  social_instagram: string;
  social_linkedin: string;
  social_youtube: string;
  custom_css: string;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const HEADING_FONTS = [
  "Inter",
  "Poppins",
  "Montserrat",
  "Playfair Display",
  "Merriweather",
  "Lora",
  "Raleway",
];

const BODY_FONTS = [
  "Inter",
  "Open Sans",
  "Roboto",
  "Lato",
  "Source Sans Pro",
];

const STAT_ICONS = ["Users", "BookOpen", "Award", "Star", "Globe", "Clock"];

const FEATURE_ICONS = [
  "BookOpen", "Users", "Award", "Star", "Globe", "Clock",
  "Lightbulb", "Heart", "Shield", "Zap", "Target", "Layers",
];

// Labels are translation keys, translated at render.
const BORDER_RADIUS_OPTIONS: { value: "sharp" | "rounded" | "pill"; label: string; px: string; desc: string }[] = [
  { value: "sharp", label: "admin.branding.radiusSharp", px: "0px", desc: "admin.branding.radiusSharpDesc" },
  { value: "rounded", label: "admin.branding.radiusRounded", px: "8px", desc: "admin.branding.radiusRoundedDesc" },
  { value: "pill", label: "admin.branding.radiusPill", px: "24px", desc: "admin.branding.radiusPillDesc" },
];

const INTERVAL_OPTIONS = [3, 5, 7, 10];

const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const isWebUrl = (v: string) => /^https?:\/\/[^\s]+$/i.test(v);

/** Mirrors the server's checks (api-server lib/brandingValidation.ts) so the
 *  admin hears about a bad value before the request goes out. */
function brandingProblem(b: Branding, schoolId?: string): string | null {
  const colours: [string, string][] = [
    [t("admin.branding.colourPrimary"), b.primary_color], [t("admin.branding.colourSecondary"), b.secondary_color],
    [t("admin.branding.colourAccent"), b.accent_color], [t("admin.branding.colourHeading"), b.heading_text_color],
    [t("admin.branding.colourAnnouncement"), b.announcement_bg_color],
    ...b.banner_slides.map((s, i) => [t("admin.branding.slideOverlay", { n: i + 1 }), s.overlay_color] as [string, string]),
  ];
  for (const [label, v] of colours) if (!HEX_RE.test(v)) return t("admin.branding.mustBeHex", { label });
  const urls: [string, string][] = [
    [t("admin.branding.logo"), b.logo_url],
    ...b.banner_slides.map((s, i) => [t("admin.branding.slideImageUrl", { n: i + 1 }), isLibraryCover(s.image_url) ? "" : s.image_url] as [string, string]),
    ...b.testimonials.map((tm, i) => [t("admin.branding.testimonialAvatar", { n: i + 1 }), tm.avatar_url] as [string, string]),
    [t("admin.branding.website"), b.social_website], ["Facebook", b.social_facebook], ["Twitter / X", b.social_twitter],
    ["Instagram", b.social_instagram], ["LinkedIn", b.social_linkedin], ["YouTube", b.social_youtube],
  ];
  for (const [label, v] of urls) if (v && !isWebUrl(v)) return t("admin.branding.mustBeHttps", { label });
  for (const [i, s] of b.banner_slides.entries()) {
    if (s.cta_url && !isWebUrl(s.cta_url) && !(s.cta_url.startsWith("/") && !s.cta_url.startsWith("//"))) {
      return t("admin.branding.slideLinkInvalid", { n: i + 1 });
    }
  }
  if (b.custom_css.includes("<")) return t("admin.branding.cssNoTags");
  if (/@import/i.test(b.custom_css)) return t("admin.branding.cssNoImport");
  // Images may only be the school's own uploads (the API refuses others): an
  // outside image would let the page track its visitors.
  if (b.custom_css.includes("\\") || /image-set\s*\(|@font-face|@namespace/i.test(b.custom_css)) return t("admin.branding.cssNoEscapes");
  const own = `${new URL(supabase.storage.from("school-assets").getPublicUrl("x").data.publicUrl).origin}/storage/v1/object/public/school-assets/school-logos/${schoolId ?? ""}/`;
  for (const m of b.custom_css.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi)) {
    if (!schoolId || !m[2].startsWith(own)) return t("admin.branding.cssImagesOwn");
  }
  return null;
}

/** Starter content in the admin's language (saved as the school's page content). */
const defaultBranding = (): Branding => ({
  logo_url: "",
  school_name: "",
  tagline: "",
  slug: "",
  banner_slides: [
    {
      id: crypto.randomUUID(),
      image_url: "",
      title: t("admin.branding.defaultSlideTitle"),
      subtitle: t("admin.branding.defaultSlideSubtitle"),
      cta_text: t("admin.branding.applyNow"),
      cta_url: "/apply",
      overlay_color: "#000000",
      overlay_opacity: 40,
    },
  ],
  hero_settings: {
    animation: "fade",
    auto_advance: true,
    interval_seconds: 5,
  },
  primary_color: "#141d33",
  secondary_color: "#c9a054",
  accent_color: "#f59e0b",
  heading_text_color: "#1f2937",
  heading_font: "Inter",
  body_font: "Inter",
  border_radius: "rounded",
  stats_visible: true,
  stats: [
    { id: crypto.randomUUID(), icon: "Users", label: t("admin.branding.defaultStatStudents"), value: "500+" },
    { id: crypto.randomUUID(), icon: "BookOpen", label: t("admin.branding.defaultStatCourses"), value: "50+" },
    { id: crypto.randomUUID(), icon: "Award", label: t("admin.branding.defaultStatAwards"), value: "20+" },
  ],
  features: [
    { id: crypto.randomUUID(), icon: "BookOpen", title: t("admin.branding.defaultFeature1Title"), description: t("admin.branding.defaultFeature1Desc") },
    { id: crypto.randomUUID(), icon: "Users", title: t("admin.branding.defaultFeature2Title"), description: t("admin.branding.defaultFeature2Desc") },
  ],
  testimonials: [
    { id: crypto.randomUUID(), name: "Sarah K.", role: t("admin.branding.defaultTestimonialRole"), quote: t("admin.branding.defaultTestimonialQuote"), avatar_url: "" },
  ],
  show_announcement: false,
  announcement_text: "",
  announcement_bg_color: "#3b82f6",
  social_website: "",
  social_facebook: "",
  social_twitter: "",
  social_instagram: "",
  social_linkedin: "",
  social_youtube: "",
  custom_css: "",
});

// ─── API helper ───────────────────────────────────────────────────────────────

async function apiFetch(path: string, options: RequestInit = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  return fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
}

// ─── Icon renderer ────────────────────────────────────────────────────────────

function IconDisplay({ name, className = "w-5 h-5" }: { name: string; className?: string }) {
  const icons: Record<string, React.ReactNode> = {
    Users: <Users className={className} />,
    BookOpen: <BookOpen className={className} />,
    Award: <Award className={className} />,
    Star: <Star className={className} />,
    Globe: <Globe className={className} />,
    Clock: <Clock className={className} />,
  };
  return <>{icons[name] || <Star className={className} />}</>;
}

// ─── Color Picker Row ─────────────────────────────────────────────────────────

function ColorPickerRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex items-center gap-3 mb-4">
      <label className="text-sm font-medium w-44 shrink-0 text-foreground/80">{label}</label>
      <input aria-label={label}
        type="color"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-10 h-10 rounded cursor-pointer border border-border"
      />
      <Input
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-32 font-mono text-sm"
        maxLength={7}
      />
    </div>
  );
}

// ─── Slug availability check ──────────────────────────────────────────────────

function SlugField({
  value,
  schoolId,
  onChange,
}: {
  value: string;
  schoolId: string;
  onChange: (v: string) => void;
}) {
  const [status, setStatus] = useState<"idle" | "checking" | "available" | "taken">("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The web address is the owner's to change (or an admin they allow).
  const locked = useOwnerPowers(schoolId).locked("web_address");

  const latest = useLatest();
  const checkSlug = useCallback(
    async (slug: string) => {
      const stillWanted = latest(); // "available" of an address since changed says nothing about this one
      if (!slug) { setStatus("idle"); return; }
      setStatus("checking");
      try {
        const res = await apiFetch(`/api/schools/slug-check?slug=${encodeURIComponent(slug)}&exclude=${schoolId}`);
        const data = await res.json();
        if (stillWanted()) setStatus(data.available ? "available" : "taken");
      } catch {
        if (stillWanted()) setStatus("idle");
      }
    },
    [schoolId, latest]
  );

  const handleChange = (v: string) => {
    onChange(v);
    latest();
    setStatus("idle");
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => checkSlug(v), 600);
  };

  return (
    <div>
      <Label htmlFor="adminschoolbranding-url-slug" className="text-sm font-medium text-foreground/80 mb-1 block">{t("admin.branding.urlSlug")}</Label>
      <div className="flex flex-wrap items-center gap-2">
        <div className="text-sm text-muted-foreground whitespace-nowrap">solomonquest.com/</div>
        <div className="relative min-w-[8rem] flex-1">
          <Input id="adminschoolbranding-url-slug"
            value={value}
            onChange={(e) => handleChange(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
            placeholder="my-school"
            disabled={locked}
          />
          <div className="absolute right-2 top-1/2 -translate-y-1/2">
            {status === "checking" && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
            {status === "available" && <span className="text-success text-lg" aria-label={t("admin.branding.slugAvailableLabel")}>✓</span>}
            {status === "taken" && <span className="text-destructive text-lg" aria-label={t("admin.branding.slugTakenLabel")}>✗</span>}
          </div>
        </div>
      </div>
      {status === "available" && <p className="text-xs text-success mt-1">{t("admin.branding.slugAvailable")}</p>}
      {status === "taken" && <p className="text-xs text-destructive mt-1">{t("admin.branding.slugTaken")}</p>}
      {locked && <OwnerOnlyNote className="mt-2" />}
    </div>
  );
}

// ─── Logo Upload ──────────────────────────────────────────────────────────────

function LogoUploadButton({ onUploaded, schoolId }: { onUploaded: (url: string) => void; schoolId?: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !schoolId) return;
    if (file.size > 2 * 1024 * 1024) { toast.error(t("admin.branding.fileTooBig")); return; }
    // The school-assets bucket only accepts these (storage-buckets.sql).
    if (!LOGO_TYPES.includes(file.type)) { toast.error(t("admin.branding.logoType")); return; }

    setUploading(true);
    try {
      // Shrink to 1024px before upload; PNG transparency is kept (WebP).
      const image = await shrinkLogo(file);
      const type = image.type || file.type;
      const ext = EXT_FOR_IMAGE_TYPE[type];
      const path = `school-logos/${schoolId}/logo.${ext}`;
      const { error } = await supabase.storage.from("school-assets").upload(path, image, { upsert: true, contentType: type });
      if (error) throw error;
      const { data: { publicUrl } } = supabase.storage.from("school-assets").getPublicUrl(path);
      onUploaded(publicUrl + `?v=${Date.now()}`);
      toast.success(t("admin.branding.logoUploaded"));
    } catch (err: any) {
      toast.error(err.message ?? t("admin.branding.uploadFailed"));
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <>
      <input ref={inputRef} type="file" accept={LOGO_TYPES.join(",")} className="hidden" onChange={handleFile} />
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={uploading || !schoolId}
        onClick={() => inputRef.current?.click()}
        className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 text-left"
      >
        {uploading ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : null}
        {uploading ? t("admin.branding.uploading") : t("admin.branding.uploadLogo")}
      </Button>
    </>
  );
}

// ─── Preview in app ───────────────────────────────────────────────────────────

const hsl = (c: Hsl) => `hsl(${Math.round(c[0])} ${Math.round(c[1])}% ${Math.round(c[2])}%)`;

function MiniApp({ t: tk, dark, radius, logoUrl, name }: { t: ModeTokens; dark: boolean; radius: string; logoUrl: string; name: string }) {
  const page: Hsl = dark ? [222, 38, 6] : [40, 30, 98];
  const card: Hsl = dark ? [222, 32, 9] : [0, 0, 100];
  const text: Hsl = dark ? [40, 20, 93] : [222, 35, 11];
  const initial = (
    <span className="h-6 w-6 rounded-md flex items-center justify-center text-[11px] font-bold shrink-0"
      style={{ background: hsl(tk.sidebarPrimary), color: hsl(tk.sidebarPrimaryFg) }}>
      {(name || "S")[0].toUpperCase()}
    </span>
  );
  return (
    <div className="flex overflow-hidden border border-border text-[11px]" style={{ borderRadius: radius === "0rem" ? 0 : 10, background: hsl(page) }}
      data-testid={dark ? "preview-dark" : "preview-light"}>
      <div className="w-28 shrink-0 p-2 space-y-1" style={{ background: hsl(tk.sidebar), color: hsl(tk.sidebarFg) }}>
        <div className="flex items-center gap-1.5 pb-2 mb-1 border-b" style={{ borderColor: hsl([tk.sidebar[0], tk.sidebar[1], tk.sidebar[2] + 8]) }}>
          {logoUrl ? (
            <SafeImage src={logoUrl} alt="" className="h-6 w-6 rounded-md bg-white object-contain p-0.5 shrink-0" fallback={initial} />
          ) : initial}
          <span className="truncate font-semibold" style={{ color: hsl(tk.sidebarAccentFg) }}>{name || t("admin.branding.yourSchool")}</span>
        </div>
        <div className="relative flex items-center gap-1.5 px-2 py-1 rounded-md font-semibold"
          style={{ background: hsl(tk.sidebarAccent), color: hsl(tk.sidebarAccentFg) }}>
          <span className="absolute left-0 top-1 bottom-1 w-[3px] rounded-r-full" style={{ background: hsl(tk.sidebarPrimary) }} />
          <BookOpen className="h-3 w-3" style={{ color: hsl(tk.sidebarPrimary) }} /> {t("admin.branding.miniOverview")}
        </div>
        <div className="flex items-center gap-1.5 px-2 py-1 opacity-75"><Clock className="h-3 w-3" /> {t("admin.branding.miniCalendar")}</div>
        <div className="flex items-center gap-1.5 px-2 py-1 opacity-75"><Award className="h-3 w-3" /> {t("admin.branding.miniGrades")}</div>
      </div>
      <div className="flex-1 p-3 space-y-2 min-w-0" style={{ color: hsl(text) }}>
        <p className="font-semibold">{dark ? t("admin.branding.darkMode") : t("admin.branding.lightMode")}</p>
        <div className="p-2 border" style={{ background: hsl(card), borderRadius: radius, borderColor: dark ? "hsl(222 22% 16%)" : "hsl(36 16% 88%)" }}>
          <p className="mb-2">{t("admin.branding.welcomeBack")} <span className="underline font-medium" style={{ color: hsl(tk.primary) }}>{t("admin.branding.viewCourses")}</span></p>
          <div className="flex flex-wrap gap-1.5">
            <span className="px-2.5 py-1 font-medium" style={{ background: hsl(tk.primary), color: hsl(tk.primaryFg), borderRadius: radius }}>{t("admin.branding.primaryButton")}</span>
            <span className="px-2 py-1 font-medium" style={{ background: hsl(tk.gold), color: hsl(tk.goldFg), borderRadius: radius }}>{t("admin.branding.badge")}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function InAppPreview({ primary, accent, radius, logoUrl, name }: {
  primary: string; accent: string; radius: Branding["border_radius"]; logoUrl: string; name: string;
}) {
  const theme = buildSchoolTheme({ primary, accent, radius });
  return (
    <div className="border-t border-border pt-4" data-testid="in-app-preview">
      <h3 className="text-sm font-semibold text-foreground/80 mb-1">{t("admin.branding.previewInApp")}</h3>
      <p className="text-xs text-muted-foreground mb-3">
        {t("admin.branding.previewInAppDesc")}
      </p>
      {!theme ? (
        <p className="text-xs text-destructive">{t("admin.branding.enterPrimary")}</p>
      ) : (
        <>
          <div className="space-y-2">
            <MiniApp t={theme.light} dark={false} radius={theme.radius} logoUrl={logoUrl} name={name} />
            <MiniApp t={theme.dark} dark radius={theme.radius} logoUrl={logoUrl} name={name} />
          </div>
          {theme.warnings.length > 0 && (
            <div role="status" data-testid="contrast-warning" className="mt-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-warning space-y-1">
              <p className="font-semibold">{t("admin.branding.adjusted")}</p>
              {theme.warnings.map((w) => <p key={w}>{w}</p>)}
              <p>
                {t("admin.branding.contrastNow", {
                  light: contrast(theme.light.primary, theme.light.primaryFg).toFixed(1),
                  dark: contrast(theme.dark.primary, theme.dark.primaryFg).toFixed(1),
                  colour: hslHex(theme.light.primary) === primary.toLowerCase() ? t("admin.branding.thisColour") : primary,
                })}
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

interface DnsRecord {
  type: string;
  host: string;
  value: string;
  note: string;
}

type DomainStatus = "unset" | "requested" | "approved" | "verified" | "failed";

function DomainTab({ schoolId }: { schoolId: string }) {
  const [domain, setDomain] = useState("");
  const [status, setStatus] = useState<DomainStatus>("unset");
  const [dnsRecords, setDnsRecords] = useState<DnsRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    if (!schoolId) return;
    setFailed(false);
    apiFetch(`/api/schools/${schoolId}/custom-domain`)
      .then(okJson)
      .then((data) => {
        setDomain(data.domain ?? "");
        setStatus((data.status as DomainStatus) ?? "unset");
        setDnsRecords(data.dnsRecords ?? []);
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [schoolId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSubmitRequest = async () => {
    if (!domain.trim()) {
      toast.error(t("admin.branding.enterDomain"));
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch(`/api/schools/${schoolId}/custom-domain/request`, {
        method: "POST",
        body: JSON.stringify({ domain: domain.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("admin.branding.domainRequestFailed"));
      setStatus("requested");
      toast.success(t("admin.branding.domainRequested"));
    } catch (err: any) {
      toast.error(err.message || t("admin.branding.domainRequestFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleVerify = async () => {
    setVerifying(true);
    try {
      const res = await apiFetch(`/api/schools/${schoolId}/custom-domain/verify`, { method: "POST" });
      const data = await res.json();
      if (!res.ok || !data.verified) throw new Error(data.error || t("admin.branding.verifyFailed"));
      setStatus("verified");
      toast.success(t("admin.branding.domainVerified"));
    } catch (err: any) {
      setStatus("failed");
      toast.error(err.message || t("admin.branding.verifyFailed"));
    } finally {
      setVerifying(false);
    }
  };

  const handleDisconnect = async () => {
    setSaving(true);
    try {
      const res = await apiFetch(`/api/schools/${schoolId}/custom-domain`, { method: "DELETE" });
      if (!res.ok) throw new Error(t("admin.branding.disconnectFailed"));
      setDomain("");
      setStatus("unset");
      setDnsRecords([]);
      toast.success(t("admin.branding.domainDisconnected"));
    } catch (err: any) {
      toast.error(err.message || t("admin.branding.disconnectFailed"));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <LoadingRows rows={2} />;
  }
  if (failed) return <LoadFailed onRetry={load} />;

  const statusBadge = {
    unset: null,
    requested: <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-primary/10 text-primary border border-primary/30">{t("admin.branding.statusRequested")}</span>,
    approved: <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-warning/10 text-warning border border-warning/30">{t("admin.branding.statusApproved")}</span>,
    verified: <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-success/10 text-success border border-success/30">{t("admin.branding.statusVerified")}</span>,
    failed: <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-destructive/10 text-destructive border border-destructive/30">{t("admin.branding.statusFailed")}</span>,
  }[status];

  return (
    <div className="space-y-5">
      <div>
        <Label className="text-sm font-medium text-foreground/80 mb-1 block">{t("admin.branding.yourDomain")}</Label>
        <p className="text-xs text-muted-foreground mb-3">
          <Rich text={t("admin.branding.domainHelp")} tags={{ c: (s) => <code className="bg-muted px-1 rounded font-mono">{s}</code> }} />
        </p>
        <div className="flex items-center gap-2">
          <Input
            aria-label={t("admin.branding.yourDomain")}
            placeholder="school.edu"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            disabled={status === "requested" || status === "verified"}
            className="max-w-xs"
          />
          {statusBadge}
        </div>
      </div>

      {(status === "unset" || status === "failed") && (
        <Button onClick={handleSubmitRequest} disabled={saving}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {t("admin.branding.submitDomain")}
        </Button>
      )}

      {status === "requested" && (
        <div className="rounded-lg border border-primary/30 bg-primary/10 p-4">
          <p className="text-sm text-primary">
            <Rich text={t("admin.branding.requestedInfo", { domain })} tags={{ b: (s) => <strong>{s}</strong> }} />
          </p>
        </div>
      )}

      {(status === "approved" || status === "failed") && dnsRecords.length > 0 && (
        <div className="rounded-lg border border-border bg-muted/50 p-4 space-y-4">
          <p className="text-sm font-medium text-foreground">{t("admin.branding.addDnsRecords")}</p>
          <ol className="text-sm text-muted-foreground space-y-3 list-decimal list-inside">
            <li>
              <Rich text={t("admin.branding.dnsStep1", { domain })} tags={{ b: (s) => <strong>{s}</strong> }} />
            </li>
            <li>{t("admin.branding.dnsStep2")}</li>
            <li>{t("admin.branding.dnsStep3")}</li>
            <li>{t("admin.branding.dnsStep4")}</li>
          </ol>

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="text-left text-muted-foreground border-b border-border">
                  <th className="py-2 pr-4 font-medium">{t("admin.branding.dnsType")}</th>
                  <th className="py-2 pr-4 font-medium">{t("admin.branding.dnsHost")}</th>
                  <th className="py-2 pr-4 font-medium">{t("admin.branding.dnsValue")}</th>
                </tr>
              </thead>
              <tbody>
                {dnsRecords.map((rec, i) => (
                  <tr key={i} className="border-b border-border last:border-0">
                    <td className="py-2 pr-4 font-mono">{rec.type}</td>
                    <td className="py-2 pr-4 font-mono break-all">{rec.host}</td>
                    <td className="py-2 pr-4 font-mono break-all">{rec.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <Button onClick={handleVerify} disabled={verifying} variant="outline">
            {verifying && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("admin.branding.verifyDns")}
          </Button>
        </div>
      )}

      {status === "verified" && (
        <div className="rounded-lg border border-success/30 bg-success/10 p-4 space-y-3">
          <p className="text-sm text-success">
            <Rich text={t("admin.branding.verifiedInfo", { domain })} tags={{ b: (s) => <strong>{s}</strong> }} />
          </p>
          <Button onClick={handleDisconnect} disabled={saving} variant="outline" size="sm">
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("admin.branding.disconnectDomain")}
          </Button>
        </div>
      )}
    </div>
  );
}

export default function AdminSchoolBranding() {
  const { user } = useAuth();
  const schoolId = (user?.schoolId ?? (user as any)?.school_id) || "";

  const [branding, setBranding] = useState<Branding>(defaultBranding);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const queryClient = useQueryClient();
  const [addingSlide, setAddingSlide] = useState(false);
  // The slide whose picture is being chosen ("new": the one being added).
  const [picking, setPicking] = useState<number | "new" | null>(null);
  // Covers this school uploaded that this page knows of: saved, or uploaded just now.
  const uploads = useRef(new Set<string>());
  const [newSlide, setNewSlide] = useState<Omit<HeroSlide, "id">>({
    image_url: "",
    title: "",
    subtitle: "",
    cta_text: t("admin.branding.applyNow"),
    cta_url: "",
    overlay_color: "#000000",
    overlay_opacity: 40,
  });

  // Fetch existing branding on mount
  useEffect(() => {
    if (!schoolId) return;
    apiFetch("/api/schools/my")
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (data) {
          // Prefer branding JSONB if available, otherwise fall back to individual columns
          const b = (data.branding && typeof data.branding === "object" && Object.keys(data.branding as object).length > 0)
            ? data.branding as Record<string, unknown>
            : null;
          for (const sl of ((data.branding as { banner_slides?: HeroSlide[] } | null)?.banner_slides ?? [])) uploads.current.add(sl.image_url);
          setBranding((prev) => ({
            ...prev,
            ...(b ?? {}),
            school_name: (data.name as string) ?? prev.school_name,
            // These five live in real columns, which the server always
            // writes; old saves may have left stale copies in the JSON.
            slug: (data.slug as string) ?? prev.slug,
            logo_url: (data.logo_url as string) ?? (data.logoUrl as string) ?? "",
            tagline: (data.tagline as string) ?? "",
            primary_color: (data.primary_color as string) ?? (data.primaryColor as string) ?? prev.primary_color,
            secondary_color: (data.secondary_color as string) ?? (data.secondaryColor as string) ?? prev.secondary_color,
            accent_color: (b?.accent_color as string) ?? (data.accent_color as string) ?? prev.accent_color,
            heading_font: (b?.heading_font as string) ?? (data.heading_font as string) ?? prev.heading_font,
            heading_text_color: (b?.heading_text_color as string) ?? (data.heading_color as string) ?? prev.heading_text_color,
            body_font: (b?.body_font as string) ?? (data.body_font as string) ?? prev.body_font,
            border_radius: (b?.border_radius as "sharp" | "rounded" | "pill") ?? (data.border_radius as "sharp" | "rounded" | "pill") ?? prev.border_radius,
            banner_slides: (b?.banner_slides as HeroSlide[]) ?? (data.banner_slides as HeroSlide[]) ?? prev.banner_slides,
            stats_visible: (b?.stats_visible as boolean) ?? (data.stats_visible as boolean) ?? prev.stats_visible,
            stats: (b?.stats as StatItem[]) ?? (data.stats as StatItem[]) ?? prev.stats,
            features: (b?.features as FeatureItem[]) ?? (data.features_section as FeatureItem[]) ?? prev.features,
            testimonials: (b?.testimonials as Testimonial[]) ?? (data.testimonials as Testimonial[]) ?? prev.testimonials,
            show_announcement: (b?.show_announcement as boolean) ?? (data.show_announcement as boolean) ?? prev.show_announcement,
            announcement_text: (b?.announcement_text as string) ?? (data.announcement_banner as string) ?? prev.announcement_text,
            announcement_bg_color: (b?.announcement_bg_color as string) ?? (data.announcement_color as string) ?? prev.announcement_bg_color,
            social_facebook: (b?.social_facebook as string) ?? ((data.social_links as Record<string, string>)?.facebook) ?? prev.social_facebook,
            social_twitter: (b?.social_twitter as string) ?? ((data.social_links as Record<string, string>)?.twitter) ?? prev.social_twitter,
            social_instagram: (b?.social_instagram as string) ?? ((data.social_links as Record<string, string>)?.instagram) ?? prev.social_instagram,
            social_linkedin: (b?.social_linkedin as string) ?? ((data.social_links as Record<string, string>)?.linkedin) ?? prev.social_linkedin,
            social_youtube: (b?.social_youtube as string) ?? ((data.social_links as Record<string, string>)?.youtube) ?? prev.social_youtube,
            social_website: (b?.social_website as string) ?? ((data.social_links as Record<string, string>)?.website) ?? prev.social_website,
            custom_css: (b?.custom_css as string) ?? (data.custom_css as string) ?? prev.custom_css,
            hero_settings: { ...prev.hero_settings, ...((b?.hero_settings as Branding["hero_settings"]) ?? {}) },
          }));
        }
      })
      // Saving the defaults over a school we failed to read would wipe its
      // real branding, so block saving until a reload succeeds.
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false));
  }, [schoolId]);

  const update = useCallback(<K extends keyof Branding>(field: K, value: Branding[K]) => {
    setBranding((prev) => ({ ...prev, [field]: value }));
  }, []);

  const handleSave = async () => {
    if (loadError) {
      toast.error(t("admin.branding.loadError"));
      return;
    }
    const problem = brandingProblem(branding, schoolId);
    if (problem) {
      toast.error(problem);
      return;
    }
    // Not the ones uploaded while this save is on its way.
    const known = [...uploads.current];
    setSaving(true);
    try {
      const res = await apiFetch(`/api/schools/${schoolId}/branding`, {
        method: "PUT",
        body: JSON.stringify(branding),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success(t("admin.branding.saved"));
        // Uploaded covers nobody uses any more don't stay in storage.
        const used = branding.banner_slides.map((s) => s.image_url);
        void removeUnusedCovers(schoolId, known, [...used, newSlide.image_url]).then((gone) => gone.forEach((u) => uploads.current.delete(u)));
        used.forEach((u) => uploads.current.add(u));
        // Sidebars and the in-app theme read the school from this query.
        queryClient.invalidateQueries({ queryKey: getGetMySchoolQueryKey() });
      } else {
        toast.error(json?.error ?? t("admin.branding.saveFailed", { status: res.status }));
      }
    } catch {
      toast.error(t("admin.branding.networkError"));
    } finally {
      setSaving(false);
    }
  };

  // ── Cover picture ──
  const pickCover = (url: string) => {
    if (picking === "new") setNewSlide((p) => ({ ...p, image_url: url }));
    else if (picking !== null) {
      const slides = branding.banner_slides.length ? [...branding.banner_slides] : defaultBranding().banner_slides;
      slides[picking] = { ...slides[picking], image_url: url };
      update("banner_slides", slides);
    }
    if (/\/cover-\d+\.\w+$/.test(url)) uploads.current.add(url);
    setPicking(null);
    toast.success(t("admin.branding.coverChosen"));
  };

  // ── Slide helpers ──
  const moveSlide = (idx: number, dir: -1 | 1) => {
    const slides = [...branding.banner_slides];
    const target = idx + dir;
    if (target < 0 || target >= slides.length) return;
    [slides[idx], slides[target]] = [slides[target], slides[idx]];
    update("banner_slides", slides);
  };

  const deleteSlide = (idx: number) => {
    if (branding.banner_slides.length <= 1) {
      toast.error(t("admin.branding.minSlides"));
      return;
    }
    update("banner_slides", branding.banner_slides.filter((_, i) => i !== idx));
  };

  const addSlide = () => {
    if (branding.banner_slides.length >= 6) {
      toast.error(t("admin.branding.maxSlides"));
      return;
    }
    update("banner_slides", [
      ...branding.banner_slides,
      { ...newSlide, id: crypto.randomUUID() },
    ]);
    setNewSlide({ image_url: "", title: "", subtitle: "", cta_text: t("admin.branding.applyNow"), cta_url: "", overlay_color: "#000000", overlay_opacity: 40 });
    setAddingSlide(false);
  };

  // ── Stat helpers ──
  const addStat = () => {
    if (branding.stats.length >= 6) { toast.error(t("admin.branding.maxStats")); return; }
    update("stats", [...branding.stats, { id: crypto.randomUUID(), icon: "Users", label: "", value: "" }]);
  };
  const updateStat = (idx: number, field: keyof StatItem, value: string) => {
    const stats = branding.stats.map((s, i) => i === idx ? { ...s, [field]: value } : s);
    update("stats", stats);
  };
  const deleteStat = (idx: number) => update("stats", branding.stats.filter((_, i) => i !== idx));

  // ── Feature helpers ──
  const addFeature = () => {
    if (branding.features.length >= 6) { toast.error(t("admin.branding.maxFeatures")); return; }
    update("features", [...branding.features, { id: crypto.randomUUID(), icon: "BookOpen", title: "", description: "" }]);
  };
  const updateFeature = (idx: number, field: keyof FeatureItem, value: string) => {
    const features = branding.features.map((f, i) => i === idx ? { ...f, [field]: value } : f);
    update("features", features);
  };
  const deleteFeature = (idx: number) => update("features", branding.features.filter((_, i) => i !== idx));

  // ── Testimonial helpers ──
  const addTestimonial = () => {
    if (branding.testimonials.length >= 4) { toast.error(t("admin.branding.maxTestimonials")); return; }
    update("testimonials", [...branding.testimonials, { id: crypto.randomUUID(), name: "", role: "", quote: "", avatar_url: "" }]);
  };
  const updateTestimonial = (idx: number, field: keyof Testimonial, value: string) => {
    const testimonials = branding.testimonials.map((tm, i) => i === idx ? { ...tm, [field]: value } : tm);
    update("testimonials", testimonials);
  };
  const deleteTestimonial = (idx: number) => update("testimonials", branding.testimonials.filter((_, i) => i !== idx));

  const borderRadiusValue = branding.border_radius === "sharp" ? "0px" : branding.border_radius === "rounded" ? "8px" : "24px";

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
        <span className="ml-3 text-muted-foreground">{t("admin.branding.loading")}</span>
      </div>
    );
  }

  // ── Preview first slide ──
  const firstSlide = branding.banner_slides[0];

  return (
    <div className="flex flex-col md:h-screen">
    <CoverPicker
      open={picking !== null}
      onOpenChange={(v) => !v && setPicking(null)}
      value={picking === "new" ? newSlide.image_url : picking !== null ? branding.banner_slides[picking]?.image_url ?? "" : ""}
      onPick={pickCover}
      schoolId={schoolId}
    />
    {/* The school (and the account), as at the top of every page. */}
    <SchoolTopBar title={t("admin.branding.title")} />
    <main className="flex flex-col md:flex-row md:flex-1 md:min-h-0 md:overflow-hidden bg-muted/50">
      {/* ── LEFT PANEL (60%) ── */}
      <div className="sq-wrap-buttons w-full md:w-[60%] flex flex-col md:h-full border-r border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-border">
          <div className="flex min-w-0 items-center gap-3">
            <Button asChild variant="ghost" size="icon" className="h-8 w-8 shrink-0">
              <Link href="/dashboard/admin" aria-label={t("admin.branding.back")}>
                <ArrowLeft className="h-4 w-4" />
              </Link>
            </Button>
            {/* Long words (Swahili "Utambulisho") at large text wrap instead of running off a phone. */}
            <div className="min-w-0">
              <p className="sq-label text-muted-foreground">{t("nav.groups.school")}</p>
              <h1 className="font-serif text-[1.85rem] font-medium leading-tight tracking-[-0.01em] text-foreground [overflow-wrap:anywhere]">{t("admin.branding.title")}</h1>
              <p className="text-sm text-muted-foreground">{t("admin.branding.subtitle")}</p>
            </div>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">
            {branding.slug && (
              <Button
                variant="outline"
                className="h-auto min-h-9 max-w-full whitespace-normal rounded-full py-1.5 text-left"
                onClick={() => window.open(`/${branding.slug}`, "_blank")}
              >
                <Eye className="w-4 h-4 mr-1" />
                {t("admin.branding.previewLive")}
                <ExternalLink className="w-3 h-3 ml-1" />
              </Button>
            )}
            <Button onClick={handleSave} disabled={saving || loadError} className="rounded-full bg-primary hover:bg-primary/90 text-primary-foreground">
              {saving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
              {saving ? t("admin.branding.savingDots") : t("admin.branding.saveBranding")}
            </Button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          <Tabs defaultValue="identity" className="h-full">
            <div className="px-6 pt-4 border-b border-border sticky top-0 bg-card z-10">
              <TabsList className="flex flex-wrap justify-start gap-1 h-auto bg-muted p-1">
                <TabsTrigger value="identity" className="text-xs">{t("admin.branding.tabIdentity")}</TabsTrigger>
                <TabsTrigger value="hero" className="text-xs">{t("admin.branding.tabHero")}</TabsTrigger>
                <TabsTrigger value="colors" className="text-xs">{t("admin.branding.tabColors")}</TabsTrigger>
                <TabsTrigger value="sections" className="text-xs">{t("admin.branding.tabSections")}</TabsTrigger>
                <TabsTrigger value="announcement" className="text-xs">{t("admin.branding.tabAnnouncement")}</TabsTrigger>
                <TabsTrigger value="social" className="text-xs">{t("admin.branding.tabSocial")}</TabsTrigger>
                <TabsTrigger value="css" className="text-xs">{t("admin.branding.tabCss")}</TabsTrigger>
                <TabsTrigger value="domain" className="text-xs">{t("admin.branding.tabDomain")}</TabsTrigger>
              </TabsList>
            </div>

            <div className="p-4 sm:p-6 space-y-6">
              {loadError && (
                <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                  {t("admin.branding.loadErrorBanner")}
                </div>
              )}

              {/* ── TAB 1: Identity ── */}
              <TabsContent value="identity" className="space-y-6 mt-0">
                <div>
                  <Label className="text-sm font-medium text-foreground/80 mb-2 block">{t("admin.branding.schoolLogo")}</Label>
                  <div className="flex items-center gap-4">
                    <div className="w-24 h-24 border-2 border-dashed border-border rounded-lg flex items-center justify-center bg-muted/50 overflow-hidden shrink-0">
                      <SafeImage
                        src={branding.logo_url || undefined}
                        alt={t("admin.branding.logo")}
                        className="w-full h-full object-contain"
                        fallback={<School className="w-10 h-10 text-muted-foreground/60" />}
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-2">
                      <LogoUploadButton
                        onUploaded={(url) => update("logo_url", url)}
                        schoolId={schoolId}
                      />
                      {branding.logo_url && (
                        <button
                          type="button"
                          onClick={() => update("logo_url", "")}
                          className="py-2 sm:py-0 text-xs text-destructive hover:text-destructive"
                        >
                          {t("admin.branding.removeLogo")}
                        </button>
                      )}
                      <p className="text-xs text-muted-foreground">{t("admin.branding.logoHint")}</p>
                    </div>
                  </div>
                </div>

                <div data-testid="cover-block">
                  <p className="text-sm font-medium text-foreground/80 mb-2">{t("admin.branding.coverTitle")}</p>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                    <div className="flex aspect-[16/7] w-full shrink-0 items-center justify-center overflow-hidden rounded-lg border-2 border-dashed border-border bg-muted/50 sm:w-64">
                      <SafeImage src={sizedImageUrl(firstSlide?.image_url, 512)} alt={t("admin.branding.coverTitle")} className="h-full w-full object-cover" fallback={<ImagePlus className="h-8 w-8 text-muted-foreground/60" aria-hidden="true" />} />
                    </div>
                    <div className="min-w-0 flex-1 space-y-2">
                      <Button type="button" size="sm" variant="outline" className="max-sm:min-h-10" onClick={() => setPicking(0)} data-testid="cover-choose">
                        <ImagePlus className="mr-1.5 h-4 w-4" aria-hidden="true" />{t("admin.branding.coverChoose")}
                      </Button>
                      <p className="text-xs text-muted-foreground">{t("admin.branding.coverHint")}</p>
                    </div>
                  </div>
                </div>

                <div>
                  <Label className="text-sm font-medium text-foreground/80 mb-1 block">{t("admin.branding.schoolName")}</Label>
                  <div className="px-3 py-2 bg-muted/50 border border-border rounded-md text-foreground/80 text-sm">
                    {branding.school_name || "—"}
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">{t("admin.branding.schoolNameHint")}</p>
                </div>

                <div>
                  <Label htmlFor="adminschoolbranding-tagline" className="text-sm font-medium text-foreground/80 mb-1 block">{t("admin.branding.tagline")}</Label>
                  <Input id="adminschoolbranding-tagline"
                    placeholder={t("admin.branding.taglinePlaceholder")}
                    value={branding.tagline}
                    onChange={(e) => update("tagline", e.target.value)}
                  />
                </div>

                <SlugField
                  value={branding.slug}
                  schoolId={schoolId}
                  onChange={(v) => update("slug", v)}
                />
              </TabsContent>

              {/* ── TAB 2: Hero Banner ── */}
              <TabsContent value="hero" className="space-y-6 mt-0">
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <Label className="text-sm font-semibold text-foreground/80">{t("admin.branding.slides", { count: branding.banner_slides.length })}</Label>
                    {branding.banner_slides.length < 6 && (
                      <Button size="sm" variant="outline" onClick={() => setAddingSlide((v) => !v)}>
                        <Plus className="w-4 h-4 mr-1" /> {t("admin.branding.addSlide")}
                      </Button>
                    )}
                  </div>

                  <div className="space-y-2">
                    {branding.banner_slides.map((slide, idx) => (
                      <div key={slide.id} className="flex items-center gap-3 p-3 border border-border rounded-lg bg-muted/50">
                        <button
                          type="button"
                          onClick={() => setPicking(idx)}
                          aria-label={t("admin.branding.coverChangeSlide", { n: idx + 1 })}
                          title={t("admin.branding.coverChangeSlide", { n: idx + 1 })}
                          data-testid={`slide-picture-${idx}`}
                          className="h-12 w-16 rounded overflow-hidden bg-muted shrink-0 ring-offset-2 hover:ring-2 hover:ring-primary focus-visible:ring-2 focus-visible:ring-primary"
                        >
                          <SafeImage
                            src={slide.image_url || undefined}
                            alt=""
                            loading="lazy"
                            className="w-full h-full object-cover"
                            fallback={<div className="w-full h-full flex items-center justify-center text-muted-foreground"><ImagePlus className="h-4 w-4" aria-hidden="true" /></div>}
                          />
                        </button>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-foreground truncate">{slide.title || t("admin.branding.untitledSlide")}</p>
                          <p className="text-xs text-muted-foreground truncate">{slide.subtitle}</p>
                        </div>
                        <div className="flex items-center gap-1">
                          <button aria-label={t("admin.branding.moveUp")} onClick={() => moveSlide(idx, -1)} disabled={idx === 0} className="p-1 text-muted-foreground hover:text-foreground disabled:opacity-30">
                            <ChevronUp className="w-4 h-4" />
                          </button>
                          <button aria-label={t("admin.branding.moveDown")} onClick={() => moveSlide(idx, 1)} disabled={idx === branding.banner_slides.length - 1} className="p-1 text-muted-foreground hover:text-foreground disabled:opacity-30">
                            <ChevronDown className="w-4 h-4" />
                          </button>
                          <button aria-label={t("common.delete")} onClick={() => deleteSlide(idx)} className="p-1 text-destructive hover:text-destructive">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* How the school's card on the SolomonQuest home page will look: it shows the
                      first slide's picture as a wide strip (about 560 × 128 on a computer, 350 × 112 on a
                      phone), cropped to the middle, with the logo over its bottom-left corner. */}
                  {(() => {
                    const shown = (u?: string) => isLibraryCover(u) || /^https:\/\//i.test(u ?? "");
                    const img = branding.banner_slides.find((sl) => shown(sl.image_url))?.image_url
                      || (addingSlide && shown(newSlide.image_url) ? newSlide.image_url : "");
                    const color = /^#[0-9a-f]{6}$/i.test(branding.primary_color ?? "") ? branding.primary_color : "#141d33";
                    return (
                      <div className="mt-4 rounded-lg border border-border p-3" data-testid="home-card-preview">
                        <p className="text-sm font-semibold text-foreground/80">{t("admin.branding.homeCardTitle")}</p>
                        <p className="mb-3 text-xs text-muted-foreground">{t("admin.branding.homeCardHint")}</p>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[350px_1fr] sm:items-start">
                          <div className="w-full max-w-[350px] overflow-hidden rounded-xl border border-border bg-card">
                            <div className="relative h-28 overflow-hidden" style={{ background: `linear-gradient(135deg, ${color}, ${color}cc)` }}>
                              {img && <SafeImage src={sizedImageUrl(img, 720)} alt="" className="h-full w-full object-cover opacity-80" />}
                            </div>
                            <div className="flex items-start gap-3 p-4">
                              {branding.logo_url ? (
                                <SafeImage src={sizedImageUrl(branding.logo_url, 128)} alt="" className="-mt-11 h-14 w-14 shrink-0 rounded-xl border-4 border-card bg-white object-contain p-1" />
                              ) : (
                                <span className="-mt-11 h-14 w-14 shrink-0 rounded-xl border-4 border-card" style={{ background: color }} />
                              )}
                              <p className="min-w-0 truncate font-serif text-base font-semibold text-foreground">{branding.school_name || "—"}</p>
                            </div>
                          </div>
                          {!img && <p className="text-xs text-muted-foreground">{t("admin.branding.homeCardEmpty")}</p>}
                        </div>
                      </div>
                    );
                  })()}

                  {addingSlide && (
                    <div className="mt-4 p-4 border border-primary/30 rounded-lg bg-primary/10 space-y-3">
                      <h3 className="text-sm font-semibold text-primary">{t("admin.branding.newSlide")}</h3>
                      <div>
                        <Label htmlFor="adminschoolbranding-image-url" className="text-xs text-muted-foreground mb-1 block">{t("admin.branding.imageUrl")}</Label>
                        <Input id="adminschoolbranding-image-url"
                          placeholder="https://example.com/hero.jpg"
                          value={newSlide.image_url}
                          onChange={(e) => setNewSlide((p) => ({ ...p, image_url: e.target.value }))}
                          aria-describedby="adminschoolbranding-image-hint"
                        />
                        <p id="adminschoolbranding-image-hint" className="mt-1 text-xs text-muted-foreground" data-testid="cover-size-hint">
                          {t("admin.branding.slideImageHint")}
                        </p>
                        <Button type="button" size="sm" variant="outline" className="mt-2 max-sm:min-h-10" onClick={() => setPicking("new")} data-testid="new-slide-picture">
                          <ImagePlus className="mr-1.5 h-4 w-4" aria-hidden="true" />{t("admin.branding.coverChoose")}
                        </Button>
                        {newSlide.image_url && (
                          <SafeImage src={newSlide.image_url} alt="" className="mt-2 h-20 rounded object-cover w-full" />
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label htmlFor="adminschoolbranding-title" className="text-xs text-muted-foreground mb-1 block">{t("admin.branding.slideTitle")}</Label>
                          <Input id="adminschoolbranding-title"
                            placeholder={t("admin.branding.slideTitlePlaceholder")}
                            value={newSlide.title}
                            onChange={(e) => setNewSlide((p) => ({ ...p, title: e.target.value }))}
                          />
                        </div>
                        <div>
                          <Label htmlFor="adminschoolbranding-subtitle" className="text-xs text-muted-foreground mb-1 block">{t("admin.branding.slideSubtitle")}</Label>
                          <Input id="adminschoolbranding-subtitle"
                            placeholder={t("admin.branding.defaultSlideSubtitle")}
                            value={newSlide.subtitle}
                            onChange={(e) => setNewSlide((p) => ({ ...p, subtitle: e.target.value }))}
                          />
                        </div>
                        <div>
                          <Label htmlFor="adminschoolbranding-cta-button-text" className="text-xs text-muted-foreground mb-1 block">{t("admin.branding.ctaText")}</Label>
                          <Input id="adminschoolbranding-cta-button-text"
                            placeholder={t("admin.branding.applyNow")}
                            value={newSlide.cta_text}
                            onChange={(e) => setNewSlide((p) => ({ ...p, cta_text: e.target.value }))}
                          />
                        </div>
                        <div>
                          <Label htmlFor="adminschoolbranding-cta-url" className="text-xs text-muted-foreground mb-1 block">{t("admin.branding.ctaUrl")}</Label>
                          <Input id="adminschoolbranding-cta-url"
                            placeholder="/schools/springfield/apply"
                            value={newSlide.cta_url}
                            onChange={(e) => setNewSlide((p) => ({ ...p, cta_url: e.target.value }))}
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-4">
                        <div>
                          <Label htmlFor="adminschoolbranding-overlay-color" className="text-xs text-muted-foreground mb-1 block">{t("admin.branding.overlayColor")}</Label>
                          <input id="adminschoolbranding-overlay-color"
                            type="color"
                            value={newSlide.overlay_color}
                            onChange={(e) => setNewSlide((p) => ({ ...p, overlay_color: e.target.value }))}
                            className="w-10 h-10 rounded border border-border cursor-pointer"
                          />
                        </div>
                        <div className="flex-1">
                          <Label htmlFor="adminschoolbranding-overlay-opacity" className="text-xs text-muted-foreground mb-1 block">{t("admin.branding.overlayOpacity", { value: newSlide.overlay_opacity })}</Label>
                          <input id="adminschoolbranding-overlay-opacity"
                            type="range"
                            min={0}
                            max={80}
                            value={newSlide.overlay_opacity}
                            onChange={(e) => setNewSlide((p) => ({ ...p, overlay_opacity: Number(e.target.value) }))}
                            className="w-full"
                          />
                        </div>
                      </div>
                      <div className="flex gap-2 justify-end">
                        <Button size="sm" variant="outline" onClick={() => setAddingSlide(false)}>{t("common.cancel")}</Button>
                        <Button size="sm" onClick={addSlide} className="bg-primary hover:bg-primary/90 text-primary-foreground">{t("admin.branding.addSlide")}</Button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="border-t border-border pt-4 space-y-4">
                  <div>
                    <Label htmlFor="adminschoolbranding-hero-animation" className="text-sm font-medium text-foreground/80 mb-1 block">{t("admin.branding.heroAnimation")}</Label>
                    <select id="adminschoolbranding-hero-animation"
                      value={branding.hero_settings.animation}
                      onChange={(e) => update("hero_settings", { ...branding.hero_settings, animation: e.target.value as "fade" | "slide" | "zoom" | "none" })}
                      className="w-full border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
                    >
                      <option value="fade">{t("admin.branding.animFade")}</option>
                      <option value="slide">{t("admin.branding.animSlide")}</option>
                      <option value="zoom">{t("admin.branding.animZoom")}</option>
                      <option value="none">{t("admin.branding.animNone")}</option>
                    </select>
                  </div>

                  <div className="flex items-center gap-4">
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={branding.hero_settings.auto_advance}
                        onCheckedChange={(v) => update("hero_settings", { ...branding.hero_settings, auto_advance: v })}
                        aria-label={t("admin.branding.autoAdvance")}
                      />
                      <Label className="text-sm text-foreground/80">{t("admin.branding.autoAdvance")}</Label>
                    </div>
                    {branding.hero_settings.auto_advance && (
                      <div className="flex items-center gap-2">
                        <Label htmlFor="adminschoolbranding-interval" className="text-sm text-muted-foreground whitespace-nowrap">{t("admin.branding.interval")}</Label>
                        <select id="adminschoolbranding-interval"
                          value={branding.hero_settings.interval_seconds}
                          onChange={(e) => update("hero_settings", { ...branding.hero_settings, interval_seconds: Number(e.target.value) })}
                          className="border border-border rounded-md px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
                        >
                          {INTERVAL_OPTIONS.map((s) => (
                            <option key={s} value={s}>{t("admin.branding.seconds", { count: s })}</option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                </div>
              </TabsContent>

              {/* ── TAB 3: Colors & Fonts ── */}
              <TabsContent value="colors" className="space-y-6 mt-0">
                <div>
                  <h3 className="text-sm font-semibold text-foreground/80 mb-3">{t("admin.branding.brandColors")}</h3>
                  <ColorPickerRow label={t("admin.branding.primaryColor")} value={branding.primary_color} onChange={(v) => update("primary_color", v)} />
                  <ColorPickerRow label={t("admin.branding.secondaryColor")} value={branding.secondary_color} onChange={(v) => update("secondary_color", v)} />
                  <ColorPickerRow label={t("admin.branding.accentColor")} value={branding.accent_color} onChange={(v) => update("accent_color", v)} />
                  <ColorPickerRow label={t("admin.branding.headingTextColor")} value={branding.heading_text_color} onChange={(v) => update("heading_text_color", v)} />
                </div>

                <InAppPreview
                  primary={branding.primary_color}
                  accent={branding.accent_color}
                  radius={branding.border_radius}
                  logoUrl={branding.logo_url}
                  name={branding.school_name}
                />

                <div className="border-t border-border pt-4">
                  <h3 className="text-sm font-semibold text-foreground/80 mb-3">{t("admin.branding.typography")}</h3>
                  <p className="text-xs text-muted-foreground mb-3">{t("admin.branding.typographyHint")}</p>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <Label htmlFor="adminschoolbranding-heading-font" className="text-sm text-muted-foreground mb-1 block">{t("admin.branding.headingFont")}</Label>
                      <select id="adminschoolbranding-heading-font"
                        value={branding.heading_font}
                        onChange={(e) => update("heading_font", e.target.value)}
                        className="w-full border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
                      >
                        {HEADING_FONTS.map((f) => (
                          <option key={f} value={f} style={{ fontFamily: f }}>{f}</option>
                        ))}
                      </select>
                      <p className="text-xs text-muted-foreground mt-1" style={{ fontFamily: branding.heading_font }}>{t("admin.branding.previewFont", { font: branding.heading_font })}</p>
                    </div>
                    <div>
                      <Label htmlFor="adminschoolbranding-body-font" className="text-sm text-muted-foreground mb-1 block">{t("admin.branding.bodyFont")}</Label>
                      <select id="adminschoolbranding-body-font"
                        value={branding.body_font}
                        onChange={(e) => update("body_font", e.target.value)}
                        className="w-full border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
                      >
                        {BODY_FONTS.map((f) => (
                          <option key={f} value={f} style={{ fontFamily: f }}>{f}</option>
                        ))}
                      </select>
                      <p className="text-xs text-muted-foreground mt-1" style={{ fontFamily: branding.body_font }}>{t("admin.branding.previewFont", { font: branding.body_font })}</p>
                    </div>
                  </div>
                </div>

                <div className="border-t border-border pt-4">
                  <h3 className="text-sm font-semibold text-foreground/80 mb-3">{t("admin.branding.borderRadius")}</h3>
                  <div className="flex gap-3">
                    {BORDER_RADIUS_OPTIONS.map((opt) => (
                      <button aria-pressed={branding.border_radius === opt.value}
                        key={opt.value}
                        onClick={() => update("border_radius", opt.value)}
                        className={`flex-1 flex flex-col items-center gap-2 p-3 border-2 rounded-lg transition-all ${
                          branding.border_radius === opt.value
                            ? "border-primary bg-primary/10"
                            : "border-border bg-card hover:border-input"
                        }`}
                      >
                        <div
                          className="w-12 h-8 bg-primary flex items-center justify-center text-primary-foreground text-xs font-medium"
                          style={{ borderRadius: opt.px }}
                        >
                          {t("admin.branding.btn")}
                        </div>
                        <div className="text-center">
                          <p className="text-xs font-semibold text-foreground/80">{t(opt.label)}</p>
                          <p className="text-xs text-muted-foreground">{t(opt.desc)}</p>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </TabsContent>

              {/* ── TAB 4: Sections ── */}
              <TabsContent value="sections" className="space-y-6 mt-0">
                {/* Stats */}
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-3">
                      <Switch
                        checked={branding.stats_visible}
                        onCheckedChange={(v) => update("stats_visible", v)}
                        aria-label={t("admin.branding.statsSection")}
                      />
                      <Label className="text-sm font-semibold text-foreground/80">{t("admin.branding.statsSection")}</Label>
                    </div>
                    {branding.stats.length < 6 && (
                      <Button size="sm" variant="outline" onClick={addStat}>
                        <Plus className="w-4 h-4 mr-1" /> {t("admin.branding.addStat")}
                      </Button>
                    )}
                  </div>
                  <div className="space-y-2">
                    {branding.stats.map((stat, idx) => (
                      <div key={stat.id} className="flex items-center gap-2 p-2 border border-border rounded-lg">
                        <select
                          value={stat.icon}
                          onChange={(e) => updateStat(idx, "icon", e.target.value)}
                          aria-label={t("admin.branding.statIcon")}
                          className="border border-border rounded px-2 py-1 text-xs w-28 focus:outline-none focus:ring-1 focus:ring-primary/30"
                        >
                          {STAT_ICONS.map((i) => <option key={i} value={i}>{i}</option>)}
                        </select>
                        <Input
                          placeholder={t("admin.branding.statLabel")}
                          value={stat.label}
                          onChange={(e) => updateStat(idx, "label", e.target.value)}
                          className="text-xs"
                        />
                        <Input
                          placeholder={t("admin.branding.statValue")}
                          value={stat.value}
                          onChange={(e) => updateStat(idx, "value", e.target.value)}
                          className="text-xs w-24"
                        />
                        <button onClick={() => deleteStat(idx)} aria-label={t("admin.branding.removeStat")} className="text-destructive hover:text-destructive">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Features */}
                <div className="border-t border-border pt-4">
                  <div className="flex items-center justify-between mb-3">
                    <Label className="text-sm font-semibold text-foreground/80">{t("admin.branding.featuresSection")}</Label>
                    {branding.features.length < 6 && (
                      <Button size="sm" variant="outline" onClick={addFeature}>
                        <Plus className="w-4 h-4 mr-1" /> {t("admin.branding.addFeature")}
                      </Button>
                    )}
                  </div>
                  <div className="space-y-3">
                    {branding.features.map((feat, idx) => (
                      <div key={feat.id} className="p-3 border border-border rounded-lg space-y-2">
                        <div className="flex items-center gap-2">
                          <select
                            value={feat.icon}
                            onChange={(e) => updateFeature(idx, "icon", e.target.value)}
                            aria-label={t("admin.branding.statIcon")}
                            className="border border-border rounded px-2 py-1 text-xs w-28 focus:outline-none focus:ring-1 focus:ring-primary/30"
                          >
                            {FEATURE_ICONS.map((i) => <option key={i} value={i}>{i}</option>)}
                          </select>
                          <Input
                            placeholder={t("admin.branding.featureTitle")}
                            value={feat.title}
                            onChange={(e) => updateFeature(idx, "title", e.target.value)}
                            className="text-xs"
                          />
                          <button onClick={() => deleteFeature(idx)} aria-label={t("admin.branding.removeFeature")} className="text-destructive hover:text-destructive shrink-0">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                        <Textarea
                          placeholder={t("admin.branding.featureDescription")}
                          value={feat.description}
                          onChange={(e) => updateFeature(idx, "description", e.target.value)}
                          rows={2}
                          className="text-xs"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                {/* Testimonials */}
                <div className="border-t border-border pt-4">
                  <div className="flex items-center justify-between mb-3">
                    <Label className="text-sm font-semibold text-foreground/80">{t("admin.branding.testimonialsSection")}</Label>
                    {branding.testimonials.length < 4 && (
                      <Button size="sm" variant="outline" onClick={addTestimonial}>
                        <Plus className="w-4 h-4 mr-1" /> {t("admin.branding.addTestimonial")}
                      </Button>
                    )}
                  </div>
                  <div className="space-y-3">
                    {branding.testimonials.map((tm, idx) => (
                      <div key={tm.id} className="p-3 border border-border rounded-lg space-y-2">
                        <div className="flex items-center gap-2">
                          <Input
                            placeholder={t("admin.branding.name")}
                            value={tm.name}
                            onChange={(e) => updateTestimonial(idx, "name", e.target.value)}
                            className="text-xs"
                          />
                          <Input
                            placeholder={t("admin.branding.rolePlaceholder")}
                            value={tm.role}
                            onChange={(e) => updateTestimonial(idx, "role", e.target.value)}
                            className="text-xs"
                          />
                          <button onClick={() => deleteTestimonial(idx)} aria-label={t("admin.branding.removeTestimonial")} className="text-destructive hover:text-destructive shrink-0">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                        <Textarea
                          placeholder={t("admin.branding.quotePlaceholder")}
                          value={tm.quote}
                          onChange={(e) => updateTestimonial(idx, "quote", e.target.value)}
                          rows={2}
                          className="text-xs"
                        />
                        <Input
                          placeholder={t("admin.branding.avatarPlaceholder")}
                          value={tm.avatar_url}
                          onChange={(e) => updateTestimonial(idx, "avatar_url", e.target.value)}
                          className="text-xs"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </TabsContent>

              {/* ── TAB 5: Announcement ── */}
              <TabsContent value="announcement" className="space-y-4 mt-0">
                <div className="flex items-center gap-3">
                  <Switch
                    checked={branding.show_announcement}
                    onCheckedChange={(v) => update("show_announcement", v)}
                    aria-label={t("admin.branding.showAnnouncement")}
                  />
                  <Label className="text-sm font-medium text-foreground/80">{t("admin.branding.showAnnouncement")}</Label>
                </div>

                {branding.show_announcement && (
                  <div className="space-y-4 p-4 border border-border rounded-lg bg-muted/50">
                    <div>
                      <Label className="text-sm text-muted-foreground mb-1 block">
                        {t("admin.branding.bannerText", { count: branding.announcement_text.length })}
                      </Label>
                      <Textarea aria-label={t("admin.branding.bannerText", { count: branding.announcement_text.length })}
                        placeholder={t("admin.branding.bannerPlaceholder")}
                        value={branding.announcement_text}
                        onChange={(e) => update("announcement_text", e.target.value.slice(0, 200))}
                        rows={3}
                      />
                    </div>
                    <ColorPickerRow
                      label={t("admin.branding.backgroundColor")}
                      value={branding.announcement_bg_color}
                      onChange={(v) => update("announcement_bg_color", v)}
                    />
                    <div>
                      <Label className="text-sm text-muted-foreground mb-2 block">{t("admin.branding.preview")}</Label>
                      <div
                        className="px-4 py-2 text-white text-sm rounded-md text-center"
                        style={{ backgroundColor: branding.announcement_bg_color }}
                      >
                        {branding.announcement_text || t("admin.branding.announcementPlaceholder")}
                      </div>
                    </div>
                  </div>
                )}
              </TabsContent>

              {/* ── TAB 6: Social & Links ── */}
              <TabsContent value="social" className="space-y-4 mt-0">
                {[
                  { key: "social_website", label: t("admin.branding.websiteUrl"), icon: <Globe className="w-4 h-4" />, placeholder: "https://yourschool.edu" },
                  { key: "social_facebook", label: t("admin.branding.facebookUrl"), icon: <Facebook className="w-4 h-4" />, placeholder: "https://facebook.com/yourschool" },
                  { key: "social_twitter", label: t("admin.branding.twitterUrl"), icon: <Twitter className="w-4 h-4" />, placeholder: "https://twitter.com/yourschool" },
                  { key: "social_instagram", label: t("admin.branding.instagramUrl"), icon: <Instagram className="w-4 h-4" />, placeholder: "https://instagram.com/yourschool" },
                  { key: "social_linkedin", label: t("admin.branding.linkedinUrl"), icon: <Linkedin className="w-4 h-4" />, placeholder: "https://linkedin.com/school/yourschool" },
                  { key: "social_youtube", label: t("admin.branding.youtubeUrl"), icon: <Youtube className="w-4 h-4" />, placeholder: "https://youtube.com/@yourschool" },
                ].map(({ key, label, icon, placeholder }) => (
                  <div key={key} className="flex items-center gap-3">
                    <div className="w-8 h-8 flex items-center justify-center text-muted-foreground shrink-0">{icon}</div>
                    <div className="flex-1">
                      <Label className="text-xs text-muted-foreground mb-1 block">{label}</Label>
                      <Input
                        aria-label={label}
                        placeholder={placeholder}
                        value={branding[key as keyof Branding] as string}
                        onChange={(e) => update(key as keyof Branding, e.target.value as never)}
                      />
                    </div>
                  </div>
                ))}
              </TabsContent>

              {/* ── TAB 7: Custom CSS ── */}
              <TabsContent value="css" className="space-y-4 mt-0">
                <div>
                  <Label className="text-sm font-medium text-foreground/80 mb-1 block">{t("admin.branding.customCss")}</Label>
                  <div className="flex items-start gap-2 mb-3 p-3 bg-warning/10 border border-warning/30 rounded-lg">
                    <span className="text-warning text-base leading-none mt-0.5">⚠️</span>
                    <p className="text-xs text-warning font-medium">
                      <Rich text={t("admin.branding.devOnly")} tags={{ b: (s) => <strong>{s}</strong> }} />
                    </p>
                  </div>
                  <p className="text-xs text-muted-foreground mb-2">
                    <Rich
                      text={t("admin.branding.cssHint", { example: ":root { --custom-bg: #fff; }" })}
                      tags={{ c: (s) => <code className="bg-muted px-1 rounded text-xs font-mono">{s}</code> }}
                    />
                  </p>
                  <Textarea
                    value={branding.custom_css}
                    onChange={(e) => update("custom_css", e.target.value)}
                    aria-label={t("admin.branding.customCss")}
                    rows={16}
                    placeholder={`:root {\n  --primary: #4f46e5;\n  --custom-bg: #ffffff;\n}\n\n.school-header {\n  /* custom styles */\n}`}
                    className="font-mono text-sm text-gray-800 bg-gray-900 text-green-400 border-gray-700 resize-y"
                    style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
                  />
                </div>
              </TabsContent>

              <TabsContent value="domain" className="space-y-4 mt-0">
                <OwnerPowerGate power="web_address" schoolId={schoolId}><DomainTab schoolId={schoolId} /></OwnerPowerGate>
              </TabsContent>

            </div>
          </Tabs>
        </div>
      </div>

      {/* ── RIGHT PANEL (40%): Live Preview ── */}
      <div className="w-full md:w-[40%] flex flex-col h-[80vh] md:h-full bg-gray-100 overflow-hidden">
        <div className="px-4 py-3 bg-white border-b border-gray-200 flex items-center gap-2">
          <div className="flex gap-1.5">
            <div className="w-3 h-3 rounded-full bg-red-400" />
            <div className="w-3 h-3 rounded-full bg-yellow-400" />
            <div className="w-3 h-3 rounded-full bg-green-400" />
          </div>
          <div className="min-w-0 flex-1 truncate bg-gray-100 rounded px-3 py-1 text-xs text-gray-500 font-mono ml-2">
            solomonquest.com/{branding.slug || t("admin.branding.yourSchoolSlug")}
          </div>
        </div>

        <div
          className="flex-1 overflow-y-auto"
          style={{
            fontFamily: branding.body_font || "Inter",
          }}
        >
          {/* Announcement bar */}
          {branding.show_announcement && branding.announcement_text && (
            <div
              className="px-4 py-2 text-white text-xs text-center"
              style={{ backgroundColor: branding.announcement_bg_color }}
            >
              {branding.announcement_text}
            </div>
          )}

          {/* Mini nav */}
          <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1" style={{ backgroundColor: branding.primary_color }}>
            <div className="flex min-w-0 items-center gap-2">
              <SafeImage
                src={branding.logo_url || undefined}
                alt={t("admin.branding.logo")}
                className="w-7 h-7 object-contain rounded"
                fallback={<School className="w-6 h-6 text-white" />}
              />
              <span className="text-white text-sm font-bold" style={{ fontFamily: branding.heading_font }}>
                {branding.school_name || t("admin.branding.schoolNamePreview")}
              </span>
            </div>
            <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-white text-xs opacity-80">
              <span>{t("admin.branding.navAbout")}</span>
              <span>{t("admin.branding.navCourses")}</span>
              <span>{t("admin.branding.navContact")}</span>
            </div>
          </div>

          {/* Hero section */}
          <div
            className="relative h-48 flex items-center justify-center text-white overflow-hidden"
            style={{
              backgroundImage: firstSlide?.image_url ? `url(${sizedImageUrl(firstSlide.image_url, 480)})` : undefined,
              backgroundColor: firstSlide?.image_url ? undefined : branding.primary_color,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }}
          >
            {firstSlide?.image_url && (
              <div
                className="absolute inset-0"
                style={{
                  backgroundColor: firstSlide.overlay_color,
                  opacity: firstSlide.overlay_opacity / 100,
                }}
              />
            )}
            <div className="relative z-10 text-center px-4">
              <div
                className="text-lg font-bold mb-1 drop-shadow"
                style={{ fontFamily: branding.heading_font, color: "white" }}
              >
                {firstSlide?.title || t("admin.branding.defaultSlideTitle")}
              </div>
              <p className="text-xs mb-3 opacity-90">{firstSlide?.subtitle}</p>
              {firstSlide?.cta_text && (
                <button
                  className="px-4 py-1.5 text-white text-xs font-semibold"
                  style={{
                    backgroundColor: branding.accent_color,
                    borderRadius: borderRadiusValue,
                  }}
                >
                  {firstSlide.cta_text}
                </button>
              )}
              <div className="mt-2">
                <span className="text-xs opacity-60 bg-black/30 px-2 py-0.5 rounded">
                  {t("admin.branding.animationLabel", { animation: t(`admin.branding.anim_${branding.hero_settings.animation}`) })}
                  {branding.hero_settings.auto_advance ? t("admin.branding.autoSeconds", { count: branding.hero_settings.interval_seconds }) : ""}
                </span>
              </div>
            </div>
          </div>

          {/* Tagline band */}
          {branding.tagline && (
            <div
              className="py-3 text-center text-xs font-medium text-white"
              style={{ backgroundColor: branding.secondary_color }}
            >
              {branding.tagline}
            </div>
          )}

          {/* Stats row */}
          {branding.stats_visible && branding.stats.length > 0 && (
            <div className="px-4 py-4 bg-white">
              <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(branding.stats.length, 3)}, 1fr)` }}>
                {branding.stats.map((stat) => (
                  <div key={stat.id} className="flex flex-col items-center gap-1 p-2 rounded-lg bg-gray-50">
                    <div style={{ color: branding.primary_color }}>
                      <IconDisplay name={stat.icon} className="w-4 h-4" />
                    </div>
                    <span className="text-sm font-bold" style={{ color: branding.primary_color, fontFamily: branding.heading_font }}>
                      {stat.value}
                    </span>
                    <span className="text-xs text-gray-500">{stat.label}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Features grid */}
          {branding.features.length > 0 && (
            <div className="px-4 py-4 bg-gray-50">
              <h2 className="text-sm font-bold mb-3" style={{ color: branding.heading_text_color, fontFamily: branding.heading_font }}>
                {t("admin.branding.features")}
              </h2>
              <div className="grid grid-cols-2 gap-2">
                {branding.features.map((feat) => (
                  <div
                    key={feat.id}
                    className="p-3 bg-white rounded-lg shadow-sm border border-gray-100"
                    style={{ borderRadius: borderRadiusValue }}
                  >
                    <div className="mb-1" style={{ color: branding.primary_color }}>
                      <IconDisplay name={feat.icon} className="w-4 h-4" />
                    </div>
                    <p className="text-xs font-semibold text-gray-800 mb-0.5" style={{ fontFamily: branding.heading_font }}>
                      {feat.title || t("admin.branding.featureTitlePreview")}
                    </p>
                    <p className="text-xs text-gray-500 leading-relaxed line-clamp-2">{feat.description}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Testimonials */}
          {branding.testimonials.length > 0 && (
            <div className="px-4 py-4 bg-white">
              <h2 className="text-sm font-bold mb-3" style={{ color: branding.heading_text_color, fontFamily: branding.heading_font }}>
                {t("admin.branding.testimonials")}
              </h2>
              <div className="space-y-2">
                {branding.testimonials.map((tm) => (
                  <div key={tm.id} className="p-3 rounded-lg border border-gray-100 bg-gray-50" style={{ borderRadius: borderRadiusValue }}>
                    <p className="text-xs text-gray-600 italic mb-2">"{tm.quote || t("admin.branding.testimonialQuotePreview")}"</p>
                    <div className="flex items-center gap-2">
                      <div
                        className="w-6 h-6 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
                        style={{ backgroundColor: branding.primary_color }}
                      >
                        <SafeImage
                          src={tm.avatar_url || undefined}
                          alt=""
                          className="w-full h-full object-cover rounded-full"
                          fallback={tm.name?.[0] || "?"}
                        />
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-gray-800">{tm.name || t("admin.branding.name")}</p>
                        <p className="text-xs text-gray-400">{tm.role}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Footer */}
          <div className="px-4 py-4" style={{ backgroundColor: branding.primary_color }}>
            <div className="flex items-center justify-center gap-3 mb-2">
              {branding.social_website && (
                <Globe className="w-4 h-4 text-white opacity-80" />
              )}
              {branding.social_facebook && (
                <Facebook className="w-4 h-4 text-white opacity-80" />
              )}
              {branding.social_twitter && (
                <Twitter className="w-4 h-4 text-white opacity-80" />
              )}
              {branding.social_instagram && (
                <Instagram className="w-4 h-4 text-white opacity-80" />
              )}
              {branding.social_linkedin && (
                <Linkedin className="w-4 h-4 text-white opacity-80" />
              )}
              {branding.social_youtube && (
                <Youtube className="w-4 h-4 text-white opacity-80" />
              )}
            </div>
            <p className="text-center text-xs text-white opacity-60">
              {t("admin.branding.poweredBy", { school: branding.school_name || t("admin.branding.schoolNamePreview") })}
            </p>
          </div>
        </div>
      </div>
    </main>
    </div>
  );
}
