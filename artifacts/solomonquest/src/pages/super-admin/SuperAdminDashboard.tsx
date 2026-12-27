import { OwedList, type Owed } from "@/components/deletion/OwedList";
import { SchoolBeforeDeletion } from "@/components/deletion/SchoolBeforeDeletion";
import { LoadFailed } from "@/components/common/States";
import { KeptRecordsList } from "@/components/deletion/KeptRecords";
import { useState, useEffect, useCallback, useMemo, useRef, Fragment } from "react";
import { ProfileMenu } from "@/components/layout/ProfileMenu";
import { Link } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { EmptyState, LoadingRows, LoadingStats } from "@/components/common/States";
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from "recharts";
import {
  LifeBuoy,
  Building2,
  Users,
  BookOpen,
  AlertTriangle,
  Settings,
  Archive,
  FileText,
  Shield,
  TrendingUp,
  LayoutDashboard,
  LogOut,
  ArrowLeftRight,
  BookOpenCheck,
  MessageSquare,
  RefreshCw,
  CheckCircle,
  XCircle,
  Clock,
  Globe,
  DollarSign,
  ToggleLeft,
  Activity,
  SlidersHorizontal,
  Mail,
  Lock,
  UploadCloud,
  Bot,
  ChevronDown,
  Eye,
  Power,
  Trash2,
  UserCog,
  ScanEye,
  ShieldCheck,
  Loader2,
  KeyRound,
} from "lucide-react";
import { getLocale, hasKey, t } from "@/i18n";
import { formatDate, formatDateTime, formatMoneyCents, formatNumber, formatTime } from "@/i18n/format";
import { tRich } from "@/components/common/RichText";
import { MessagePersonButton, MessagePersonMenuItem } from "@/components/chat/MessagePerson";
import { NotificationBell } from "@/components/NotificationBell";
import { SupportOwnershipDialog } from "@/components/ownership/SupportOwnershipDialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { getGetMeQueryKey } from "@workspace/api-client-react";
import { queryClient } from "@/App";
import { PLATFORM_PERMISSIONS } from "@/lib/platformPermissions";
import PlatformTeam, { RiskBadge } from "./PlatformTeam";
import PlatformAnalytics from "./PlatformAnalytics";
import { startViewOnly, takeViewFlash } from "@/lib/viewOnly";
import { AssistDialog, SchoolAssist, type AssistTarget } from "./SchoolAssist";

async function apiFetch(url: string, options: RequestInit = {}) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token ?? "";
  const res = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
      ...(options.headers ?? {}),
    },
  });
  // A super admin may have just changed a supervisor's permissions: re-read
  // them so the console shows only what still works.
  if (res.status === 403) queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
  return res;
}

type Section =
  | "dashboard"
  | "analytics"
  | "schools"
  | "school-assist"
  | "school-requests"
  | "users"
  | "deletion-requests"
  | "domain-requests"
  | "subscriptions"
  | "usage"
  | "archive"
  | "audit-log"
  | "platform-settings"
  | "advanced-settings"
  | "platform-team"
  | "profile";

/**
 * The permission each console section needs (lib/platformPermissions.ts).
 * "super" = super admin only (never grantable); null = everyone on the console.
 */
const SECTION_PERMISSION: Record<Section, string | "super" | null> = {
  dashboard: "dashboard.view",
  analytics: "analytics.view",
  schools: "schools.view",
  "school-assist": "super",
  "school-requests": "school_requests.review",
  users: "users.view",
  "deletion-requests": "deletion_requests.review",
  "domain-requests": "domains.manage",
  subscriptions: "subscriptions.view",
  usage: "usage.view",
  archive: "archive.restore",
  "audit-log": "audit_log.view",
  "platform-settings": "platform_settings.manage",
  "advanced-settings": "super",
  "platform-team": "super",
  profile: null,
};
const SECTION_ORDER: Section[] = [
  "dashboard", "analytics", "schools", "school-assist", "school-requests", "users", "deletion-requests", "domain-requests",
  "subscriptions", "usage", "archive", "audit-log", "platform-team", "platform-settings", "advanced-settings", "profile",
];

interface DashboardData {
  totalSchools: number;
  totalUsers: number;
  activeCourses: number;
  pendingDeletions: number;
  newSchoolsThisMonth: number;
  newUsersThisMonth: number;
  activeSchools: number;
  archivedSchools: number;
  recentSignups: Array<{
    id: string;
    name: string;
    role: string;
    school: string;
    joined: string;
  }>;
}

interface AnalyticsData {
  schoolsGrowth: Array<{ month: string; count: number }>;
  usersGrowth: Array<{
    month: string;
    students: number;
    teachers: number;
    admins: number;
  }>;
  topSchools: Array<{ name: string; students: number }>;
  applicationStats: { approved: number; rejected: number; pending: number };
}

interface School {
  id: string;
  name: string;
  owner: string;
  ownerId?: string | null;
  ownerEmail: string | null;
  /** The owner confirmed their sign-in email with a code (null: no owner). */
  ownerEmailVerified?: boolean | null;
  students: number;
  teachers: number;
  courses: number;
  totalUsers: number;
  roleCounts: Record<string, number>;
  status: "active" | "inactive";
  created: string;
  stripeConnectStatus?: "not_connected" | "pending" | "connected" | "restricted";
  stripeChargesEnabled?: boolean;
  details?: Record<string, unknown>;
}

interface UserRecord {
  id: string;
  name: string;
  email: string;
  role: string;
  school: string;
  joined: string;
  suspended: boolean;
}

interface DeletionRequest {
  id: string;
  schoolId: string;
  school: string;
  requester: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  requestedAt: string;
  reviewNotes?: string;
}

interface SchoolRequest {
  id: string;
  requesterId: string;
  requesterName: string;
  requesterEmail: string | null;
  requesterPhone: string | null;
  suggestedSchoolName: string;
  reason: string | null;
  status: "pending" | "approved" | "rejected";
  reviewNotes: string | null;
  createdAt: string;
  requestedSlug?: string | null;
  country?: string | null;
  website?: string | null;
  expectedStudents?: number | null;
  defaultLocale?: string | null;
  /** The requester confirmed their sign-in email with a code (school-request-email-codes.sql). */
  emailVerifiedAt?: string | null;
}

interface SchoolUsage {
  schoolId: string;
  schoolName: string;
  aiMessages: number;
  aiInputTokens: number;
  aiOutputTokens: number;
  estimatedCostCents: number;
  chatMessages: number;
  forumPosts: number;
  videoCalls: number;
  /** One line per currency the school took or spent money in. */
  money: { currency: string; tuitionRevenueCents: number; expensesCents: number; netCents: number }[];
}

/** A school's figure in each of its currencies, one under the other (never added up). */
function usageMoney(s: SchoolUsage, pick: (m: SchoolUsage["money"][number]) => number, signed = false) {
  if (!s.money?.length) return formatMoneyCents(0);
  return s.money.map((m) => (
    <div key={m.currency} className={`whitespace-nowrap ${signed ? (pick(m) >= 0 ? "text-success" : "text-destructive") : ""}`}>{formatMoneyCents(pick(m), m.currency)}</div>
  ));
}

interface UserUsage {
  userId: string;
  userName: string;
  role: string | null;
  aiMessages: number;
  aiInputTokens: number;
  aiOutputTokens: number;
  estimatedCostCents: number;
  chatMessages: number;
  forumPosts: number;
  videoCalls: number;
}

interface SubscriptionSchool {
  id: string;
  name: string;
  slug: string;
  plan: "free" | "basic" | "pro" | "enterprise";
  subscription_status: "trialing" | "active" | "past_due" | "canceled";
  billing_amount_cents: number;
  trial_ends_at: string | null;
  created_at: string;
}

interface SubscriptionsSummary {
  mrr_cents: number;
  total_schools: number;
  by_plan: Record<string, number>;
  by_status: Record<string, number>;
}

interface DomainRequest {
  schoolId: string;
  schoolName: string;
  slug: string;
  domain: string;
  status: "requested" | "approved" | "verified" | "failed";
  requestedAt: string | null;
}

interface ArchiveEntry {
  id: string;
  schoolId: string;
  schoolName: string;
  deletedAt: string;
  daysRemaining: number;
  expired: boolean;
  owesMoney?: boolean;
}

interface AuditLog {
  id: string;
  actor: string;
  action: string;
  target: string;
  details: string;
  timestamp: string;
}

interface PlatformSettings {
  maxSchoolsPerAdmin: number;
  maxStudentsPerSchool: number;
  maxCoursesPerSchool: number;
  allowSchoolRegistration: boolean;
  maintenanceMode: boolean;
  maintenanceMessage: string;
}

interface AdvancedSettings {
  sessionTimeoutMinutes: number;
  passwordMinLength: number;
  requireEmailVerification: boolean;
  maxUploadSizeMb: number;
  aiMessagesPer10Min: number;
  defaultEnabledFeatures: Record<string, boolean>;
  supportEmail: string;
  platformName: string;
  integrations: {
    smtpConfigured: boolean;
    stripeConfigured: boolean;
  };
}

/** Feature key → translation key (translated at render). */
const ADVANCED_FEATURE_LABELS: Record<string, string> = {
  chat: "superAdmin.featureNames.chat",
  video_calls: "superAdmin.featureNames.video_calls",
  forum: "superAdmin.featureNames.forum",
  ai_agent: "superAdmin.featureNames.ai_agent",
  custom_domain: "superAdmin.featureNames.custom_domain",
  notes: "superAdmin.featureNames.notes",
  tuition: "superAdmin.featureNames.tuition",
};

const ROLE_COLORS: Record<string, string> = {
  super_admin: "bg-destructive/10 text-destructive",
  platform_supervisor: "bg-warning/15 text-warning",
  admin: "bg-primary/10 text-primary",
  teacher: "bg-success/10 text-success",
  student: "bg-gold/15 text-foreground",
};

const ACTION_COLORS: Record<string, string> = {
  school_deleted: "text-destructive",
  school_restored: "text-success",
  user_suspended: "text-warning",
  user_deleted: "text-destructive",
  settings_updated: "text-primary",
  school_created: "text-success",
  role_changed: "text-warning",
};

export default function SuperAdminDashboard() {
  // Ownership and transfer code (super admins, for support): components/ownership.
  const [ownershipDialog, setOwnershipDialog] = useState<{ id: string; name: string } | null>(null);
  const { signOut, user } = useAuth();
  // Super admins can do everything; a platform supervisor only what a super
  // admin granted (the server enforces it; this hides what wouldn't work).
  const isSuper = user?.role === "super_admin";
  const granted = useMemo(
    () => new Set<string>(isSuper ? PLATFORM_PERMISSIONS.map((p) => p.id) : user?.platformPermissions ?? []),
    [isSuper, user?.platformPermissions],
  );
  const can = useCallback((perm: string) => isSuper || granted.has(perm), [isSuper, granted]);
  const canSee = useCallback(
    (section: Section) => {
      const need = SECTION_PERMISSION[section];
      if (need === null) return true;
      if (need === "super") return isSuper;
      return can(need);
    },
    [can, isSuper],
  );
  const firstSection = SECTION_ORDER.find((s) => canSee(s)) ?? "profile";
  // A link can name the section to open (/super_admin?section=school-requests, from the
  // notification e-mails); the address follows the section so reload and Back keep it.
  const linkedSection = (() => {
    const v = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("section") : null;
    return v && (SECTION_ORDER as readonly string[]).includes(v) && canSee(v as Section) ? (v as Section) : null;
  })();
  const [activeSection, setActiveSectionState] = useState<Section>(linkedSection ?? firstSection);
  const setActiveSection = useCallback((section: Section) => {
    setActiveSectionState(section);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("section", section);
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    } catch {
      /* address bar unchanged; the section still opens */
    }
  }, []);
  const [teamRefresh, setTeamRefresh] = useState(0);
  // Permissions changed (or this section was never allowed): move to one that is.
  useEffect(() => {
    if (!canSee(activeSection)) setActiveSection(firstSection);
  }, [activeSection, canSee, firstSection]);

  // Dashboard
  const [dashboardData, setDashboardData] = useState<DashboardData | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);

  // Analytics
  const [analyticsData, setAnalyticsData] = useState<AnalyticsData | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsRefresh, setAnalyticsRefresh] = useState(0);

  // Schools
  const [schools, setSchools] = useState<School[]>([]);
  const [schoolsLoading, setSchoolsLoading] = useState(false);
  const [schoolSearch, setSchoolSearch] = useState("");
  const [schoolStatusFilter, setSchoolStatusFilter] = useState("all");
  const [expandedSchool, setExpandedSchool] = useState<string | null>(null);
  const [toggleSchoolDialog, setToggleSchoolDialog] = useState<School | null>(null);

  // School Requests
  const [schoolRequests, setSchoolRequests] = useState<SchoolRequest[]>([]);
  const [schoolRequestsLoading, setSchoolRequestsLoading] = useState(false);
  const [approveSchoolRequestDialog, setApproveSchoolRequestDialog] = useState<SchoolRequest | null>(null);
  const [approvingSchoolRequest, setApprovingSchoolRequest] = useState(false);
  const [approveName, setApproveName] = useState("");
  const [approveSlug, setApproveSlug] = useState("");
  const [rejectSchoolRequestDialog, setRejectSchoolRequestDialog] = useState<SchoolRequest | null>(null);
  const [rejectSchoolRequestNotes, setRejectSchoolRequestNotes] = useState("");
  const [rejectingSchoolRequest, setRejectingSchoolRequest] = useState(false);

  const fetchSchoolRequests = useCallback(async () => {
    setSchoolRequestsLoading(true);
    try {
      const res = await apiFetch("/api/school-requests");
      if (!res.ok) throw new Error();
      setSchoolRequests(await res.json());
    } catch {
      toast.error(t("superAdmin.failedToLoadSchoolRequests"));
    } finally {
      setSchoolRequestsLoading(false);
    }
  }, []);

  // "Email a code to every unverified owner" (and admin): one each, a double click sends nothing twice.
  const [sendingOwnerCodes, setSendingOwnerCodes] = useState(false);
  const sendOwnerCodes = async () => {
    setSendingOwnerCodes(true);
    try {
      const res = await apiFetch("/api/super-admin/email-verification/send-owner-codes", { method: "POST", body: JSON.stringify({}) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || t("superAdmin.sendOwnerCodesFailed"));
      toast.success(t("superAdmin.ownerCodesSent", { sent: body.sent ?? 0, skipped: (body.skipped ?? 0) + (body.failed ?? 0) }));
    } catch (err: any) {
      toast.error(err.message || t("superAdmin.sendOwnerCodesFailed"));
    } finally {
      setSendingOwnerCodes(false);
    }
  };

  // "Send code" for a pending request whose requester hasn't confirmed their email.
  const [sendingRequestCode, setSendingRequestCode] = useState<string | null>(null);
  const sendRequestCode = async (id: string) => {
    setSendingRequestCode(id);
    try {
      const res = await apiFetch(`/api/school-requests/${id}/send-code`, { method: "POST", body: JSON.stringify({}) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || t("superAdmin.sendRequestCodeFailed"));
      toast.success(body.sent ? t("superAdmin.requestCodeSent", { email: body.email ?? "" }) : t("superAdmin.requestCodeAlreadySent"));
    } catch (err: any) {
      toast.error(err.message || t("superAdmin.sendRequestCodeFailed"));
    } finally {
      setSendingRequestCode(null);
    }
  };

  const handleApproveSchoolRequest = async () => {
    if (!approveSchoolRequestDialog) return;
    setApprovingSchoolRequest(true);
    try {
      const res = await apiFetch(`/api/school-requests/${approveSchoolRequestDialog.id}/approve`, {
        method: "POST",
        body: JSON.stringify({ name: approveName.trim() || undefined, slug: approveSlug.trim() || undefined }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        const known: Record<string, string> = {
          email_not_verified: "superAdmin.requestEmailNotVerified",
          requester_platform_staff: "superAdmin.requestRequesterPlatformStaff",
          requester_missing: "superAdmin.requestRequesterMissing",
        };
        throw new Error(known[err.code] ? t(known[err.code]) : err.error || t("superAdmin.failedToApprove"));
      }
      toast.success(t("superAdmin.t.schoolCreated", { name: approveName.trim() || approveSchoolRequestDialog.suggestedSchoolName }));
      setApproveSchoolRequestDialog(null);
      fetchSchoolRequests();
    } catch (err: any) {
      toast.error(err.message || t("superAdmin.failedToApproveRequest"));
    } finally {
      setApprovingSchoolRequest(false);
    }
  };

  const handleRejectSchoolRequest = async () => {
    if (!rejectSchoolRequestDialog) return;
    setRejectingSchoolRequest(true);
    try {
      const res = await apiFetch(`/api/school-requests/${rejectSchoolRequestDialog.id}/reject`, {
        method: "POST",
        body: JSON.stringify({ notes: rejectSchoolRequestNotes }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || t("superAdmin.failedToReject"));
      }
      toast.success(t("superAdmin.requestRejected"));
      setRejectSchoolRequestDialog(null);
      setRejectSchoolRequestNotes("");
      fetchSchoolRequests();
    } catch (err: any) {
      toast.error(err.message || t("superAdmin.failedToRejectRequest"));
    } finally {
      setRejectingSchoolRequest(false);
    }
  };

  // Users
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [userSearch, setUserSearch] = useState("");
  const [moreUsers, setMoreUsers] = useState(false);
  const [userRoleFilter, setUserRoleFilter] = useState("all");
  const [userSchoolFilter, setUserSchoolFilter] = useState("all");
  const [deleteUserDialog, setDeleteUserDialog] = useState<UserRecord | null>(null);
  // Every school the delete would take them out of, and what stands in the way.
  const [deletePreview, setDeletePreview] = useState<{ schools: { id: string; name: string; roles: string[]; owner: boolean; archived: boolean }[]; owed: Owed[] } | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const loadDeletePreview = useCallback(async (id: string) => {
    setDeletePreview(null);
    setPreviewFailed(false);
    try {
      const res = await apiFetch(`/api/super-admin/users/${id}/delete-preview`);
      if (!res.ok) throw new Error();
      setDeletePreview(await res.json());
    } catch {
      setPreviewFailed(true);
    }
  }, []);
  useEffect(() => {
    if (deleteUserDialog) void loadDeletePreview(deleteUserDialog.id);
  }, [deleteUserDialog, loadDeletePreview]);
  const deleteBlocked = !deletePreview || deletePreview.owed.length > 0 || deletePreview.schools.some((x) => x.owner && !x.archived);
  const [deletingUser, setDeletingUser] = useState(false);
  // Payments in schools' books that the delete would take with the account: asked before it happens.
  const [paymentAsk, setPaymentAsk] = useState<{ count: number; schools: string[] } | null>(null);
  const closeDeleteUser = () => {
    setDeleteUserDialog(null);
    setDeletePreview(null);
    setPaymentAsk(null);
  };
  const [changeRoleUser, setChangeRoleUser] = useState<{ user: UserRecord; role: string } | null>(null);

  // Deletion Requests
  const [deletionRequests, setDeletionRequests] = useState<DeletionRequest[]>([]);
  const [deletionLoading, setDeletionLoading] = useState(false);
  const [rejectDialog, setRejectDialog] = useState<DeletionRequest | null>(null);
  const [rejectNotes, setRejectNotes] = useState("");
  const [approveDialog, setApproveDialog] = useState<DeletionRequest | null>(null);
  const [executeDeletionDialog, setExecuteDeletionDialog] = useState<DeletionRequest | null>(null);

  // Domain Requests
  const [domainRequests, setDomainRequests] = useState<DomainRequest[]>([]);
  const [domainRequestsLoading, setDomainRequestsLoading] = useState(false);
  const [approvingDomainId, setApprovingDomainId] = useState<string | null>(null);

  // Subscriptions
  const [subscriptionSchools, setSubscriptionSchools] = useState<SubscriptionSchool[]>([]);
  const [subscriptionsSummary, setSubscriptionsSummary] = useState<SubscriptionsSummary | null>(null);
  const [subscriptionsLoading, setSubscriptionsLoading] = useState(false);
  const [editSubscription, setEditSubscription] = useState<SubscriptionSchool | null>(null);
  const [subscriptionForm, setSubscriptionForm] = useState({ plan: "free", subscription_status: "active", amount: "0", trialEndsAt: "" });
  const [savingSubscription, setSavingSubscription] = useState(false);

  // Usage & Costs
  const [usageSchools, setUsageSchools] = useState<SchoolUsage[]>([]);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageDays, setUsageDays] = useState("30");
  const [usageDrilldown, setUsageDrilldown] = useState<{ schoolId: string; schoolName: string } | null>(null);
  const [usageDrilldownUsers, setUsageDrilldownUsers] = useState<UserUsage[] | null>(null);
  const [usageDrilldownLoading, setUsageDrilldownLoading] = useState(false);

  const fetchUsage = useCallback(async (days: string) => {
    setUsageLoading(true);
    try {
      const res = await apiFetch(`/api/super-admin/usage?days=${days}`);
      if (!res.ok) throw new Error();
      const data = await res.json();
      setUsageSchools(data.schools ?? []);
    } catch {
      toast.error(t("superAdmin.failedToLoadUsageData"));
    } finally {
      setUsageLoading(false);
    }
  }, []);

  const openUsageDrilldown = async (schoolId: string, schoolName: string) => {
    setUsageDrilldown({ schoolId, schoolName });
    setUsageDrilldownLoading(true);
    try {
      const res = await apiFetch(`/api/super-admin/usage/schools/${schoolId}/users?days=${usageDays}`);
      if (!res.ok) throw new Error();
      const data = await res.json();
      setUsageDrilldownUsers(data.users ?? []);
    } catch {
      toast.error(t("superAdmin.failedToLoadPerUserUsage"));
      setUsageDrilldownUsers([]);
    } finally {
      setUsageDrilldownLoading(false);
    }
  };

  // Feature flags
  const [featureFlagsDialog, setFeatureFlagsDialog] = useState<{ id: string; name: string; features: Record<string, boolean> } | null>(null);
  const [savingFeatures, setSavingFeatures] = useState(false);

  // Quick delete (empty schools)
  const [quickDeleteDialog, setQuickDeleteDialog] = useState<{ id: string; name: string } | null>(null);
  // Typed school name for delete confirmations (reset whenever a dialog opens).
  const [schoolConfirmText, setSchoolConfirmText] = useState("");
  const nameMatches = (typed: string, name: string | undefined) => !!name && typed.trim().toLowerCase() === name.trim().toLowerCase();
  const [quickDeleting, setQuickDeleting] = useState(false);
  // The school in the open dialog still owes or holds money: it can't be deleted.
  const [schoolOwes, setSchoolOwes] = useState(false);
  /** A refusal in the reader's language. */
  const deleteRefusal = (body: { code?: string; error?: string }, otherwise: string) => (body.code === "money_owed" ? `${t("records.owed.titleSchool")}. ${t("records.owed.leadSchool")}` : body.error || otherwise);

  const handleQuickDelete = async () => {
    if (!quickDeleteDialog) return;
    setQuickDeleting(true);
    try {
      const res = await apiFetch(`/api/super-admin/schools/${quickDeleteDialog.id}/quick-delete`, { method: "DELETE" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(deleteRefusal(err, t("superAdmin.failedToDelete")));
      }
      toast.success(t("superAdmin.t.schoolDeletedName", { name: quickDeleteDialog.name }));
      setQuickDeleteDialog(null);
      fetchSchools();
    } catch (err: any) {
      toast.error(err.message || t("superAdmin.failedToDeleteSchool"));
    } finally {
      setQuickDeleting(false);
    }
  };

  // Direct delete (non-empty schools) — archives with a 30-day restore window
  const [directDeleteDialog, setDirectDeleteDialog] = useState<{ id: string; name: string } | null>(null);
  const [directDeleteReason, setDirectDeleteReason] = useState("");
  const [directDeleting, setDirectDeleting] = useState(false);

  const handleDirectDelete = async () => {
    if (!directDeleteDialog) return;
    setDirectDeleting(true);
    try {
      const res = await apiFetch(`/api/super-admin/schools/${directDeleteDialog.id}/delete`, {
        method: "POST",
        body: JSON.stringify({ reason: directDeleteReason }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(deleteRefusal(err, t("superAdmin.failedToDeleteSchool")));
      }
      toast.success(t("superAdmin.t.schoolArchivedName", { name: directDeleteDialog.name }));
      setDirectDeleteDialog(null);
      setDirectDeleteReason("");
      fetchSchools();
    } catch (err: any) {
      toast.error(err.message || t("superAdmin.failedToDeleteSchool"));
    } finally {
      setDirectDeleting(false);
    }
  };

  // Archive
  const [archive, setArchive] = useState<ArchiveEntry[]>([]);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [restoreDialog, setRestoreDialog] = useState<ArchiveEntry | null>(null);
  const [purgeDialog, setPurgeDialog] = useState<ArchiveEntry | null>(null);
  const [purgeConfirm, setPurgeConfirm] = useState("");
  const [purging, setPurging] = useState(false);

  // Audit Log
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditDateFrom, setAuditDateFrom] = useState("");
  const [auditDateTo, setAuditDateTo] = useState("");
  const [auditActionFilter, setAuditActionFilter] = useState("all");
  const [expandedAudit, setExpandedAudit] = useState<string | null>(null);

  // Platform Settings
  const [settings, setSettings] = useState<PlatformSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [savingField, setSavingField] = useState<string | null>(null);

  // Advanced Settings
  const [advSettings, setAdvSettings] = useState<AdvancedSettings | null>(null);
  const [advSettingsLoading, setAdvSettingsLoading] = useState(false);
  const [savingAdvField, setSavingAdvField] = useState<string | null>(null);
  const [testEmailTo, setTestEmailTo] = useState("");
  const [sendingTestEmail, setSendingTestEmail] = useState(false);

  // Fetch helpers
  const fetchDashboard = useCallback(async () => {
    setDashboardLoading(true);
    try {
      const res = await apiFetch("/api/super-admin/dashboard");
      if (!res.ok) throw new Error(t("superAdmin.failedToFetchDashboard"));
      const json = await res.json();
      setDashboardData(json);
    } catch {
      toast.error(t("superAdmin.failedToLoadDashboardData"));
    } finally {
      setDashboardLoading(false);
    }
  }, []);

  const fetchAnalytics = useCallback(async () => {
    setAnalyticsLoading(true);
    try {
      const res = await apiFetch("/api/super-admin/analytics");
      if (!res.ok) throw new Error();
      setAnalyticsData(await res.json());
    } catch {
      toast.error(t("superAdmin.failedToLoadAnalytics"));
    } finally {
      setAnalyticsLoading(false);
    }
  }, []);

  const fetchSchools = useCallback(async () => {
    setSchoolsLoading(true);
    try {
      const res = await apiFetch("/api/super-admin/schools");
      if (!res.ok) throw new Error();
      const raw = (await res.json()) as Array<School & { owner_email?: string | null }>;
      setSchools(raw.map((s) => ({ ...s, ownerEmail: s.owner_email ?? null })));
    } catch {
      toast.error(t("superAdmin.failedToLoadSchools"));
    } finally {
      setSchoolsLoading(false);
    }
  }, []);

  // Nobody is listed until at least two letters are typed; the server refuses more, too.
  const userSearchReady = (userSearch.match(/[\p{L}\p{N}]/gu) ?? []).length >= 2;
  const userSearchTurn = useRef(0);
  const fetchUsers = useCallback(async () => {
    const turn = ++userSearchTurn.current;
    if (!userSearchReady) {
      setUsers([]);
      setMoreUsers(false);
      setUsersLoading(false);
      return;
    }
    setUsersLoading(true);
    try {
      const res = await apiFetch(`/api/super-admin/users?search=${encodeURIComponent(userSearch.trim())}`);
      if (!res.ok) throw new Error();
      const found = (await res.json()) as { users: UserRecord[]; more: boolean };
      // An answer to an earlier, slower search never replaces a later one.
      if (turn !== userSearchTurn.current) return;
      setUsers(found.users);
      setMoreUsers(found.more);
    } catch {
      if (turn === userSearchTurn.current) toast.error(t("superAdmin.failedToLoadUsers"));
    } finally {
      if (turn === userSearchTurn.current) setUsersLoading(false);
    }
  }, [userSearch, userSearchReady]);

  const fetchDeletionRequests = useCallback(async () => {
    setDeletionLoading(true);
    try {
      const res = await apiFetch("/api/super-admin/deletion-requests");
      if (!res.ok) throw new Error();
      setDeletionRequests(await res.json());
    } catch {
      toast.error(t("superAdmin.failedToLoadDeletionRequests"));
    } finally {
      setDeletionLoading(false);
    }
  }, []);

  const fetchDomainRequests = useCallback(async () => {
    setDomainRequestsLoading(true);
    try {
      const res = await apiFetch("/api/super-admin/domain-requests");
      if (!res.ok) throw new Error();
      setDomainRequests(await res.json());
    } catch {
      toast.error(t("superAdmin.failedToLoadDomainRequests"));
    } finally {
      setDomainRequestsLoading(false);
    }
  }, []);

  const fetchSubscriptions = useCallback(async () => {
    setSubscriptionsLoading(true);
    try {
      const res = await apiFetch("/api/super-admin/subscriptions");
      if (!res.ok) throw new Error();
      const data = await res.json();
      setSubscriptionsSummary(data.summary);
      setSubscriptionSchools(data.schools);
    } catch {
      toast.error(t("superAdmin.failedToLoadSubscriptions"));
    } finally {
      setSubscriptionsLoading(false);
    }
  }, []);

  const openEditSubscription = (s: SubscriptionSchool) => {
    setEditSubscription(s);
    setSubscriptionForm({
      plan: s.plan,
      subscription_status: s.subscription_status,
      amount: (s.billing_amount_cents / 100).toFixed(2),
      trialEndsAt: s.trial_ends_at ? s.trial_ends_at.slice(0, 10) : "",
    });
  };

  const handleSaveSubscription = async () => {
    if (!editSubscription) return;
    setSavingSubscription(true);
    try {
      const res = await apiFetch(`/api/super-admin/schools/${editSubscription.id}/subscription`, {
        method: "PATCH",
        body: JSON.stringify({
          plan: subscriptionForm.plan,
          subscription_status: subscriptionForm.subscription_status,
          billing_amount_cents: Math.round(parseFloat(subscriptionForm.amount || "0") * 100),
          trial_ends_at: subscriptionForm.trialEndsAt || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || t("superAdmin.failedToUpdateSubscription"));
      }
      toast.success(t("superAdmin.subscriptionUpdated"));
      setEditSubscription(null);
      fetchSubscriptions();
    } catch (err: any) {
      toast.error(err.message || t("superAdmin.failedToUpdateSubscription"));
    } finally {
      setSavingSubscription(false);
    }
  };

  const openFeatureFlags = async (schoolId: string, schoolName: string) => {
    try {
      const res = await apiFetch(`/api/super-admin/schools/${schoolId}`);
      if (!res.ok) throw new Error();
      const data = await res.json();
      setFeatureFlagsDialog({
        id: schoolId,
        name: schoolName,
        features: data.school?.enabled_features ?? {},
      });
    } catch {
      toast.error(t("superAdmin.failedToLoadFeatureFlags"));
    }
  };

  const handleSaveFeatureFlags = async () => {
    if (!featureFlagsDialog) return;
    setSavingFeatures(true);
    try {
      const res = await apiFetch(`/api/super-admin/schools/${featureFlagsDialog.id}/features`, {
        method: "PATCH",
        body: JSON.stringify({ enabled_features: featureFlagsDialog.features }),
      });
      if (!res.ok) throw new Error();
      toast.success(t("superAdmin.featureFlagsUpdated"));
      setFeatureFlagsDialog(null);
      fetchSchools();
    } catch {
      toast.error(t("superAdmin.failedToUpdateFeatureFlags"));
    } finally {
      setSavingFeatures(false);
    }
  };

  const handleApproveDomain = async (schoolId: string) => {
    setApprovingDomainId(schoolId);
    try {
      const res = await apiFetch(`/api/super-admin/schools/${schoolId}/custom-domain/approve`, { method: "POST" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || t("superAdmin.failedToApproveDomain"));
      }
      toast.success(t("superAdmin.domainApprovedTheSchoolAdminHas"));
      fetchDomainRequests();
    } catch (err: any) {
      toast.error(err.message || t("superAdmin.failedToApproveDomain"));
    } finally {
      setApprovingDomainId(null);
    }
  };

  const fetchArchive = useCallback(async () => {
    setArchiveLoading(true);
    try {
      const res = await apiFetch("/api/super-admin/archive");
      if (!res.ok) throw new Error();
      setArchive(await res.json());
    } catch {
      toast.error(t("superAdmin.failedToLoadArchive"));
    } finally {
      setArchiveLoading(false);
    }
  }, []);

  const fetchAuditLogs = useCallback(async () => {
    setAuditLoading(true);
    try {
      const params = new URLSearchParams();
      if (auditDateFrom) params.set("from", auditDateFrom);
      if (auditDateTo) params.set("to", auditDateTo);
      if (auditActionFilter !== "all") params.set("action", auditActionFilter);
      const res = await apiFetch(`/api/super-admin/audit-log?${params}`);
      if (!res.ok) throw new Error();
      setAuditLogs(await res.json());
    } catch {
      toast.error(t("superAdmin.failedToLoadAuditLog"));
    } finally {
      setAuditLoading(false);
    }
  }, [auditDateFrom, auditDateTo, auditActionFilter]);

  const fetchSettings = useCallback(async () => {
    setSettingsLoading(true);
    try {
      const res = await apiFetch("/api/super-admin/platform-settings");
      if (!res.ok) throw new Error();
      setSettings(await res.json());
    } catch {
      toast.error(t("superAdmin.failedToLoadPlatformSettings"));
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  const fetchAdvSettings = useCallback(async () => {
    setAdvSettingsLoading(true);
    try {
      const res = await apiFetch("/api/super-admin/advanced-settings");
      if (!res.ok) throw new Error();
      setAdvSettings(await res.json());
    } catch {
      toast.error(t("superAdmin.failedToLoadAdvancedSettings"));
    } finally {
      setAdvSettingsLoading(false);
    }
  }, []);

  const handleSaveAdvSetting = async (field: string, value: unknown) => {
    setSavingAdvField(field);
    try {
      const res = await apiFetch("/api/super-admin/advanced-settings", {
        method: "PUT",
        body: JSON.stringify({ key: field, value }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { code?: string };
        throw new Error(body.code === "idle_lock_range" ? t("superAdmin.idleLockRange") : "");
      }
      toast.success(t("superAdmin.settingSaved"));
    } catch (e) {
      const said = e instanceof Error && e.message === t("superAdmin.idleLockRange");
      toast.error(said ? t("superAdmin.idleLockRange") : t("superAdmin.failedToSaveSetting"));
    } finally {
      setSavingAdvField(null);
    }
  };

  const handleSendTestEmail = async () => {
    if (!testEmailTo.trim()) {
      toast.error(t("superAdmin.enterAnEmailAddress"));
      return;
    }
    setSendingTestEmail(true);
    try {
      const res = await apiFetch("/api/super-admin/advanced-settings/test-email", {
        method: "POST",
        body: JSON.stringify({ to: testEmailTo.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? t("superAdmin.failedToSend"));
      toast.success(t("superAdmin.t.testEmailSent", { email: testEmailTo.trim() }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("superAdmin.t.testEmailFailed"));
    } finally {
      setSendingTestEmail(false);
    }
  };

  useEffect(() => {
    if (!canSee(activeSection)) return;
    if (activeSection === "dashboard") fetchDashboard();
    if (activeSection === "analytics") fetchAnalytics();
    if (activeSection === "schools" || activeSection === "school-assist") fetchSchools();
    if (activeSection === "school-requests") fetchSchoolRequests();
    if (activeSection === "deletion-requests") fetchDeletionRequests();
    if (activeSection === "domain-requests") fetchDomainRequests();
    if (activeSection === "advanced-settings") fetchAdvSettings();
    if (activeSection === "subscriptions") fetchSubscriptions();
    if (activeSection === "usage") fetchUsage(usageDays);
    if (activeSection === "archive") fetchArchive();
    if (activeSection === "audit-log") fetchAuditLogs();
    if (activeSection === "platform-settings") fetchSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection]);

  useEffect(() => {
    if (activeSection !== "users" || !canSee("users")) return;
    const timer = setTimeout(() => void fetchUsers(), 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection, fetchUsers]);

  // Actions
  const handleToggleSchool = async () => {
    if (!toggleSchoolDialog) return;
    try {
      const res = await apiFetch(`/api/super-admin/schools/${toggleSchoolDialog.id}/toggle-active`, { method: "PATCH", body: JSON.stringify({ isActive: toggleSchoolDialog.status !== "active" }) });
      if (!res.ok) throw new Error();
      toast.success(toggleSchoolDialog.status === "active" ? t("superAdmin.t.schoolDeactivated") : t("superAdmin.t.schoolActivated"));
      setToggleSchoolDialog(null);
      fetchSchools();
    } catch {
      toast.error(t("superAdmin.failedToToggleSchoolStatus"));
    }
  };

  const handleChangeRole = async () => {
    if (!changeRoleUser) return;
    try {
      const res = await apiFetch(`/api/super-admin/users/${changeRoleUser.user.id}/role`, {
        method: "PATCH",
        body: JSON.stringify({ role: changeRoleUser.role }),
      });
      if (res.status === 409 && ((await res.clone().json().catch(() => ({}))) as { code?: string }).code === "owns_school") {
        toast.error(t("superAdmin.ownerRoleKept", { name: changeRoleUser.user.name }), { duration: 10000 });
        setChangeRoleUser(null);
        return;
      }
      if (!res.ok) throw new Error();
      toast.success(t("superAdmin.roleUpdated"));
      setChangeRoleUser(null);
      fetchUsers();
    } catch {
      toast.error(t("superAdmin.failedToChangeRole"));
    }
  };

  const [viewingAsId, setViewingAsId] = useState<string | null>(null);

  // "View school (read only)": this tab opens the school's admin dashboard,
  // read-only (lib/viewOnly.ts; the API refuses every change).
  // School assist: the same with changes allowed (super admins only).
  const [assistSchool, setAssistSchool] = useState<AssistTarget | null>(null);
  const [openingViewId, setOpeningViewId] = useState<string | null>(null);
  const handleViewSchool = async (schoolId: string) => {
    setOpeningViewId(schoolId);
    try {
      await startViewOnly(schoolId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("superAdmin.viewOnly.startFailed"));
      setOpeningViewId(null);
    }
  };
  // Back from a view that ended on its own (expired, permission removed).
  useEffect(() => {
    const msg = takeViewFlash();
    if (msg) toast.info(msg);
  }, []);

  const handleViewAs = async (user: UserRecord) => {
    setViewingAsId(user.id);
    try {
      const { startImpersonation } = await import("@/lib/impersonation");
      await startImpersonation(user.id);
    } catch (err: any) {
      toast.error(err.message || t("superAdmin.failedToStartViewAsSession"));
      setViewingAsId(null);
    }
  };

  const handleSuspendUser = async (user: UserRecord) => {
    try {
      const res = await apiFetch(`/api/super-admin/users/${user.id}/suspend`, {
        method: "PATCH",
        body: JSON.stringify({ suspended: !user.suspended }),
      });
      if (!res.ok) throw new Error();
      toast.success(user.suspended ? t("superAdmin.t.userUnsuspended") : t("superAdmin.t.userSuspended"));
      fetchUsers();
    } catch {
      toast.error(t("superAdmin.failedToUpdateSuspension"));
    }
  };

  const handleDeleteUser = async () => {
    if (!deleteUserDialog) return;
    setDeletingUser(true);
    try {
      const res = await apiFetch(
        `/api/super-admin/users/${deleteUserDialog.id}?${paymentAsk ? "confirmPayments=1" : ""}`,
        { method: "DELETE" },
      );
      const body = (await res.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
        schools?: { id: string; name: string; archived: boolean }[];
        count?: number;
      };
      if (res.status === 409 && body.code === "has_payment_records") {
        setPaymentAsk({ count: Number(body.count) || 1, schools: (body.schools ?? []).map((x) => x.name) });
        return;
      }
      // It changed while the box was open: show what stands in the way now.
      if (res.status === 409 && (body.code === "owns_school" || body.code === "money_owed")) {
        await loadDeletePreview(deleteUserDialog.id);
        return;
      }
      if (!res.ok) {
        toast.error(
          body.code === "setup_missing"
            ? t("admin.users.deleteSetupMissing")
            : body.code === "blocked_by_database"
              ? t("admin.users.deleteBlockedByDb")
              : body.error || t("superAdmin.failedToDeleteUser"),
        );
        return;
      }
      toast.success(t("superAdmin.userDeleted"));
      const kept = (body as { archivedSchoolsKept?: { name: string }[] }).archivedSchoolsKept ?? [];
      if (kept.length) toast.info(t("superAdmin.archivedSchoolsKept", { names: kept.map((k) => k.name).join(", ") }));
      closeDeleteUser();
      fetchUsers();
    } catch {
      toast.error(t("superAdmin.failedToDeleteUser"));
    } finally {
      setDeletingUser(false);
    }
  };

  const handleApprove = async () => {
    if (!approveDialog) return;
    try {
      const res = await apiFetch(`/api/super-admin/deletion-requests/${approveDialog.id}/approve`, { method: "POST" });
      if (!res.ok) throw new Error(deleteRefusal(await res.json().catch(() => ({})), t("superAdmin.failedToApprove")));
      toast.success(t("superAdmin.deletionRequestApproved"));
      setApproveDialog(null);
      fetchDeletionRequests();
    } catch (err) {
      toast.error((err instanceof Error && err.message) || t("superAdmin.failedToApprove"));
    }
  };

  const handleReject = async () => {
    if (!rejectDialog) return;
    try {
      const res = await apiFetch(`/api/super-admin/deletion-requests/${rejectDialog.id}/reject`, {
        method: "POST",
        body: JSON.stringify({ review_notes: rejectNotes }),
      });
      if (!res.ok) throw new Error();
      toast.success(t("superAdmin.deletionRequestRejected"));
      setRejectDialog(null);
      setRejectNotes("");
      fetchDeletionRequests();
    } catch {
      toast.error(t("superAdmin.failedToReject"));
    }
  };

  const handleExecuteDeletion = async () => {
    if (!executeDeletionDialog) return;
    try {
      const res = await apiFetch(`/api/super-admin/schools/${executeDeletionDialog.schoolId}/execute-deletion`, { method: "POST" });
      if (!res.ok) throw new Error(deleteRefusal(await res.json().catch(() => ({})), t("superAdmin.failedToExecuteDeletion")));
      toast.success(t("superAdmin.schoolDeletedAndMovedToArchive"));
      setExecuteDeletionDialog(null);
      fetchDeletionRequests();
    } catch (err) {
      toast.error((err instanceof Error && err.message) || t("superAdmin.failedToExecuteDeletion"));
    }
  };

  const handleRestore = async () => {
    if (!restoreDialog) return;
    try {
      const res = await apiFetch(`/api/super-admin/archive/${restoreDialog.id}/restore`, { method: "POST" });
      if (!res.ok) throw new Error();
      const out = (await res.json().catch(() => ({}))) as { ownerMissing?: boolean };
      toast.success(t("superAdmin.schoolRestored"));
      if (out.ownerMissing) toast.warning(t("superAdmin.restoredWithoutOwner"));
      setRestoreDialog(null);
      fetchArchive();
    } catch {
      toast.error(t("superAdmin.failedToRestoreSchool"));
    }
  };

  const handlePurge = async () => {
    if (!purgeDialog) return;
    setPurging(true);
    try {
      const res = await apiFetch(`/api/super-admin/archive/${purgeDialog.id}/delete-permanently`, {
        method: "POST",
        body: JSON.stringify({ confirmName: purgeConfirm }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(deleteRefusal(body, t("superAdmin.purge.failed")));
      }
      toast.success(t("superAdmin.purge.done", { name: String(purgeDialog.schoolName ?? "") }));
      setPurgeDialog(null);
      setPurgeConfirm("");
      fetchArchive();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("superAdmin.purge.failed"));
    } finally {
      setPurging(false);
    }
  };

  const handleSaveSetting = async (field: string, value: unknown) => {
    setSavingField(field);
    try {
      const res = await apiFetch("/api/super-admin/platform-settings", {
        method: "PUT",
        body: JSON.stringify({ key: field, value }),
      });
      if (!res.ok) throw new Error();
      toast.success(t("superAdmin.settingSaved"));
    } catch {
      toast.error(t("superAdmin.failedToSaveSetting"));
    } finally {
      setSavingField(null);
    }
  };

  // Nav items
  const allNavItems: Array<{ section: Section; label: string; icon: React.ReactNode; group: string }> = [
    { section: "dashboard", label: t("superAdmin.dashboard"), icon: <LayoutDashboard size={16} />, group: "OVERVIEW" },
    { section: "analytics", label: t("superAdmin.analytics"), icon: <TrendingUp size={16} />, group: "OVERVIEW" },
    { section: "schools", label: t("superAdmin.schools"), icon: <Building2 size={16} />, group: "MANAGEMENT" },
    { section: "school-assist", label: t("superAdmin.assist.nav"), icon: <LifeBuoy size={16} />, group: "MANAGEMENT" },
    { section: "school-requests", label: t("superAdmin.schoolRequests"), icon: <Clock size={16} />, group: "MANAGEMENT" },
    { section: "users", label: t("superAdmin.allUsers"), icon: <Users size={16} />, group: "MANAGEMENT" },
    { section: "deletion-requests", label: t("superAdmin.deletionRequests"), icon: <AlertTriangle size={16} />, group: "MANAGEMENT" },
    { section: "domain-requests", label: t("superAdmin.domainRequests"), icon: <Globe size={16} />, group: "MANAGEMENT" },
    { section: "subscriptions", label: t("superAdmin.subscriptions"), icon: <DollarSign size={16} />, group: "MANAGEMENT" },
    { section: "usage", label: t("superAdmin.usageCosts"), icon: <Activity size={16} />, group: "MANAGEMENT" },
    { section: "archive", label: t("superAdmin.archive"), icon: <Archive size={16} />, group: "MANAGEMENT" },
    { section: "audit-log", label: t("superAdmin.auditLog"), icon: <FileText size={16} />, group: "SYSTEM" },
    { section: "platform-team", label: t("superAdmin.team.nav"), icon: <UserCog size={16} />, group: "SYSTEM" },
    { section: "platform-settings", label: t("superAdmin.platformSettings"), icon: <Settings size={16} />, group: "SYSTEM" },
    { section: "advanced-settings", label: t("superAdmin.advancedSettings"), icon: <SlidersHorizontal size={16} />, group: "SYSTEM" },
    { section: "profile", label: t("superAdmin.myProfile"), icon: <Shield size={16} />, group: "ACCOUNT" },
  ];
  const navItems = allNavItems.filter((n) => canSee(n.section));

  const groups = ["OVERVIEW", "MANAGEMENT", "SYSTEM", "ACCOUNT"];

  const pendingCount = deletionRequests.filter((r) => r.status === "pending").length;
  const pendingDomainCount = domainRequests.filter((r) => r.status === "requested").length;
  const pendingSchoolRequestCount = schoolRequests.filter((r) => r.status === "pending").length;

  // Filtered data
  const filteredSchools = schools.filter((s) => {
    const matchSearch = s.name.toLowerCase().includes(schoolSearch.toLowerCase()) || s.owner.toLowerCase().includes(schoolSearch.toLowerCase());
    const matchStatus = schoolStatusFilter === "all" || s.status === schoolStatusFilter;
    return matchSearch && matchStatus;
  });

  const filteredUsers = users.filter((u) => {
    const matchRole = userRoleFilter === "all" || u.role === userRoleFilter;
    const matchSchool = userSchoolFilter === "all" || u.school === userSchoolFilter;
    return matchRole && matchSchool;
  });

  const uniqueSchools = Array.from(new Set(users.map((u) => u.school))).filter(Boolean);

  return (
    <div className="flex flex-col md:flex-row h-screen bg-background text-foreground overflow-hidden">
      {/* Sidebar */}
      <aside className="w-full md:w-64 bg-sidebar text-sidebar-foreground flex flex-col flex-shrink-0 border-b md:border-b-0 md:border-r border-sidebar-border">
        <div className="px-4 py-3 md:p-4 border-b border-sidebar-border">
          <div className="flex items-center gap-2">
            <span className="h-7 w-7 rounded-lg bg-sidebar-primary text-sidebar-primary-foreground flex items-center justify-center shrink-0"><Shield size={16} aria-hidden="true" /></span>
            <span className="font-bold text-sm text-sidebar-accent-foreground leading-tight">{t("superAdmin.solomonquestPlatform")}</span>
          </div>
          <p className="hidden md:block text-xs text-sidebar-foreground/60 mt-1" data-testid="console-role">
            {isSuper ? t("superAdmin.superAdminConsole") : t("superAdmin.team.roleName")}
          </p>
          <p className="hidden md:block text-[11px] text-sidebar-foreground/50 mt-0.5 tabular-nums" data-testid="build-version" title={__SQ_BUILT_AT__}>
            {t("superAdmin.buildVersion", { commit: __SQ_BUILD_COMMIT__, date: __SQ_BUILT_AT__.slice(0, 10) })}
          </p>
        </div>
        <nav aria-label={t("superAdmin.platformAdminSections")} className="flex md:block md:flex-1 overflow-x-auto md:overflow-y-auto py-2 px-2 md:px-0 gap-1">
          {groups.map((group) => {
            const items = navItems.filter((n) => n.group === group);
            if (!items.length) return null;
            return (
              <div key={group} className="flex md:block gap-1 md:mb-4">
                <p className="hidden md:block text-[11px] text-sidebar-foreground/50 font-semibold uppercase tracking-wider px-4 py-2">{t(`superAdmin.groups.${group}`)}</p>
                {items.map((item) => (
                  <button
                    key={item.section}
                    onClick={() => setActiveSection(item.section)}
                    aria-current={activeSection === item.section ? "page" : undefined}
                    className={`md:w-full shrink-0 whitespace-nowrap flex items-center gap-3 px-3 md:px-4 py-2 md:py-2.5 text-sm rounded-md md:rounded-none transition-colors relative ${
                      activeSection === item.section
                        ? "bg-sidebar-accent text-sidebar-accent-foreground font-semibold md:shadow-[inset_3px_0_0_hsl(var(--sidebar-primary))]"
                        : "text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground"
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                    {item.section === "deletion-requests" && pendingCount > 0 && (
                      <span className="ml-auto bg-warning text-warning-foreground text-xs rounded-full px-1.5 py-0.5 font-bold">
                        {pendingCount}
                      </span>
                    )}
                    {item.section === "domain-requests" && pendingDomainCount > 0 && (
                      <span className="ml-auto bg-warning text-warning-foreground text-xs rounded-full px-1.5 py-0.5 font-bold">
                        {pendingDomainCount}
                      </span>
                    )}
                    {item.section === "school-requests" && pendingSchoolRequestCount > 0 && (
                      <span className="ml-auto bg-warning text-warning-foreground text-xs rounded-full px-1.5 py-0.5 font-bold">
                        {pendingSchoolRequestCount}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            );
          })}
          {/* Writing to owners, admins and anyone else, and the procedures (super admins only). */}
          {isSuper && (
            <div className="flex md:block gap-1 md:mb-4">
              <p className="hidden md:block text-[11px] text-sidebar-foreground/50 font-semibold uppercase tracking-wider px-4 py-2">{t("superAdmin.groups.COMMUNICATION")}</p>
              {([["/chat", "chat", MessageSquare], ["/messages", "messages", Mail], ["/sops", "sops", BookOpenCheck]] as const).map(([href, key, Icon]) => (
                <Link key={href} href={href}>
                  <a data-testid={`console-${key}`} className="md:w-full shrink-0 whitespace-nowrap flex items-center gap-3 px-3 md:px-4 py-2 md:py-2.5 text-sm rounded-md md:rounded-none text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground transition-colors">
                    <Icon size={16} />
                    <span>{t(`nav.${key}`)}</span>
                  </a>
                </Link>
              ))}
            </div>
          )}
        </nav>
        <div className="hidden md:block p-4 border-t border-sidebar-border space-y-1">
          {isSuper && !!user?.schoolId && (
            <Link href="/dashboard/admin">
              <a className="flex items-center gap-2 py-1.5 text-sidebar-foreground/70 hover:text-sidebar-accent-foreground text-sm transition-colors w-full">
                <ArrowLeftRight size={16} />
                {t("superAdmin.backToRegularDashboard")}
              </a>
            </Link>
          )}
          <button
            onClick={() => signOut?.()}
            className="flex items-center gap-2 py-1.5 text-sidebar-foreground/70 hover:text-destructive text-sm transition-colors w-full"
          >
            <LogOut size={16} />
            {t("superAdmin.signOut")}
          </button>
        </div>
      </aside>

      {/* Main */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Header */}
        <header className="bg-card border-b border-border px-4 md:px-6 py-3 flex items-center gap-2 flex-shrink-0">
          {/* English shows the section id title-cased by CSS; other languages get a written title. */}
          <div className="min-w-0">
            <h1 className={`text-lg font-semibold text-foreground tracking-tight ${getLocale() === "en" ? "capitalize" : ""}`}>
              {t(`superAdmin.sectionTitles.${activeSection}`)}
            </h1>
            {!isSuper && <p className="text-xs text-muted-foreground md:hidden">{t("superAdmin.team.roleName")}</p>}
          </div>
          <button
            onClick={() => {
              if (activeSection === "dashboard") fetchDashboard();
              if (activeSection === "analytics") {
                fetchAnalytics();
                setAnalyticsRefresh((n) => n + 1);
              }
              if (activeSection === "schools" || activeSection === "school-assist") fetchSchools();
              if (activeSection === "school-requests") fetchSchoolRequests();
              if (activeSection === "users") fetchUsers();
              if (activeSection === "deletion-requests") fetchDeletionRequests();
              if (activeSection === "domain-requests") fetchDomainRequests();
              if (activeSection === "subscriptions") fetchSubscriptions();
              if (activeSection === "usage") fetchUsage(usageDays);
              if (activeSection === "archive") fetchArchive();
              if (activeSection === "audit-log") fetchAuditLogs();
              if (activeSection === "platform-settings") fetchSettings();
              if (activeSection === "platform-team") setTeamRefresh((n) => n + 1);
            }}
            aria-label={t("superAdmin.refresh")}
            title={t("superAdmin.refresh")}
            className="ml-auto p-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          >
            <RefreshCw size={16} />
          </button>
          {isSuper && <NotificationBell />}
          <ProfileMenu />
        </header>

        {/* Content */}
        <main className="flex-1 overflow-y-auto p-4 md:p-6 bg-background">

          {/* DASHBOARD */}
          {activeSection === "dashboard" && (
            <div>
              {dashboardLoading && <LoadingStats className="mb-6" />}
              {dashboardData && (
                <>
                  {/* Big stats */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
                    <StatCard icon={<Building2 size={24} />} color="text-primary bg-primary/10" label={t("superAdmin.totalSchools")} value={dashboardData.totalSchools} />
                    <StatCard icon={<Users size={24} />} color="text-success bg-success/10" label={t("superAdmin.totalUsers")} value={dashboardData.totalUsers} />
                    <StatCard icon={<BookOpen size={24} />} color="text-foreground bg-gold/20" label={t("superAdmin.activeCourses")} value={dashboardData.activeCourses} />
                    <StatCard icon={<AlertTriangle size={24} />} color="text-warning bg-warning/10" label={t("superAdmin.pendingDeletions")} value={dashboardData.pendingDeletions} />
                  </div>

                  {/* Smaller stats */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
                    {[
                      { label: t("superAdmin.newSchoolsThisMonth"), value: dashboardData.newSchoolsThisMonth },
                      { label: t("superAdmin.newUsersThisMonth"), value: dashboardData.newUsersThisMonth },
                      { label: t("superAdmin.activeSchools"), value: dashboardData.activeSchools },
                      { label: t("superAdmin.schoolsInArchive"), value: dashboardData.archivedSchools },
                    ].map((s) => (
                      <div key={s.label} className="bg-card rounded-lg p-4 border border-border">
                        <p className="text-xs text-muted-foreground">{s.label}</p>
                        <p className="text-2xl font-bold text-foreground mt-1">{s.value}</p>
                      </div>
                    ))}
                  </div>

                  {/* Recent signups */}
                  <div className="bg-card rounded-lg border border-border mb-6">
                    <div className="px-4 py-3 border-b border-border">
                      <h2 className="font-semibold text-foreground">{t("superAdmin.recentSignUps")}</h2>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-muted-foreground border-b border-border">
                            <th className="text-left px-4 py-2">{t("superAdmin.name")}</th>
                            <th className="text-left px-4 py-2">{t("superAdmin.role")}</th>
                            <th className="text-left px-4 py-2">{t("superAdmin.school")}</th>
                            <th className="text-left px-4 py-2">{t("superAdmin.joined")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {dashboardData.recentSignups.map((u) => (
                            <tr key={u.id} className="border-b border-border/60 hover:bg-muted/30">
                              <td className="px-4 py-2 text-foreground">{u.name}</td>
                              <td className="px-4 py-2">
                                <span className={`text-xs px-2 py-0.5 rounded-full ${ROLE_COLORS[u.role] ?? "bg-muted text-foreground/80"}`}>{codeLabel(u.role)}</span>
                              </td>
                              <td className="px-4 py-2 text-foreground/80">{u.school}</td>
                              <td className="px-4 py-2 text-muted-foreground">{formatDate(u.joined)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Quick actions */}
                  <div className="sq-wrap-buttons flex flex-wrap gap-3">
                    {canSee("deletion-requests") && (
                    <Button
                      onClick={() => setActiveSection("deletion-requests")}
                      className="bg-warning hover:bg-warning/90 text-warning-foreground relative"
                    >
                      {t("superAdmin.viewDeletionRequests")}
                      {dashboardData.pendingDeletions > 0 && (
                        <span className="ml-2 bg-warning text-warning-foreground text-xs rounded-full px-1.5 py-0.5">{dashboardData.pendingDeletions}</span>
                      )}
                    </Button>
                    )}
                    {canSee("archive") && (
                    <Button onClick={() => setActiveSection("archive")} variant="outline" className="border-input text-foreground/80 hover:bg-muted">
                      {t("superAdmin.viewArchivedSchools")}
                    </Button>
                    )}
                    {canSee("platform-settings") && (
                    <Button onClick={() => setActiveSection("platform-settings")} variant="outline" className="border-input text-foreground/80 hover:bg-muted">
                      {t("superAdmin.platformSettings")}
                    </Button>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* ANALYTICS */}
          {activeSection === "analytics" && (
            <div className="space-y-8">
              <PlatformAnalytics apiFetch={apiFetch} refreshKey={analyticsRefresh} />
              <h2 className="font-semibold text-foreground text-base border-t border-border pt-6">{t("superAdmin.pa.growthHeading")}</h2>
              {analyticsLoading && <LoadingRows />}
              {analyticsData && (
                <div className="space-y-6">
                  {/* Schools Growth */}
                  <div className="bg-card rounded-lg border border-border p-4">
                    <h2 className="font-semibold text-foreground mb-4">{t("superAdmin.schoolsGrowth")}</h2>
                    <ResponsiveContainer width="100%" height={220}>
                      <BarChart data={analyticsData.schoolsGrowth}>
                        <XAxis dataKey="month" stroke="hsl(var(--muted-foreground))" />
                        <YAxis stroke="hsl(var(--muted-foreground))" />
                        <Tooltip contentStyle={{ backgroundColor: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", color: "hsl(var(--popover-foreground))", borderRadius: 8 }} />
                        <Bar dataKey="count" fill="hsl(var(--chart-1))" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Users Growth */}
                  <div className="bg-card rounded-lg border border-border p-4">
                    <h2 className="font-semibold text-foreground mb-4">{t("superAdmin.usersGrowth")}</h2>
                    <ResponsiveContainer width="100%" height={220}>
                      <LineChart data={analyticsData.usersGrowth}>
                        <XAxis dataKey="month" stroke="hsl(var(--muted-foreground))" />
                        <YAxis stroke="hsl(var(--muted-foreground))" />
                        <Tooltip contentStyle={{ backgroundColor: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", color: "hsl(var(--popover-foreground))", borderRadius: 8 }} />
                        <Legend />
                        <Line type="monotone" dataKey="students" name={t("superAdmin.legend.students")} stroke="hsl(var(--chart-1))" strokeWidth={2} dot={false} />
                        <Line type="monotone" dataKey="teachers" name={t("superAdmin.legend.teachers")} stroke="hsl(var(--chart-2))" strokeWidth={2} dot={false} />
                        <Line type="monotone" dataKey="admins" name={t("superAdmin.legend.admins")} stroke="hsl(var(--chart-3))" strokeWidth={2} dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Top Schools */}
                  <div className="bg-card rounded-lg border border-border p-4">
                    <h2 className="font-semibold text-foreground mb-4">{t("superAdmin.topSchoolsByEnrollment")}</h2>
                    <div className="space-y-3">
                      {analyticsData.topSchools.map((s) => {
                        const max = Math.max(...analyticsData.topSchools.map((x) => x.students));
                        const pct = max > 0 ? (s.students / max) * 100 : 0;
                        return (
                          <div key={s.name} className="flex items-center gap-3">
                            <span className="text-sm text-foreground/80 w-40 truncate">{s.name}</span>
                            <div className="flex-1 h-4 bg-muted rounded-full overflow-hidden">
                              <div className="h-full bg-primary rounded-full" style={{ width: `${pct}%` }} />
                            </div>
                            <span className="text-sm text-foreground w-12 text-right">{s.students}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Application Stats */}
                  <div className="bg-card rounded-lg border border-border p-4">
                    <h2 className="font-semibold text-foreground mb-4">{t("superAdmin.applicationStats")}</h2>
                    <div className="flex gap-6">
                      <div className="text-center">
                        <p className="text-3xl font-bold text-success">{analyticsData.applicationStats.approved}</p>
                        <p className="text-sm text-muted-foreground mt-1">{t("superAdmin.approved")}</p>
                      </div>
                      <div className="text-center">
                        <p className="text-3xl font-bold text-destructive">{analyticsData.applicationStats.rejected}</p>
                        <p className="text-sm text-muted-foreground mt-1">{t("superAdmin.rejected")}</p>
                      </div>
                      <div className="text-center">
                        <p className="text-3xl font-bold text-warning">{analyticsData.applicationStats.pending}</p>
                        <p className="text-sm text-muted-foreground mt-1">{t("superAdmin.pending")}</p>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SCHOOLS */}
          {activeSection === "schools" && (
            <div>
              <div className="flex flex-wrap gap-3 mb-4">
                <Input
                  placeholder={t("superAdmin.searchSchoolsOrOwner")}
                  aria-label={t("superAdmin.searchSchoolsOrOwner")}
                  value={schoolSearch}
                  onChange={(e) => setSchoolSearch(e.target.value)}
                  className="w-full sm:w-64 bg-card border-border text-foreground placeholder:text-muted-foreground"
                />
                <select
                  aria-label={t("superAdmin.status")}
                  value={schoolStatusFilter}
                  onChange={(e) => setSchoolStatusFilter(e.target.value)}
                  className="bg-card border border-input text-foreground rounded-md px-3 py-2 text-sm"
                >
                  <option value="all">{t("superAdmin.allStatus")}</option>
                  <option value="active">{t("superAdmin.active")}</option>
                  <option value="inactive">{t("superAdmin.inactive")}</option>
                </select>
                {isSuper && (
                  <Button variant="outline" onClick={() => void sendOwnerCodes()} disabled={sendingOwnerCodes} className="sm:ml-auto" data-testid="send-owner-codes">
                    {sendingOwnerCodes ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Mail className="mr-2 h-4 w-4" aria-hidden="true" />}
                    {t("superAdmin.sendOwnerCodes")}
                  </Button>
                )}
              </div>
              {schoolsLoading && <LoadingRows />}
              <div className="bg-card rounded-lg border border-border overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-muted-foreground border-b border-border bg-background/50">
                      <th className="text-left px-4 py-3 sticky left-0 z-10 bg-card min-w-[15rem]">{t("superAdmin.schoolName")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.createdBy")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.creatorEmail")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.users")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.courses")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.payments")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.status")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.created")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSchools.map((school) => (
                      <Fragment key={school.id}>
                        <tr className="border-b border-border/60 hover:bg-muted/30">
                          <td className="px-4 py-3 sticky left-0 z-10 bg-card min-w-[15rem]">
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-foreground font-medium break-words">{school.name}</span>
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-8 shrink-0 gap-1 border-input text-xs"
                                    aria-label={t("superAdmin.actionsFor", { name: school.name })}
                                    data-testid={`school-actions-${school.id}`}
                                  >
                                    {t("superAdmin.actions")} <ChevronDown size={12} />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-60">
                                  <DropdownMenuLabel className="truncate">{school.name}</DropdownMenuLabel>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem onSelect={() => setExpandedSchool(expandedSchool === school.id ? null : school.id)}>
                                    <Eye size={14} className="mr-2" />
                                    {expandedSchool === school.id ? t("superAdmin.hide") : t("superAdmin.view")}
                                  </DropdownMenuItem>
                                  {isSuper && (
                                  <DropdownMenuItem onSelect={() => setAssistSchool(school)} data-testid={`school-assist-${school.id}`}>
                                    <LifeBuoy size={14} className="mr-2" />
                                    {t("superAdmin.assist.action")}
                                  </DropdownMenuItem>
                                  )}
                                  {isSuper && school.ownerId && (
                                    <MessagePersonMenuItem target={{ id: school.ownerId, name: school.owner, role: "admin" }} label={t("superAdmin.messageOwner")} />
                                  )}
                                  {can("schools.view_inside") && (
                                  <DropdownMenuItem
                                    onSelect={() => void handleViewSchool(school.id)}
                                    disabled={openingViewId !== null}
                                    data-testid={`school-view-inside-${school.id}`}
                                  >
                                    <ScanEye size={14} className="mr-2" />
                                    {openingViewId === school.id ? t("superAdmin.viewOnly.opening") : t("superAdmin.viewOnly.action")}
                                  </DropdownMenuItem>
                                  )}
                                  {can("schools.features") && (
                                  <DropdownMenuItem onSelect={() => openFeatureFlags(school.id, school.name)}>
                                    <ToggleLeft size={14} className="mr-2" />
                                    {t("superAdmin.features")}
                                  </DropdownMenuItem>
                                  )}
                                  {can("schools.toggle_active") && (
                                  <DropdownMenuItem onSelect={() => setToggleSchoolDialog(school)} data-testid={`school-toggle-${school.id}`}>
                                    <Power size={14} className="mr-2" />
                                    {school.status === "active" ? t("superAdmin.deactivate") : t("superAdmin.activate")}
                                  </DropdownMenuItem>
                                  )}
                                  {isSuper && (
                                  <DropdownMenuItem onSelect={() => setOwnershipDialog({ id: school.id, name: school.name })} data-testid={`school-ownership-${school.id}`}>
                                    <KeyRound size={14} className="mr-2" />
                                    {t("ownership.support.menu")}
                                  </DropdownMenuItem>
                                  )}
                                  {(isSuper || can("schools.archive")) && <DropdownMenuSeparator />}
                                  {/* Permanent delete is super admin only; archiving can be granted. */}
                                  {!isSuper && !can("schools.archive") ? null : school.students === 0 && school.teachers === 0 && school.courses === 0 && isSuper ? (
                                    <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => { setSchoolConfirmText(""); setQuickDeleteDialog({ id: school.id, name: school.name }); }}>
                                      <Trash2 size={14} className="mr-2" />
                                      {t("superAdmin.delete")}
                                    </DropdownMenuItem>
                                  ) : (
                                    <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => { setSchoolConfirmText(""); setDirectDeleteDialog({ id: school.id, name: school.name }); }}>
                                      <Archive size={14} className="mr-2" />
                                      {t("superAdmin.deleteArchive")}
                                    </DropdownMenuItem>
                                  )}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-foreground/80">{school.owner}</td>
                          <td className="px-4 py-3 text-foreground/80">
                            {school.ownerEmail ? (
                              <a href={`mailto:${school.ownerEmail}`} className="text-primary hover:underline font-mono text-xs max-md:inline-flex max-md:min-h-10 max-md:items-center">
                                {school.ownerEmail}
                              </a>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                            {school.ownerEmailVerified === true && (
                              <span className="mt-0.5 flex items-center gap-1 text-xs font-medium text-success" data-testid="owner-email-verified">
                                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> {t("superAdmin.emailVerified")}
                              </span>
                            )}
                            {school.ownerEmailVerified === false && (
                              <span className="mt-0.5 block text-xs text-warning" data-testid="owner-email-unverified">{t("superAdmin.ownerEmailNotVerified")}</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-foreground/80">
                            <p className="text-foreground font-medium">{t("superAdmin.totalCount", { count: school.totalUsers ?? 0 })}</p>
                            <p className="text-muted-foreground text-xs">
                              {Object.entries(school.roleCounts ?? {})
                                .map(([role, count]) => `${codeLabel(role)}: ${count}`)
                                .join(", ") || t("superAdmin.noUsersYet")}
                            </p>
                          </td>
                          <td className="px-4 py-3 text-foreground/80">{school.courses}</td>
                          <td className="px-4 py-3">
                            <span
                              className={`text-xs px-2 py-0.5 rounded-full ${
                                school.stripeConnectStatus === "connected"
                                  ? "bg-success/10 text-success"
                                  : school.stripeConnectStatus === "pending" || school.stripeConnectStatus === "restricted"
                                  ? "bg-warning/10 text-warning"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {school.stripeConnectStatus === "connected"
                                ? t("superAdmin.connected")
                                : school.stripeConnectStatus === "pending"
                                ? t("superAdmin.pending")
                                : school.stripeConnectStatus === "restricted"
                                ? t("superAdmin.restricted")
                                : t("superAdmin.notConnected")}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <span className={`text-xs px-2 py-0.5 rounded-full ${school.status === "active" ? "bg-success/10 text-success" : "bg-muted text-muted-foreground"}`}>
                              {school.status === "active" ? t("superAdmin.active") : t("superAdmin.inactive")}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                            {formatDate(school.created)}{" "}
                            <span className="text-muted-foreground">{formatTime(school.created)}</span>
                          </td>
                        </tr>
                        {expandedSchool === school.id && (
                          <tr className="bg-background/60">
                            <td colSpan={8} className="px-6 py-4">
                              <div className="grid grid-cols-2 gap-4 text-sm">
                                <div>
                                  <p className="text-muted-foreground text-xs mb-1">{t("superAdmin.schoolId")}</p>
                                  <p className="text-foreground font-mono">{school.id}</p>
                                </div>
                                <div>
                                  <p className="text-muted-foreground text-xs mb-1">{t("superAdmin.createdBy")}</p>
                                  <p className="text-foreground">{school.owner}</p>
                                  <p className="text-muted-foreground text-xs mt-0.5">
                                    {t("superAdmin.theAccountThatOriginallyCreatedThis")}
                                  </p>
                                </div>
                                <div>
                                  <p className="text-muted-foreground text-xs mb-1">{t("superAdmin.creatorEmail")}</p>
                                  {school.ownerEmail ? (
                                    <a href={`mailto:${school.ownerEmail}`} className="text-primary hover:underline max-md:inline-flex max-md:min-h-10 max-md:items-center">
                                      {school.ownerEmail}
                                    </a>
                                  ) : (
                                    <p className="text-muted-foreground">{t("superAdmin.notAvailable")}</p>
                                  )}
                                </div>
                                <div>
                                  <p className="text-muted-foreground text-xs mb-1">{t("superAdmin.created")}</p>
                                  <p className="text-foreground">{formatDateTime(school.created)}</p>
                                </div>
                                <div className="col-span-2">
                                  <p className="text-muted-foreground text-xs mb-1">{t("superAdmin.usersTotal", { count: school.totalUsers ?? 0 })}</p>
                                  <div className="flex flex-wrap gap-1.5">
                                    {Object.entries(school.roleCounts ?? {}).length === 0 && (
                                      <span className="text-muted-foreground text-xs">{t("superAdmin.noUsersYet2")}</span>
                                    )}
                                    {Object.entries(school.roleCounts ?? {}).map(([role, count]) => (
                                      <span key={role} className="text-xs px-2 py-0.5 rounded-full bg-muted text-foreground">
                                        {codeLabel(role)}: {count}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                                {school.details && Object.entries(school.details).map(([k, v]) => (
                                  <div key={k}>
                                    <p className="text-muted-foreground text-xs mb-1 capitalize">{k.replace(/_/g, " ")}</p>
                                    <p className="text-foreground">{String(v)}</p>
                                  </div>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
                {filteredSchools.length === 0 && !schoolsLoading && (
                  <EmptyState compact icon={Building2} title={t("superAdmin.noSchoolsFound")} description={t("superAdmin.tryADifferentSearchOrFilter")} className="m-4" />
                )}
              </div>
            </div>
          )}

          {/* SCHOOL REQUESTS */}
          {activeSection === "school-requests" && (
            <div>
              {schoolRequestsLoading && <LoadingRows />}
              <div className="bg-card rounded-lg border border-border overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-muted-foreground border-b border-border bg-background/50">
                      <th className="text-left px-4 py-3">{t("superAdmin.suggestedSchoolName")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.requester")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.contact")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.reasonGoal")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.status")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.requestedAt")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.actions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {schoolRequests.map((r) => (
                      <tr key={r.id} className="border-b border-border/60 hover:bg-muted/30 align-top">
                        <td className="px-4 py-3 text-foreground">
                          <p className="font-medium">{r.suggestedSchoolName}</p>
                          {r.requestedSlug && <p className="mt-0.5 font-mono text-xs text-muted-foreground">/{r.requestedSlug}</p>}
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {[
                              r.country,
                              r.expectedStudents != null ? t("superAdmin.requestStudents", { count: r.expectedStudents }) : null,
                              r.defaultLocale ? r.defaultLocale.toUpperCase() : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                          {r.website && (
                            <a href={r.website} target="_blank" rel="noreferrer noopener" className="text-xs text-primary hover:underline break-all">
                              {r.website}
                            </a>
                          )}
                        </td>
                        <td className="px-4 py-3 text-foreground/80">{r.requesterName}</td>
                        <td className="px-4 py-3 text-foreground/80">
                          <div className="flex flex-col gap-0.5">
                            {r.requesterEmail && (
                              <a href={`mailto:${r.requesterEmail}`} className="text-primary hover:underline text-xs font-mono max-md:inline-flex max-md:min-h-10 max-md:items-center">
                                {r.requesterEmail}
                              </a>
                            )}
                            {r.emailVerifiedAt ? (
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-success" data-testid="request-email-verified">
                                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> {t("superAdmin.emailVerified")}
                              </span>
                            ) : (
                              <span className="flex flex-wrap items-center gap-2 text-xs text-warning" data-testid="request-email-unverified">
                                {t("superAdmin.emailNotVerified")}
                                {r.status === "pending" && (
                                  <button
                                    type="button"
                                    className="rounded border border-border px-2 py-0.5 text-foreground hover:bg-muted disabled:opacity-60"
                                    onClick={() => void sendRequestCode(r.id)}
                                    disabled={sendingRequestCode === r.id}
                                    data-testid="request-send-code"
                                  >
                                    {t("superAdmin.sendCode")}
                                  </button>
                                )}
                              </span>
                            )}
                            {r.requesterPhone && <span className="text-xs text-muted-foreground">{r.requesterPhone}</span>}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-muted-foreground max-w-xs">{r.reason || "—"}</td>
                        <td className="px-4 py-3">
                          <StatusBadge status={r.status} />
                        </td>
                        <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">{formatDateTime(r.createdAt)}</td>
                        <td className="px-4 py-3">
                          {r.status === "pending" && (
                            <div className="flex gap-2">
                              <Button
                                size="sm"
                                className="h-7 text-xs bg-success hover:bg-success/90 text-success-foreground"
                                onClick={() => {
                                  setApproveName(r.suggestedSchoolName);
                                  setApproveSlug(r.requestedSlug ?? "");
                                  setApproveSchoolRequestDialog(r);
                                }}
                              >
                                {t("superAdmin.approve")}
                              </Button>
                              <Button
                                size="sm"
                                className="h-7 text-xs bg-destructive/10 hover:bg-destructive/90 text-destructive border border-destructive"
                                onClick={() => setRejectSchoolRequestDialog(r)}
                              >
                                {t("superAdmin.reject")}
                              </Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {schoolRequests.length === 0 && !schoolRequestsLoading && (
                  <p className="text-muted-foreground text-sm text-center py-8">{t("superAdmin.noSchoolRequests")}</p>
                )}
              </div>
            </div>
          )}

          {/* ALL USERS */}
          {activeSection === "users" && (
            <div>
              <div className="flex flex-wrap gap-3 mb-4">
                <Input
                  placeholder={t("superAdmin.searchUsers")}
                  aria-label={t("superAdmin.searchUsers")}
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  className="w-full sm:w-64 bg-card border-border text-foreground placeholder:text-muted-foreground"
                />
                <select
                  aria-label={t("superAdmin.role")}
                  value={userRoleFilter}
                  onChange={(e) => setUserRoleFilter(e.target.value)}
                  className="bg-card border border-input text-foreground rounded-md px-3 py-2 text-sm"
                >
                  <option value="all">{t("superAdmin.allRoles")}</option>
                  <option value="super_admin">{t("superAdmin.superAdmin")}</option>
                  <option value="platform_supervisor">{t("superAdmin.team.roleName")}</option>
                  <option value="admin">{t("superAdmin.admin")}</option>
                  <option value="teacher">{t("superAdmin.teacher")}</option>
                  <option value="staff">{t("superAdmin.staff")}</option>
                  <option value="student">{t("superAdmin.student")}</option>
                  <option value="parent">{t("superAdmin.parent")}</option>
                </select>
                <select
                  aria-label={t("superAdmin.school")}
                  value={userSchoolFilter}
                  onChange={(e) => setUserSchoolFilter(e.target.value)}
                  className="bg-card border border-input text-foreground rounded-md px-3 py-2 text-sm"
                >
                  <option value="all">{t("superAdmin.allSchools")}</option>
                  {uniqueSchools.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              {usersLoading && <LoadingRows />}
              <div className="bg-card rounded-lg border border-border overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-muted-foreground border-b border-border bg-background/50">
                      <th className="text-left px-4 py-3">{t("superAdmin.name")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.email")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.role")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.school")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.joined")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.actions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredUsers.map((user) => (
                      <tr key={user.id} className={`border-b border-border/60 hover:bg-muted/30 ${user.suspended ? "opacity-60" : ""}`}>
                        <td className="px-4 py-3 text-foreground">{user.name}</td>
                        <td className="px-4 py-3 text-foreground/80 font-mono text-xs">{user.email}</td>
                        <td className="px-4 py-3">
                          <span className={`text-xs px-2 py-0.5 rounded-full ${ROLE_COLORS[user.role] ?? "bg-muted text-foreground/80"}`}>{codeLabel(user.role)}</span>
                        </td>
                        <td className="px-4 py-3 text-foreground/80">{user.school}</td>
                        <td className="px-4 py-3 text-muted-foreground">{formatDate(user.joined)}</td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2 flex-wrap">
                            {isSuper && <MessagePersonButton target={{ id: user.id, name: user.name, role: user.role, isSuspended: user.suspended }} iconOnly />}
                            {/* Platform staff (super admins, supervisors) are managed by super admins only;
                                supervisors are managed from Platform team. */}
                            {can("users.change_role") && user.role !== "platform_supervisor" && (isSuper || user.role !== "super_admin") && (
                            <select
                              defaultValue={user.role}
                              aria-label={t("superAdmin.role")}
                              className="bg-muted border border-input text-foreground rounded px-2 py-1 text-xs"
                              onChange={(e) => setChangeRoleUser({ user, role: e.target.value })}
                            >
                              {isSuper && <option value="super_admin">{t("superAdmin.codes.super_admin")}</option>}
                              <option value="admin">{t("superAdmin.codes.admin")}</option>
                              <option value="teacher">{t("superAdmin.codes.teacher")}</option>
                              <option value="student">{t("superAdmin.codes.student")}</option>
                            </select>
                            )}
                            {isSuper && (user.role === "teacher" || user.role === "staff" || user.role === "student" || user.role === "admin") && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs border-input text-primary hover:bg-primary/20"
                                disabled={viewingAsId === user.id}
                                onClick={() => handleViewAs(user)}
                              >
                                {viewingAsId === user.id ? t("superAdmin.switching") : t("superAdmin.viewAs")}
                              </Button>
                            )}
                            {can("users.suspend") && (isSuper || (user.role !== "super_admin" && user.role !== "platform_supervisor")) && (
                            <Button
                              size="sm"
                              variant="outline"
                              className={`h-7 text-xs border-input ${user.suspended ? "text-success hover:bg-success/20" : "text-warning hover:bg-warning/20"}`}
                              onClick={() => handleSuspendUser(user)}
                            >
                              {user.suspended ? t("superAdmin.unsuspend") : t("superAdmin.suspend")}
                            </Button>
                            )}
                            {isSuper && (
                            <Button
                              size="sm"
                              className="h-7 text-xs bg-destructive/10 hover:bg-destructive/90 text-destructive border border-destructive"
                              onClick={() => setDeleteUserDialog(user)}
                            >
                              {t("superAdmin.delete")}
                            </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {filteredUsers.length === 0 && !usersLoading && (
                  <div data-testid={userSearchReady ? "people-none" : "people-search-hint"}>
                    {userSearchReady ? (
                      <EmptyState compact icon={Users} title={t("superAdmin.noUsersFound")} description={t("superAdmin.tryADifferentSearchOrFilter")} className="m-4" />
                    ) : (
                      <EmptyState compact icon={Users} title={t("records.people.hint")} description={t("records.people.hintBody")} className="m-4" />
                    )}
                  </div>
                )}
              </div>
              {moreUsers && <p className="mt-2 text-xs text-muted-foreground">{t("records.people.more")}</p>}
            </div>
          )}

          {/* DELETION REQUESTS */}
          {activeSection === "deletion-requests" && (
            <div>
              {deletionLoading && <LoadingRows />}
              <div className="bg-card rounded-lg border border-border overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-muted-foreground border-b border-border bg-background/50">
                      <th className="text-left px-4 py-3">{t("superAdmin.school")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.requester")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.reason")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.status")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.requestedAt")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.actions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deletionRequests.map((req) => (
                      <tr key={req.id} className="border-b border-border/60 hover:bg-muted/30">
                        <td className="px-4 py-3 text-foreground font-medium">{req.school}</td>
                        <td className="px-4 py-3 text-foreground/80">{req.requester}</td>
                        <td className="px-4 py-3 text-muted-foreground max-w-xs truncate">{req.reason}</td>
                        <td className="px-4 py-3">
                          <StatusBadge status={req.status} />
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">{formatDate(req.requestedAt)}</td>
                        <td className="px-4 py-3">
                          <div className="flex gap-2">
                            {req.status === "pending" && (
                              <>
                                <Button size="sm" className="h-7 text-xs bg-success hover:bg-success/90 text-success-foreground" onClick={() => setApproveDialog(req)}>
                                  {t("superAdmin.approve")}
                                </Button>
                                <Button size="sm" className="h-7 text-xs bg-destructive/10 hover:bg-destructive/90 text-destructive border border-destructive" onClick={() => setRejectDialog(req)}>
                                  {t("superAdmin.reject")}
                                </Button>
                              </>
                            )}
                            {req.status === "approved" && can("schools.archive") && (
                              <Button size="sm" className="h-7 text-xs bg-destructive hover:bg-destructive/90 text-destructive-foreground" onClick={() => setExecuteDeletionDialog(req)}>
                                {t("superAdmin.executeDeletion")}
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {deletionRequests.length === 0 && !deletionLoading && (
                  <p className="text-muted-foreground text-sm text-center py-8">{t("superAdmin.noDeletionRequests")}</p>
                )}
              </div>
            </div>
          )}

          {/* SUBSCRIPTIONS */}
          {activeSection === "subscriptions" && (
            <div>
              <p className="text-muted-foreground text-sm mb-4">
                {t("superAdmin.noPaymentProcessorIsConnectedYet")}
              </p>
              {subscriptionsSummary && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                  <div className="bg-card rounded-lg border border-border p-4">
                    <p className="text-xs text-muted-foreground">{t("superAdmin.monthlyRecurringRevenue")}</p>
                    <p className="text-2xl font-bold text-foreground mt-0.5">
                      {formatMoneyCents(subscriptionsSummary.mrr_cents)}
                    </p>
                  </div>
                  <StatCard icon={<CheckCircle size={20} />} color="text-success bg-success/10" label={t("superAdmin.active")} value={subscriptionsSummary.by_status.active ?? 0} />
                  <StatCard icon={<Clock size={20} />} color="text-primary bg-primary/10" label={t("superAdmin.trialing")} value={subscriptionsSummary.by_status.trialing ?? 0} />
                  <StatCard icon={<AlertTriangle size={20} />} color="text-destructive bg-destructive/10" label={t("superAdmin.pastDueCanceled")} value={(subscriptionsSummary.by_status.past_due ?? 0) + (subscriptionsSummary.by_status.canceled ?? 0)} />
                </div>
              )}
              {subscriptionsLoading && <LoadingRows />}
              <div className="bg-card rounded-lg border border-border overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-muted-foreground border-b border-border bg-background/50">
                      <th className="text-left px-4 py-3">{t("superAdmin.school")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.plan")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.status")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.price")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.trialEnds")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.actions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {subscriptionSchools.map((s) => (
                      <tr key={s.id} className="border-b border-border/60 hover:bg-muted/30">
                        <td className="px-4 py-3 text-foreground font-medium">{s.name}</td>
                        <td className="px-4 py-3">
                          <span className="text-xs px-2 py-0.5 rounded-full bg-primary/10 text-primary capitalize">{s.plan}</span>
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge status={s.subscription_status} />
                        </td>
                        <td className="px-4 py-3 text-foreground/80">{t("superAdmin.perMonth", { amount: formatMoneyCents(s.billing_amount_cents) })}</td>
                        <td className="px-4 py-3 text-muted-foreground">{s.trial_ends_at ? formatDate(s.trial_ends_at) : "—"}</td>
                        <td className="px-4 py-3">
                          {can("subscriptions.manage") && (
                          <Button size="sm" variant="outline" className="h-7 text-xs border-input text-foreground/80 hover:bg-muted" onClick={() => openEditSubscription(s)}>
                            {t("superAdmin.edit")}
                          </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {subscriptionSchools.length === 0 && !subscriptionsLoading && (
                  <EmptyState compact icon={Building2} title={t("superAdmin.noSchoolsYet")} className="m-4" />
                )}
              </div>
            </div>
          )}

          {/* DOMAIN REQUESTS */}
          {activeSection === "domain-requests" && (
            <div>
              <p className="text-muted-foreground text-sm mb-4">
                {t("superAdmin.whenASchoolAdminSubmitsA")}
              </p>
              {domainRequestsLoading && <LoadingRows />}
              <div className="bg-card rounded-lg border border-border overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-muted-foreground border-b border-border bg-background/50">
                      <th className="text-left px-4 py-3">{t("superAdmin.school")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.domain")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.status")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.requestedAt")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.actions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {domainRequests.map((req) => (
                      <tr key={req.schoolId} className="border-b border-border/60 hover:bg-muted/30">
                        <td className="px-4 py-3 text-foreground font-medium">{req.schoolName}</td>
                        <td className="px-4 py-3 text-foreground/80 font-mono">{req.domain}</td>
                        <td className="px-4 py-3">
                          <StatusBadge status={req.status} />
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">
                          {req.requestedAt ? formatDate(req.requestedAt) : "—"}
                        </td>
                        <td className="px-4 py-3">
                          {req.status === "requested" && (
                            <Button
                              size="sm"
                              className="h-7 text-xs bg-success hover:bg-success/90 text-success-foreground"
                              disabled={approvingDomainId === req.schoolId}
                              onClick={() => handleApproveDomain(req.schoolId)}
                            >
                              {approvingDomainId === req.schoolId ? t("superAdmin.approving") : t("superAdmin.approve")}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {domainRequests.length === 0 && !domainRequestsLoading && (
                  <p className="text-muted-foreground text-sm text-center py-8">{t("superAdmin.noDomainRequests")}</p>
                )}
              </div>
            </div>
          )}

          {/* USAGE & COSTS */}
          {activeSection === "usage" && (
            <div>
              <div className="flex flex-wrap items-center gap-3 mb-4">
                <p className="text-muted-foreground text-sm">
                  {t("superAdmin.usageNote")}
                </p>
                <select
                  aria-label={t("superAdmin.usageCosts")}
                  value={usageDays}
                  onChange={(e) => { setUsageDays(e.target.value); fetchUsage(e.target.value); }}
                  className="ml-auto bg-card border border-input text-foreground rounded-md px-3 py-2 text-sm"
                >
                  <option value="7">{t("superAdmin.last7Days")}</option>
                  <option value="30">{t("superAdmin.last30Days")}</option>
                  <option value="90">{t("superAdmin.last90Days")}</option>
                </select>
              </div>

              {usageLoading && <LoadingRows />}

              <div className="bg-card rounded-lg border border-border overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-muted-foreground border-b border-border bg-background/50">
                      <th className="text-left px-4 py-3">{t("superAdmin.school")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.aiMessages")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.aiTokensInOut")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.estAiCost")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.chatMsgs")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.forumPosts")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.videoCalls")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.tuitionRevenue")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.expenses")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.net")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.actions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usageSchools.map((s) => (
                      <tr key={s.schoolId} className="border-b border-border/60 hover:bg-muted/30">
                        <td className="px-4 py-3 text-foreground font-medium">{s.schoolName}</td>
                        <td className="px-4 py-3 text-foreground/80">{s.aiMessages}</td>
                        <td className="px-4 py-3 text-muted-foreground text-xs">
                          {formatNumber(s.aiInputTokens)} / {formatNumber(s.aiOutputTokens)}
                        </td>
                        <td className="px-4 py-3 text-foreground font-medium">{formatMoneyCents(s.estimatedCostCents)}</td>
                        <td className="px-4 py-3 text-foreground/80">{s.chatMessages}</td>
                        <td className="px-4 py-3 text-foreground/80">{s.forumPosts}</td>
                        <td className="px-4 py-3 text-foreground/80">{s.videoCalls}</td>
                        <td className="px-4 py-3 text-success font-medium">{usageMoney(s, (m) => m.tuitionRevenueCents)}</td>
                        <td className="px-4 py-3 text-destructive">{usageMoney(s, (m) => m.expensesCents)}</td>
                        <td className="px-4 py-3 font-medium">{usageMoney(s, (m) => m.netCents, true)}</td>
                        <td className="px-4 py-3">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs border-input text-foreground/80 hover:bg-muted"
                            onClick={() => openUsageDrilldown(s.schoolId, s.schoolName)}
                          >
                            {t("superAdmin.byUser")}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {usageSchools.length === 0 && !usageLoading && (
                  <p className="text-muted-foreground text-sm text-center py-8">{t("superAdmin.noUsageRecordedInThisPeriod")}</p>
                )}
              </div>
            </div>
          )}

          {/* ARCHIVE */}
          {activeSection === "archive" && (
            <div>
              {archiveLoading && <LoadingRows />}
              <div className="bg-card rounded-lg border border-border overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-muted-foreground border-b border-border bg-background/50">
                      <th className="text-left px-4 py-3">{t("superAdmin.schoolName")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.deletedAt")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.daysRemaining")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.actions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {archive.map((entry) => (
                      <tr key={entry.id} className={`border-b border-border/60 hover:bg-muted/30 ${entry.expired && !entry.owesMoney ? "opacity-50" : ""}`}>
                        <td className="px-4 py-3 text-foreground font-medium">
                          {entry.schoolName}
                          {entry.owesMoney && <span className="block text-xs font-normal text-destructive" data-testid="archive-owes">{t("records.archive.owes")}</span>}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">{formatDate(entry.deletedAt)}</td>
                        <td className="px-4 py-3">
                          {entry.expired ? (
                            <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">{t("superAdmin.expired")}</span>
                          ) : (
                            <span className={`font-semibold ${entry.daysRemaining < 7 ? "text-destructive" : "text-foreground/80"}`}>
                              {t("superAdmin.daysCount", { count: entry.daysRemaining })}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            {(!entry.expired || entry.owesMoney) && (
                              <Button
                                size="sm"
                                className="h-7 text-xs bg-primary hover:bg-primary/90 text-primary-foreground"
                                onClick={() => setRestoreDialog(entry)}
                              >
                                {t("superAdmin.restore")}
                              </Button>
                            )}
                            {!entry.expired && can("schools.view_inside") && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs border-input"
                                onClick={() => void handleViewSchool(entry.schoolId)}
                                disabled={openingViewId !== null}
                                data-testid={`archive-view-inside-${entry.schoolId}`}
                              >
                                <ScanEye size={12} className="mr-1" />
                                {openingViewId === entry.schoolId ? t("superAdmin.viewOnly.opening") : t("superAdmin.viewOnly.actionShort")}
                              </Button>
                            )}
                            {isSuper && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs border-destructive/40 text-destructive hover:bg-destructive/10"
                              onClick={() => {
                                setPurgeConfirm("");
                                setPurgeDialog(entry);
                              }}
                              data-testid="archive-delete-permanently"
                            >
                              {t("superAdmin.purge.button")}
                            </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {archive.length === 0 && !archiveLoading && (
                  <p className="text-muted-foreground text-sm text-center py-8">{t("superAdmin.archiveIsEmpty")}</p>
                )}
              </div>
              {isSuper && (
                <section className="mt-8 space-y-3">
                  <h2 className="text-lg font-semibold text-foreground">{t("records.kept.title")}</h2>
                  <KeptRecordsList of="all" />
                </section>
              )}
            </div>
          )}

          {/* AUDIT LOG */}
          {activeSection === "audit-log" && (
            <div>
              <div className="flex flex-wrap gap-3 mb-4">
                <Input
                  type="date"
                  value={auditDateFrom}
                  onChange={(e) => setAuditDateFrom(e.target.value)}
                  className="bg-card border-border text-foreground w-44"
                />
                <Input
                  type="date"
                  value={auditDateTo}
                  onChange={(e) => setAuditDateTo(e.target.value)}
                  className="bg-card border-border text-foreground w-44"
                />
                <select
                  aria-label={t("superAdmin.action")}
                  value={auditActionFilter}
                  onChange={(e) => setAuditActionFilter(e.target.value)}
                  className="bg-card border border-input text-foreground rounded-md px-3 py-2 text-sm"
                >
                  <option value="all">{t("superAdmin.allActions")}</option>
                  <option value="school_deleted">school_deleted</option>
                  <option value="school_restored">school_restored</option>
                  <option value="user_suspended">user_suspended</option>
                  <option value="user_deleted">user_deleted</option>
                  <option value="settings_updated">settings_updated</option>
                  <option value="school_created">school_created</option>
                  <option value="role_changed">role_changed</option>
                </select>
                <Button onClick={fetchAuditLogs} className="bg-muted hover:bg-muted-foreground/30 text-foreground">
                  {t("superAdmin.applyFilters")}
                </Button>
              </div>
              {auditLoading && <LoadingRows />}
              <div className="bg-card rounded-lg border border-border overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-muted-foreground border-b border-border bg-background/50">
                      <th className="text-left px-4 py-3">{t("superAdmin.actor")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.action")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.target")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.details")}</th>
                      <th className="text-left px-4 py-3">{t("superAdmin.timestamp")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditLogs.map((log) => (
                      <>
                        <tr key={log.id} className="border-b border-border/60 hover:bg-muted/30">
                          <td className="px-4 py-3 text-foreground/80">{log.actor}</td>
                          <td className="px-4 py-3">
                            <span className={`font-mono text-xs ${ACTION_COLORS[log.action] ?? "text-foreground/80"}`}>{log.action}</span>
                          </td>
                          <td className="px-4 py-3 text-foreground/80">{log.target}</td>
                          <td className="px-4 py-3">
                            <button
                              className="text-xs text-primary hover:text-primary"
                              onClick={() => setExpandedAudit(expandedAudit === log.id ? null : log.id)}
                            >
                              {expandedAudit === log.id ? t("superAdmin.hide") : t("superAdmin.show")}
                            </button>
                          </td>
                          <td className="px-4 py-3 text-muted-foreground text-xs">{formatDateTime(log.timestamp)}</td>
                        </tr>
                        {expandedAudit === log.id && (
                          <tr key={`${log.id}-detail`} className="bg-background/60">
                            <td colSpan={5} className="px-6 py-3">
                              <pre className="text-xs text-foreground/80 whitespace-pre-wrap font-mono">{log.details}</pre>
                            </td>
                          </tr>
                        )}
                      </>
                    ))}
                  </tbody>
                </table>
                {auditLogs.length === 0 && !auditLoading && (
                  <EmptyState compact icon={FileText} title={t("superAdmin.noAuditLogsFound")} description={t("superAdmin.tryADifferentSearchOrFilter")} className="m-4" />
                )}
              </div>
            </div>
          )}

          {/* PLATFORM SETTINGS */}
          {activeSection === "platform-settings" && (
            <div>
              {settingsLoading && <LoadingRows />}
              {settings && (
                <div className="space-y-4 max-w-2xl">
                  <SettingNumberCard
                    label={t("superAdmin.maxSchoolsPerAdmin")}
                    value={settings.maxSchoolsPerAdmin}
                    onChange={(v) => setSettings({ ...settings, maxSchoolsPerAdmin: v })}
                    onSave={() => handleSaveSetting("maxSchoolsPerAdmin", settings.maxSchoolsPerAdmin)}
                    saving={savingField === "maxSchoolsPerAdmin"}
                  />
                  <SettingNumberCard
                    label={t("superAdmin.maxStudentsPerSchool")}
                    value={settings.maxStudentsPerSchool}
                    onChange={(v) => setSettings({ ...settings, maxStudentsPerSchool: v })}
                    onSave={() => handleSaveSetting("maxStudentsPerSchool", settings.maxStudentsPerSchool)}
                    saving={savingField === "maxStudentsPerSchool"}
                  />
                  <SettingNumberCard
                    label={t("superAdmin.maxCoursesPerSchool")}
                    value={settings.maxCoursesPerSchool}
                    onChange={(v) => setSettings({ ...settings, maxCoursesPerSchool: v })}
                    onSave={() => handleSaveSetting("maxCoursesPerSchool", settings.maxCoursesPerSchool)}
                    saving={savingField === "maxCoursesPerSchool"}
                  />
                  <div className="bg-card rounded-lg border border-border p-4">
                    <div className="flex items-center justify-between mb-3">
                      <div>
                        <p className="text-foreground font-medium">{t("superAdmin.allowSchoolRegistration")}</p>
                        <p className="text-xs text-muted-foreground mt-0.5">{t("superAdmin.enableOrDisableNewSchoolSign")}</p>
                      </div>
                      <Switch
                        checked={settings.allowSchoolRegistration}
                        onCheckedChange={(v) => setSettings({ ...settings, allowSchoolRegistration: v })}
                      />
                    </div>
                    <Button
                      size="sm"
                      className="bg-primary hover:bg-primary/90 text-primary-foreground"
                      onClick={() => handleSaveSetting("allowSchoolRegistration", settings.allowSchoolRegistration)}
                      disabled={savingField === "allowSchoolRegistration"}
                    >
                      {savingField === "allowSchoolRegistration" ? t("superAdmin.saving") : t("superAdmin.save")}
                    </Button>
                  </div>
                  <div className="bg-card rounded-lg border border-border p-4">
                    <div className="flex items-center justify-between mb-3">
                      <div>
                        <p className="text-foreground font-medium">{t("superAdmin.maintenanceMode")}</p>
                        <p className="text-xs text-muted-foreground mt-0.5">{t("superAdmin.showMaintenancePageToAllUsers")}</p>
                      </div>
                      <Switch
                        checked={settings.maintenanceMode}
                        onCheckedChange={(v) => setSettings({ ...settings, maintenanceMode: v })}
                      />
                    </div>
                    {settings.maintenanceMode && (
                      <textarea
                        value={settings.maintenanceMessage}
                        onChange={(e) => setSettings({ ...settings, maintenanceMessage: e.target.value })}
                        placeholder={t("superAdmin.maintenanceMessageShownToUsers")}
                        rows={3}
                        className="w-full bg-muted border border-input rounded text-foreground text-sm p-2 mb-3 resize-none"
                      />
                    )}
                    <Button
                      size="sm"
                      className="bg-primary hover:bg-primary/90 text-primary-foreground"
                      onClick={() => handleSaveSetting("maintenanceMode", { mode: settings.maintenanceMode, message: settings.maintenanceMessage })}
                      disabled={savingField === "maintenanceMode"}
                    >
                      {savingField === "maintenanceMode" ? t("superAdmin.saving") : t("superAdmin.save")}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ADVANCED SETTINGS */}
          {/* PLATFORM TEAM (super admin only) */}
          {activeSection === "school-assist" && isSuper && <SchoolAssist schools={schools} loading={schoolsLoading} onAssist={setAssistSchool} />}
          {activeSection === "platform-team" && isSuper && <PlatformTeam refreshKey={teamRefresh} />}

          {activeSection === "advanced-settings" && isSuper && (
            <div>
              {advSettingsLoading && <LoadingRows />}
              {advSettings && (
                <div className="space-y-6 max-w-2xl">
                  {/* Integrations status */}
                  <div className="bg-card rounded-lg border border-border p-4">
                    <p className="text-foreground font-medium mb-3 flex items-center gap-2">
                      <Bot size={16} /> {t("superAdmin.integrations")}
                    </p>
                    <div className="flex flex-wrap gap-3">
                      <span className={`text-xs px-3 py-1.5 rounded-full border ${advSettings.integrations.smtpConfigured ? "bg-success/10 text-success border-success/30" : "bg-muted text-muted-foreground border-input"}`}>
                        {t(advSettings.integrations.smtpConfigured ? "superAdmin.integrationConnected" : "superAdmin.integrationNotConfigured", { name: "SMTP" })}
                      </span>
                      <span className={`text-xs px-3 py-1.5 rounded-full border ${advSettings.integrations.stripeConfigured ? "bg-success/10 text-success border-success/30" : "bg-muted text-muted-foreground border-input"}`}>
                        {t(advSettings.integrations.stripeConfigured ? "superAdmin.integrationConnected" : "superAdmin.integrationNotConfigured", { name: "Stripe" })}
                      </span>
                    </div>
                  </div>

                  {/* General */}
                  <div className="bg-card rounded-lg border border-border p-4 space-y-3">
                    <p className="text-foreground font-medium flex items-center gap-2">
                      <SlidersHorizontal size={16} /> {t("superAdmin.general")}
                    </p>
                    <div>
                      <label className="text-xs text-muted-foreground">{t("superAdmin.platformName")}</label>
                      <div className="flex gap-2 mt-1">
                        <Input
                          value={advSettings.platformName}
                          onChange={(e) => setAdvSettings({ ...advSettings, platformName: e.target.value })}
                          className="bg-muted border-input text-foreground"
                        />
                        <Button
                          size="sm"
                          className="bg-primary hover:bg-primary/90 text-primary-foreground shrink-0"
                          onClick={() => handleSaveAdvSetting("platformName", advSettings.platformName)}
                          disabled={savingAdvField === "platformName"}
                        >
                          {savingAdvField === "platformName" ? t("superAdmin.saving") : t("superAdmin.save")}
                        </Button>
                      </div>
                    </div>
                    <div>
                      <label className="text-xs text-muted-foreground">{t("superAdmin.supportEmail")}</label>
                      <div className="flex gap-2 mt-1">
                        <Input
                          value={advSettings.supportEmail}
                          onChange={(e) => setAdvSettings({ ...advSettings, supportEmail: e.target.value })}
                          placeholder={t("superAdmin.supportYourdomainCom")}
                          className="bg-muted border-input text-foreground"
                        />
                        <Button
                          size="sm"
                          className="bg-primary hover:bg-primary/90 text-primary-foreground shrink-0"
                          onClick={() => handleSaveAdvSetting("supportEmail", advSettings.supportEmail)}
                          disabled={savingAdvField === "supportEmail"}
                        >
                          {savingAdvField === "supportEmail" ? t("superAdmin.saving") : t("superAdmin.save")}
                        </Button>
                      </div>
                    </div>
                  </div>

                  {/* Security */}
                  <div className="bg-card rounded-lg border border-border p-4 space-y-3">
                    <p className="text-foreground font-medium flex items-center gap-2">
                      <Lock size={16} /> {t("superAdmin.security")}
                    </p>
                    <SettingNumberCard
                      label={t("superAdmin.sessionTimeoutMinutes0None")}
                      hint={t("superAdmin.idleLockHint")}
                      value={advSettings.sessionTimeoutMinutes}
                      onChange={(v) => setAdvSettings({ ...advSettings, sessionTimeoutMinutes: v })}
                      onSave={() => handleSaveAdvSetting("sessionTimeoutMinutes", advSettings.sessionTimeoutMinutes)}
                      saving={savingAdvField === "sessionTimeoutMinutes"}
                    />
                    <SettingNumberCard
                      label={t("superAdmin.minimumPasswordLength")}
                      value={advSettings.passwordMinLength}
                      onChange={(v) => setAdvSettings({ ...advSettings, passwordMinLength: v })}
                      onSave={() => handleSaveAdvSetting("passwordMinLength", advSettings.passwordMinLength)}
                      saving={savingAdvField === "passwordMinLength"}
                    />
                    <div className="flex items-center justify-between pt-1">
                      <div>
                        <p className="text-foreground text-sm">{t("superAdmin.requireEmailVerification")}</p>
                        <p className="text-xs text-muted-foreground mt-0.5">{t("superAdmin.newAccountsMustVerifyEmailBefore")}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={advSettings.requireEmailVerification}
                          onCheckedChange={(v) => {
                            setAdvSettings({ ...advSettings, requireEmailVerification: v });
                            handleSaveAdvSetting("requireEmailVerification", v);
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Limits */}
                  <div className="bg-card rounded-lg border border-border p-4 space-y-3">
                    <p className="text-foreground font-medium flex items-center gap-2">
                      <UploadCloud size={16} /> {t("superAdmin.limits")}
                    </p>
                    <SettingNumberCard
                      label={t("superAdmin.maxFileUploadSizeMb")}
                      value={advSettings.maxUploadSizeMb}
                      onChange={(v) => setAdvSettings({ ...advSettings, maxUploadSizeMb: v })}
                      onSave={() => handleSaveAdvSetting("maxUploadSizeMb", advSettings.maxUploadSizeMb)}
                      saving={savingAdvField === "maxUploadSizeMb"}
                    />
                    <SettingNumberCard
                      label={t("superAdmin.aiAssistantMessagesPer10Minutes")}
                      value={advSettings.aiMessagesPer10Min}
                      onChange={(v) => setAdvSettings({ ...advSettings, aiMessagesPer10Min: v })}
                      onSave={() => handleSaveAdvSetting("aiMessagesPer10Min", advSettings.aiMessagesPer10Min)}
                      saving={savingAdvField === "aiMessagesPer10Min"}
                    />
                  </div>

                  {/* Default features for new schools */}
                  <div className="bg-card rounded-lg border border-border p-4 space-y-3">
                    <p className="text-foreground font-medium flex items-center gap-2">
                      <ToggleLeft size={16} /> {t("superAdmin.defaultFeatures")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t("superAdmin.defaultFeaturesHint")}
                    </p>
                    <div className="space-y-2">
                      {Object.entries(ADVANCED_FEATURE_LABELS).map(([key, label]) => (
                        <div key={key} className="flex items-center justify-between">
                          <span className="text-sm text-foreground/80">{t(label)}</span>
                          <Switch
                            checked={advSettings.defaultEnabledFeatures[key] !== false}
                            onCheckedChange={(v) => {
                              const next = { ...advSettings.defaultEnabledFeatures, [key]: v };
                              setAdvSettings({ ...advSettings, defaultEnabledFeatures: next });
                              handleSaveAdvSetting("defaultEnabledFeatures", next);
                            }}
                          />
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Email test */}
                  <div className="bg-card rounded-lg border border-border p-4 space-y-3">
                    <p className="text-foreground font-medium flex items-center gap-2">
                      <Mail size={16} /> {t("superAdmin.sendTestEmail")}
                    </p>
                    <p className="text-xs text-muted-foreground">{t("superAdmin.confirmSmtpIsActuallyWorkingWithout")}</p>
                    <div className="flex gap-2">
                      <Input
                        value={testEmailTo}
                        onChange={(e) => setTestEmailTo(e.target.value)}
                        placeholder={t("superAdmin.youExampleCom")}
                        className="bg-muted border-input text-foreground"
                      />
                      <Button
                        size="sm"
                        className="bg-primary hover:bg-primary/90 text-primary-foreground shrink-0"
                        onClick={handleSendTestEmail}
                        disabled={sendingTestEmail || !advSettings.integrations.smtpConfigured}
                      >
                        {sendingTestEmail ? t("superAdmin.sending") : t("superAdmin.send")}
                      </Button>
                    </div>
                    {!advSettings.integrations.smtpConfigured && (
                      <p className="text-xs text-warning">{t("superAdmin.smtpIsnTConfiguredOnThe")}</p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* PROFILE */}
          {activeSection === "profile" && (
            <div className="max-w-md">
              <div className="bg-card rounded-lg border border-border p-6">
                <div className="flex items-center gap-4 mb-4">
                  <div className="w-14 h-14 rounded-full bg-primary flex items-center justify-center">
                    <Shield size={28} className="text-primary-foreground" aria-hidden="true" />
                  </div>
                  <div>
                    <p className="text-foreground font-semibold text-lg">{isSuper ? t("superAdmin.superAdmin") : t("superAdmin.team.roleName")}</p>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${isSuper ? "bg-destructive text-destructive-foreground" : "bg-warning/15 text-warning"}`}>
                      {isSuper ? t("superAdmin.codes.super_admin") : t("superAdmin.codes.platform_supervisor")}
                    </span>
                  </div>
                </div>
                {isSuper ? (
                  <p className="text-muted-foreground text-sm">{t("superAdmin.youHaveFullPlatformManagementAccess")}</p>
                ) : (
                  <div className="space-y-3" data-testid="supervisor-access">
                    <p className="text-muted-foreground text-sm">{t("superAdmin.team.selfDescription")}</p>
                    {granted.size === 0 ? (
                      <EmptyState compact icon={Lock} title={t("superAdmin.team.noAccessTitle")} description={t("superAdmin.team.noAccessBody")} />
                    ) : (
                      <>
                        <p className="text-sm font-medium text-foreground">{t("superAdmin.team.yourPermissions")}</p>
                        <ul className="space-y-1.5">
                          {PLATFORM_PERMISSIONS.filter((p) => granted.has(p.id)).map((p) => (
                            <li key={p.id} className="flex flex-wrap items-center gap-2 text-sm text-foreground">
                              <CheckCircle size={14} className="text-success shrink-0" aria-hidden="true" />
                              <span>{t(`superAdmin.team.perm.${p.id}.label`)}</span>
                              <RiskBadge risk={p.risk} />
                            </li>
                          ))}
                        </ul>
                        <p className="text-xs text-muted-foreground">{t("superAdmin.team.askSuperAdmin")}</p>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

        </main>
      </div>

      {/* Dialogs */}

      {/* Toggle School */}
      <Dialog open={!!toggleSchoolDialog} onOpenChange={() => setToggleSchoolDialog(null)}>
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.confirmStatusChange")}</DialogTitle>
          </DialogHeader>
          <p className="text-foreground/80 text-sm">
            {tRich(toggleSchoolDialog?.status === "active" ? "superAdmin.d.confirmDeactivate" : "superAdmin.d.confirmActivate", { name: <strong>{toggleSchoolDialog?.name}</strong> })}
          </p>
          <SchoolIdentity school={toggleSchoolDialog ?? undefined} />
          <DialogFooter>
            <Button variant="outline" className="border-input text-foreground/80" onClick={() => setToggleSchoolDialog(null)}>
              {t("superAdmin.cancel")}
            </Button>
            <Button className="bg-primary hover:bg-primary/90 text-primary-foreground" onClick={handleToggleSchool}>
              {t("superAdmin.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Subscription */}
      <Dialog open={!!editSubscription} onOpenChange={() => setEditSubscription(null)}>
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>Edit Subscription — {editSubscription?.name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">{t("superAdmin.plan")}</label>
              <select
                value={subscriptionForm.plan}
                onChange={(e) => setSubscriptionForm((f) => ({ ...f, plan: e.target.value }))}
                className="w-full bg-background border border-input text-foreground rounded-md px-3 py-2 text-sm"
              >
                <option value="free">{t("superAdmin.free")}</option>
                <option value="basic">{t("superAdmin.basic")}</option>
                <option value="pro">{t("superAdmin.pro")}</option>
                <option value="enterprise">{t("superAdmin.enterprise")}</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">{t("superAdmin.status")}</label>
              <select
                value={subscriptionForm.subscription_status}
                onChange={(e) => setSubscriptionForm((f) => ({ ...f, subscription_status: e.target.value }))}
                className="w-full bg-background border border-input text-foreground rounded-md px-3 py-2 text-sm"
              >
                <option value="trialing">{t("superAdmin.trialing")}</option>
                <option value="active">{t("superAdmin.active")}</option>
                <option value="past_due">{t("superAdmin.pastDue")}</option>
                <option value="canceled">{t("superAdmin.canceled")}</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">{t("superAdmin.monthlyPriceUsd")}</label>
              <Input
                type="number"
                min="0"
                step="0.01"
                value={subscriptionForm.amount}
                onChange={(e) => setSubscriptionForm((f) => ({ ...f, amount: e.target.value }))}
                className="bg-background border-border text-foreground"
              />
            </div>
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">{t("superAdmin.trialEnds")}</label>
              <Input
                type="date"
                value={subscriptionForm.trialEndsAt}
                onChange={(e) => setSubscriptionForm((f) => ({ ...f, trialEndsAt: e.target.value }))}
                className="bg-background border-border text-foreground"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" className="border-input text-foreground/80" onClick={() => setEditSubscription(null)}>
              {t("superAdmin.cancel")}
            </Button>
            <Button className="bg-primary hover:bg-primary/90 text-primary-foreground" onClick={handleSaveSubscription} disabled={savingSubscription}>
              {savingSubscription ? t("superAdmin.saving") : t("superAdmin.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Feature Flags */}
      <AssistDialog school={assistSchool} onClose={() => setAssistSchool(null)} />
      <SupportOwnershipDialog school={ownershipDialog} onClose={() => setOwnershipDialog(null)} />

      <Dialog open={!!featureFlagsDialog} onOpenChange={() => setFeatureFlagsDialog(null)}>
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>Feature Flags — {featureFlagsDialog?.name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {[
              { key: "chat", label: t("superAdmin.chatDms") },
              { key: "video_calls", label: t("superAdmin.videoCalls") },
              { key: "forum", label: t("superAdmin.forum") },
              { key: "ai_agent", label: t("superAdmin.aiAssistantSolomon") },
              { key: "custom_domain", label: t("superAdmin.customDomain") },
              { key: "notes", label: t("superAdmin.notes") },
              { key: "tuition", label: t("superAdmin.tuitionPayments") },
            ].map((f) => (
              <div key={f.key} className="flex items-center justify-between py-1">
                <span className="text-sm text-foreground/80">{f.label}</span>
                <Switch
                  checked={featureFlagsDialog?.features[f.key] !== false}
                  onCheckedChange={(v) =>
                    setFeatureFlagsDialog((prev) => (prev ? { ...prev, features: { ...prev.features, [f.key]: v } } : prev))
                  }
                />
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" className="border-input text-foreground/80" onClick={() => setFeatureFlagsDialog(null)}>
              {t("superAdmin.cancel")}
            </Button>
            <Button className="bg-primary hover:bg-primary/90 text-primary-foreground" onClick={handleSaveFeatureFlags} disabled={savingFeatures}>
              {savingFeatures ? t("superAdmin.saving") : t("superAdmin.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Change Role */}
      <Dialog open={!!changeRoleUser} onOpenChange={() => setChangeRoleUser(null)}>
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.confirmRoleChange")}</DialogTitle>
          </DialogHeader>
          <p className="text-foreground/80 text-sm">
            {tRich("superAdmin.d.changeRole", { name: <strong>{changeRoleUser?.user.name}</strong>, role: <strong>{codeLabel(changeRoleUser?.role)}</strong> })}
          </p>
          <DialogFooter>
            <Button variant="outline" className="border-input text-foreground/80" onClick={() => setChangeRoleUser(null)}>
              {t("superAdmin.cancel")}
            </Button>
            <Button className="bg-primary hover:bg-primary/90 text-primary-foreground" onClick={handleChangeRole}>
              {t("superAdmin.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Quick Delete Empty School */}
      <Dialog open={!!quickDeleteDialog} onOpenChange={() => setQuickDeleteDialog(null)}>
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.deleteSchool")}</DialogTitle>
          </DialogHeader>
          <p className="text-foreground/80 text-sm">
            {tRich("superAdmin.d.quickDelete", { name: <strong>{quickDeleteDialog?.name}</strong> })}
          </p>
          <SchoolIdentity school={schools.find((x) => x.id === quickDeleteDialog?.id)} />
          {isSuper && quickDeleteDialog && <SchoolBeforeDeletion schoolId={quickDeleteDialog.id} onBlocked={setSchoolOwes} />}
          <div className="space-y-1.5">
            <Label htmlFor="sa-school-confirm-quick">{t("superAdmin.typeSchoolNameToConfirm")}</Label>
            <Input id="sa-school-confirm-quick" value={schoolConfirmText} onChange={(e) => setSchoolConfirmText(e.target.value)} autoComplete="off" placeholder={quickDeleteDialog?.name} />
          </div>
          <DialogFooter>
            <Button variant="outline" className="border-input text-foreground/80" onClick={() => setQuickDeleteDialog(null)}>
              {t("superAdmin.cancel")}
            </Button>
            <Button className="bg-destructive hover:bg-destructive/90 text-destructive-foreground" onClick={handleQuickDelete} disabled={quickDeleting || schoolOwes || !nameMatches(schoolConfirmText, quickDeleteDialog?.name)}>
              {quickDeleting ? t("superAdmin.deleting") : t("superAdmin.deleteSchool")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Direct Delete (non-empty school) — archived with a 30-day restore window */}
      <Dialog
        open={!!directDeleteDialog}
        onOpenChange={() => { setDirectDeleteDialog(null); setDirectDeleteReason(""); }}
      >
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.deleteArchiveSchool")}</DialogTitle>
          </DialogHeader>
          <p className="text-foreground/80 text-sm">
            {tRich("superAdmin.d.directDelete", { name: <strong>{directDeleteDialog?.name}</strong> })}
            {t("superAdmin.thisIsNotPermanentRightAway")}
          </p>
          <SchoolIdentity school={schools.find((x) => x.id === directDeleteDialog?.id)} />
          {isSuper && directDeleteDialog && <SchoolBeforeDeletion schoolId={directDeleteDialog.id} onBlocked={setSchoolOwes} />}
          <div className="space-y-1.5">
            <Label htmlFor="sa-school-confirm-direct">{t("superAdmin.typeSchoolNameToConfirm")}</Label>
            <Input id="sa-school-confirm-direct" value={schoolConfirmText} onChange={(e) => setSchoolConfirmText(e.target.value)} autoComplete="off" placeholder={directDeleteDialog?.name} />
          </div>
          <textarea
            value={directDeleteReason}
            onChange={(e) => setDirectDeleteReason(e.target.value)}
            placeholder={t("superAdmin.reasonOptionalKeptInTheAudit")}
            rows={3}
            className="w-full bg-muted border border-input rounded text-foreground text-sm p-2 resize-none"
          />
          <DialogFooter>
            <Button
              variant="outline"
              className="border-input text-foreground/80"
              onClick={() => { setDirectDeleteDialog(null); setDirectDeleteReason(""); }}
            >
              {t("superAdmin.cancel")}
            </Button>
            <Button className="bg-destructive hover:bg-destructive/90 text-destructive-foreground" onClick={handleDirectDelete} disabled={directDeleting || schoolOwes || !nameMatches(schoolConfirmText, directDeleteDialog?.name)}>
              {directDeleting ? t("superAdmin.deleting") : t("superAdmin.deleteArchive")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete User */}
      <Dialog open={!!deleteUserDialog} onOpenChange={(o) => !o && closeDeleteUser()}>
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.deleteUser")}</DialogTitle>
          </DialogHeader>
          {previewFailed && deleteUserDialog ? (
            <LoadFailed onRetry={() => void loadDeletePreview(deleteUserDialog.id)} />
          ) : !deletePreview ? (
            <p className="text-sm text-muted-foreground" role="status">{t("records.account.checking")}</p>
          ) : (
            <div className="space-y-3 text-sm" data-testid="sa-delete-preview">
              {deletePreview.schools.length === 0 ? (
                <p className="text-foreground/80">{t("records.account.noSchools", { name: deleteUserDialog?.name ?? "" })}</p>
              ) : (
                <>
                  <p className="text-foreground/80">{t("records.account.schools", { name: deleteUserDialog?.name ?? "" })}</p>
                  <ul className="list-disc space-y-1 pl-5 text-foreground">
                    {deletePreview.schools.map((x) => (
                      <li key={x.id} data-testid="sa-delete-school">
                        <strong>{x.name}</strong>
                        {": "}
                        {[...(x.owner ? [t("records.account.owner")] : []), ...x.roles.map((r) => codeLabel(r))].join(", ")}
                        {x.archived ? <span className="text-muted-foreground"> ({t("records.account.archived")})</span> : null}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {deletePreview.schools.some((x) => x.owner && !x.archived) && (
                <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-foreground" data-testid="sa-delete-owns">{t("records.account.owns")}</p>
              )}
              <OwedList owed={deletePreview.owed} of="person" />
              {!deleteBlocked && <p className="text-foreground/80">{tRich("superAdmin.d.deleteUser", { name: <strong>{deleteUserDialog?.name}</strong> })}</p>}
            </div>
          )}
          {paymentAsk ? (
            <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-foreground" data-testid="sa-delete-payments-warning">
              {t("superAdmin.deleteHasPayments", { count: paymentAsk.count, schools: paymentAsk.schools.join(", ") || "-" })}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="outline" className="border-input text-foreground/80" onClick={closeDeleteUser}>
              {t("superAdmin.cancel")}
            </Button>
            <Button
              className="bg-destructive hover:bg-destructive/90 text-destructive-foreground"
              onClick={handleDeleteUser}
              disabled={deletingUser || deleteBlocked}
              data-testid="sa-delete-user-submit"
            >
              {paymentAsk ? t("superAdmin.deleteWithPayments") : t("superAdmin.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Approve Deletion Request */}
      <Dialog open={!!approveDialog} onOpenChange={() => setApproveDialog(null)}>
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.approveDeletionRequest")}</DialogTitle>
          </DialogHeader>
          <p className="text-foreground/80 text-sm">
            {tRich("superAdmin.d.approveDeletion", { name: <strong>{approveDialog?.school}</strong> })}
          </p>
          {isSuper && approveDialog?.schoolId && <SchoolBeforeDeletion schoolId={approveDialog.schoolId} onBlocked={setSchoolOwes} />}
          <DialogFooter>
            <Button variant="outline" className="border-input text-foreground/80" onClick={() => setApproveDialog(null)}>
              {t("superAdmin.cancel")}
            </Button>
            <Button className="bg-success hover:bg-success/90 text-success-foreground" onClick={handleApprove} disabled={schoolOwes}>
              {t("superAdmin.approve")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reject Deletion Request */}
      <Dialog open={!!rejectDialog} onOpenChange={() => { setRejectDialog(null); setRejectNotes(""); }}>
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.rejectDeletionRequest")}</DialogTitle>
          </DialogHeader>
          <p className="text-foreground/80 text-sm mb-3">
            {tRich("superAdmin.d.rejectDeletion", { name: <strong>{rejectDialog?.school}</strong> })}
          </p>
          <textarea
            value={rejectNotes}
            onChange={(e) => setRejectNotes(e.target.value)}
            placeholder={t("superAdmin.reviewNotesRequired")}
            rows={3}
            className="w-full bg-muted border border-input rounded text-foreground text-sm p-2 resize-none"
          />
          <DialogFooter>
            <Button variant="outline" className="border-input text-foreground/80" onClick={() => { setRejectDialog(null); setRejectNotes(""); }}>
              {t("superAdmin.cancel")}
            </Button>
            <Button className="bg-destructive hover:bg-destructive/90 text-destructive-foreground" onClick={handleReject} disabled={!rejectNotes.trim()}>
              {t("superAdmin.reject")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Approve School Request */}
      <Dialog open={!!approveSchoolRequestDialog} onOpenChange={() => setApproveSchoolRequestDialog(null)}>
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.approveSchoolRequest")}</DialogTitle>
          </DialogHeader>
          <p className="text-foreground/80 text-sm">
            {tRich("superAdmin.d.approveSchoolRequest", {
              school: <strong>"{approveSchoolRequestDialog?.suggestedSchoolName}"</strong>,
              name: <strong>{approveSchoolRequestDialog?.requesterName}</strong>,
            })}
          </p>
          <div className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="approve-name" className="text-xs font-medium text-muted-foreground">{t("superAdmin.approveSchoolName")}</label>
              <input
                id="approve-name"
                value={approveName}
                onChange={(e) => setApproveName(e.target.value)}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="approve-slug" className="text-xs font-medium text-muted-foreground">{t("superAdmin.approveSchoolSlug")}</label>
              <input
                id="approve-slug"
                value={approveSlug}
                onChange={(e) => setApproveSlug(e.target.value.toLowerCase())}
                placeholder={t("superAdmin.approveSlugAuto")}
                className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-sm"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" className="border-input text-foreground/80" onClick={() => setApproveSchoolRequestDialog(null)}>
              {t("superAdmin.cancel")}
            </Button>
            <Button className="bg-success hover:bg-success/90 text-success-foreground" onClick={handleApproveSchoolRequest} disabled={approvingSchoolRequest}>
              {approvingSchoolRequest ? t("superAdmin.creating") : t("superAdmin.approveCreateSchool")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reject School Request */}
      <Dialog
        open={!!rejectSchoolRequestDialog}
        onOpenChange={() => { setRejectSchoolRequestDialog(null); setRejectSchoolRequestNotes(""); }}
      >
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.rejectSchoolRequest")}</DialogTitle>
          </DialogHeader>
          <p className="text-foreground/80 text-sm mb-3">
            {tRich("superAdmin.d.rejectSchoolRequest", { school: <strong>"{rejectSchoolRequestDialog?.suggestedSchoolName}"</strong> })}
          </p>
          <textarea
            value={rejectSchoolRequestNotes}
            onChange={(e) => setRejectSchoolRequestNotes(e.target.value)}
            placeholder={t("superAdmin.reasonForTheRequesterOptional")}
            rows={3}
            className="w-full bg-muted border border-input rounded text-foreground text-sm p-2 resize-none"
          />
          <DialogFooter>
            <Button
              variant="outline"
              className="border-input text-foreground/80"
              onClick={() => { setRejectSchoolRequestDialog(null); setRejectSchoolRequestNotes(""); }}
            >
              {t("superAdmin.cancel")}
            </Button>
            <Button className="bg-destructive hover:bg-destructive/90 text-destructive-foreground" onClick={handleRejectSchoolRequest} disabled={rejectingSchoolRequest}>
              {rejectingSchoolRequest ? t("superAdmin.rejecting") : t("superAdmin.reject")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Usage drill-down: per-user breakdown for one school */}
      <Dialog open={!!usageDrilldown} onOpenChange={() => { setUsageDrilldown(null); setUsageDrilldownUsers(null); }}>
        <DialogContent className="bg-card border-border text-foreground max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.usageByUser", { school: usageDrilldown?.schoolName ?? "" })}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-y-auto">
            {usageDrilldownLoading && <LoadingRows rows={3} />}
            {!usageDrilldownLoading && (
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-muted-foreground border-b border-border">
                    <th className="text-left px-2 py-2">{t("superAdmin.user")}</th>
                    <th className="text-left px-2 py-2">{t("superAdmin.role")}</th>
                    <th className="text-left px-2 py-2">{t("superAdmin.aiMsgs")}</th>
                    <th className="text-left px-2 py-2">{t("superAdmin.estAiCost")}</th>
                    <th className="text-left px-2 py-2">{t("superAdmin.chat")}</th>
                    <th className="text-left px-2 py-2">{t("superAdmin.forum")}</th>
                    <th className="text-left px-2 py-2">{t("superAdmin.video")}</th>
                  </tr>
                </thead>
                <tbody>
                  {(usageDrilldownUsers ?? []).map((u) => (
                    <tr key={u.userId} className="border-b border-border/60">
                      <td className="px-2 py-2 text-foreground">{u.userName}</td>
                      <td className="px-2 py-2 text-muted-foreground capitalize">{u.role ? codeLabel(u.role) : "—"}</td>
                      <td className="px-2 py-2 text-foreground/80">{u.aiMessages}</td>
                      <td className="px-2 py-2 text-foreground/80">{formatMoneyCents(u.estimatedCostCents)}</td>
                      <td className="px-2 py-2 text-foreground/80">{u.chatMessages}</td>
                      <td className="px-2 py-2 text-foreground/80">{u.forumPosts}</td>
                      <td className="px-2 py-2 text-foreground/80">{u.videoCalls}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {!usageDrilldownLoading && (usageDrilldownUsers ?? []).length === 0 && (
              <p className="text-muted-foreground text-sm text-center py-6">{t("superAdmin.noUsageRecordedForThisSchool")}</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" className="border-input text-foreground/80" onClick={() => { setUsageDrilldown(null); setUsageDrilldownUsers(null); }}>
              {t("superAdmin.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Execute Deletion */}
      <Dialog open={!!executeDeletionDialog} onOpenChange={() => setExecuteDeletionDialog(null)}>
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.executeSchoolDeletion")}</DialogTitle>
          </DialogHeader>
          <p className="text-foreground/80 text-sm">
            {tRich("superAdmin.d.executeDeletion", { name: <strong>{executeDeletionDialog?.school}</strong> })}
          </p>
          {isSuper && executeDeletionDialog?.schoolId && <SchoolBeforeDeletion schoolId={executeDeletionDialog.schoolId} onBlocked={setSchoolOwes} />}
          <DialogFooter>
            <Button variant="outline" className="border-input text-foreground/80" onClick={() => setExecuteDeletionDialog(null)}>
              {t("superAdmin.cancel")}
            </Button>
            <Button className="bg-destructive hover:bg-destructive/90 text-destructive-foreground" onClick={handleExecuteDeletion} disabled={schoolOwes}>
              {t("superAdmin.executeDeletion")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Permanently delete an archived school */}
      <Dialog open={!!purgeDialog} onOpenChange={(o) => { if (!o && !purging) setPurgeDialog(null); }}>
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.purge.title")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm text-foreground/80">
            <p>{tRich("superAdmin.purge.body", { name: <strong>{purgeDialog?.schoolName}</strong> })}</p>
            <p className="font-medium text-destructive">{t("superAdmin.purge.warning")}</p>
            {purgeDialog && <SchoolBeforeDeletion schoolId={purgeDialog.schoolId} onBlocked={setSchoolOwes} />}
            <label className="block space-y-1.5">
              <span>{tRich("superAdmin.purge.typeName", { name: <strong>{purgeDialog?.schoolName}</strong> })}</span>
              <Input value={purgeConfirm} onChange={(e) => setPurgeConfirm(e.target.value)} autoComplete="off" />
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" className="border-input text-foreground/80" onClick={() => setPurgeDialog(null)} disabled={purging}>
              {t("superAdmin.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={handlePurge}
              disabled={purging || schoolOwes || purgeConfirm.trim().toLowerCase() !== String(purgeDialog?.schoolName ?? "").trim().toLowerCase()}
            >
              {purging ? t("superAdmin.purge.deleting") : t("superAdmin.purge.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Restore Archive */}
      <Dialog open={!!restoreDialog} onOpenChange={() => setRestoreDialog(null)}>
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.restoreSchool")}</DialogTitle>
          </DialogHeader>
          <p className="text-foreground/80 text-sm">
            {tRich("superAdmin.d.restore", { name: <strong>{restoreDialog?.schoolName}</strong> })}
          </p>
          <DialogFooter>
            <Button variant="outline" className="border-input text-foreground/80" onClick={() => setRestoreDialog(null)}>
              {t("superAdmin.cancel")}
            </Button>
            <Button className="bg-primary hover:bg-primary/90 text-primary-foreground" onClick={handleRestore}>
              {t("superAdmin.restore")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// Sub-components

function StatCard({ icon, color, label, value }: { icon: React.ReactNode; color: string; label: string; value: number }) {
  return (
    <div className="bg-card rounded-lg border border-border p-4 flex items-center gap-4">
      <div className={`w-12 h-12 rounded-lg flex items-center justify-center ${color}`}>{icon}</div>
      <div>
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-2xl font-bold text-foreground mt-0.5 tabular-nums">{formatNumber(value)}</p>
      </div>
    </div>
  );
}

/** A role / status code in the reader's language (English keeps the raw code). */
function codeLabel(value: string | null | undefined): string {
  if (!value) return "";
  const key = `superAdmin.codes.${value}`;
  return hasKey(key) ? t(key) : value;
}

/** Who exactly is about to be changed: shown in every school confirmation. */
function SchoolIdentity({ school }: { school: School | undefined }) {
  if (!school) return null;
  return (
    <div className="rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-sm" data-testid="school-identity">
      <p className="font-semibold text-foreground break-words">{school.name}</p>
      <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-muted-foreground">{t("superAdmin.createdBy")}</dt>
        <dd className="min-w-0 break-words text-foreground">{school.owner || "—"}{school.ownerEmail ? ` · ${school.ownerEmail}` : ""}</dd>
        <dt className="text-muted-foreground">{t("superAdmin.created")}</dt>
        <dd className="text-foreground">{formatDate(school.created)}</dd>
        <dt className="text-muted-foreground">{t("superAdmin.users")}</dt>
        <dd className="text-foreground">{t("superAdmin.identityCounts", { users: school.totalUsers ?? 0, courses: school.courses ?? 0 })}</dd>
        <dt className="text-muted-foreground">ID</dt>
        <dd className="font-mono text-[11px] text-muted-foreground break-all">{school.id}</dd>
      </dl>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    pending: "bg-warning/10 text-warning",
    approved: "bg-success/10 text-success",
    rejected: "bg-destructive/10 text-destructive",
    requested: "bg-primary/10 text-primary",
    verified: "bg-success/10 text-success",
    failed: "bg-destructive/10 text-destructive",
  };
  return (
    <span className={`text-xs px-2 py-0.5 rounded-full ${colors[status] ?? "bg-muted text-foreground/80"}`}>{codeLabel(status)}</span>
  );
}

function SettingNumberCard({
  label,
  hint,
  value,
  onChange,
  onSave,
  saving,
}: {
  label: string;
  hint?: string;
  value: number;
  onChange: (v: number) => void;
  onSave: () => void;
  saving: boolean;
}) {
  return (
    <div className="bg-card rounded-lg border border-border p-4">
      <p className="text-foreground font-medium mb-3">{label}</p>
      {hint && <p className="-mt-2 mb-3 text-xs text-muted-foreground">{hint}</p>}
      <div className="flex items-center gap-3">
        <Input
          type="number"
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="w-32 bg-muted border-input text-foreground"
          min={0}
        />
        <Button
          size="sm"
          className="bg-primary hover:bg-primary/90 text-primary-foreground"
          onClick={onSave}
          disabled={saving}
        >
          {saving ? t("superAdmin.saving") : t("superAdmin.save")}
        </Button>
      </div>
    </div>
  );
}
