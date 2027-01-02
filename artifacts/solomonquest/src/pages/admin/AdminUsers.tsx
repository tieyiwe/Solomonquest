import { RolesDialog } from "@/components/roles/RolesDialog";
import { roleLabel } from "@/lib/roleHome";
import { useLatest } from "@/lib/latest";
import { PrerequisiteAsk, prerequisiteMissing, type PrerequisiteMissing } from "@/components/admin/PrerequisiteFields";
import { liftSuspension, whyNotTheirs } from "@/components/accounting/DisputesTab";
import { Fragment, useState, useEffect, useRef } from "react";
import { useCameBack } from "@/lib/cameBack";
import { OwnerPowersCard } from "@/components/ownerPowers/ownerPowers";
import { Link } from "wouter";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StudentDetailDialog } from "@/components/StudentDetailDialog";
import { TeacherDetailDialog } from "@/components/TeacherDetailDialog";
import { MessagePersonButton, MessagePersonMenuItem, type MessageTarget } from "@/components/chat/MessagePerson";
import {
  useListUsers,
  useListPrograms,
  useListCourses,
  getListUsersQueryKey,
} from "@workspace/api-client-react";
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
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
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
  Search,
  UserPlus,
  KeyRound,
  Mail,
  Loader2,
  Users,
  GraduationCap,
  Briefcase,
  Send,
  Eye,
  Upload,
  Download,
  Trash2,
  Archive,
  ArchiveRestore,
  MoreHorizontal,
  LockOpen,
  UserRound,
  FileText,
  BookOpen,
  ShieldCheck,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { EmptyState, LoadFailed } from "@/components/common/States";
import { Rich } from "@/components/accounting/Rich";
import { t } from "@/i18n";
import { platformRefusal } from "@/lib/platformStatus";
import { apiJson, ApiError } from "@/lib/apiClient";
import { formatDate, formatTime } from "@/i18n/format";
import { isEnglish, roleText } from "./i18nHelpers";
import { BackLink } from "@/components/layout/BackLink";
import { useBulkSelection, type BulkSelection } from "@/components/bulk/useBulkSelection";
import { BulkActionBar, BulkHeaderCheckbox, BulkRowCheckbox } from "@/components/bulk/BulkActionBar";
import { InviteCoursesDialog, InviteCoursesPicker, useTeacherInvitesChanged, type InvitedCourse, type TeacherInvite } from "@/components/admin/InviteCourses";
import { InvitesToReview, senderGone, type InviteToReview } from "@/components/admin/InvitesToReview";
import { BulkRunDialog, postBulk, type BulkItem } from "@/components/bulk/BulkRunDialog";
import { downloadCsv, parseCsv as readCsv, readTextFile } from "@/lib/csv";

function getInitials(firstName?: string | null, lastName?: string | null) {
  return `${firstName?.[0] || ""}${lastName?.[0] || ""}`.toUpperCase() || "U";
}

function roleBadge(role?: string | null) {
  switch (role) {
    case "admin":
    case "super_admin":
      return <Badge className="bg-chart-5/10 text-chart-5 border-chart-5/30 border">{isEnglish() ? role?.replace("_", " ") : roleText(role)}</Badge>;
    case "teacher":
      return <Badge className="bg-primary/10 text-primary border-primary/30 border">{t("admin.users.teacher")}</Badge>;
    case "student":
      return <Badge className="bg-success/10 text-success border-success/30 border">{t("admin.users.student")}</Badge>;
    case "staff":
      return <Badge className="bg-warning/10 text-warning border-warning/30 border">{t("admin.users.staff")}</Badge>;
    default:
      return <Badge variant="outline" className="capitalize">{role ? roleText(role) : t("admin.users.noRole")}</Badge>;
  }
}

interface ControlledProps {
  /** Controlled open state (from the row's actions menu); no trigger button is drawn. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

function PasswordResetButton({ userId, userName, open, onOpenChange }: { userId: string; userName: string } & ControlledProps) {
  const [loading, setLoading] = useState(false);
  const controlled = open !== undefined;

  const handleReset = async () => {
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`/api/users/${userId}/reset-password`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session?.access_token}` },
      });
      if (!res.ok) throw new Error(t("admin.users.resetFailed"));
      toast.success(t("admin.users.resetSent", { name: userName }));
    } catch (err: any) {
      toast.error(err.message || t("admin.users.resetFailed"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AlertDialog {...(controlled ? { open, onOpenChange } : {})}>
      {!controlled && (
        <AlertDialogTrigger asChild>
          <Button variant="ghost" size="sm" className="h-8 text-muted-foreground hover:text-foreground">
            <KeyRound className="h-3.5 w-3.5 mr-1.5" />
            {t("admin.users.resetPassword")}
          </Button>
        </AlertDialogTrigger>
      )}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("admin.users.resetTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            <Rich text={t("admin.users.resetDesc", { name: userName })} tags={{ b: (s) => <strong>{s}</strong> }} />
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction onClick={handleReset} disabled={loading}>
            {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("admin.users.sendResetEmail")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function TestModeToggle({
  userId,
  userName,
  enabled,
  adminAccess,
  onChanged,
}: {
  userId: string;
  userName: string;
  enabled: boolean;
  adminAccess: boolean;
  onChanged: (enabled: boolean, adminAccess: boolean) => void;
}) {
  const [loading, setLoading] = useState(false);

  const patchTestMode = async (next: boolean, nextAdminAccess: boolean, successMessage: string) => {
    setLoading(true);
    onChanged(next, nextAdminAccess);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`/api/users/${userId}/test-mode`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({ enabled: next, adminAccess: nextAdminAccess }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || t("admin.users.testModeFailed"));
      }
      toast.success(successMessage);
    } catch (err: any) {
      onChanged(enabled, adminAccess);
      toast.error(err.message || t("admin.users.testModeFailed"));
    } finally {
      setLoading(false);
    }
  };

  const handleToggle = (next: boolean) =>
    patchTestMode(
      next,
      next ? adminAccess : false,
      next ? t("admin.users.testModeOn", { name: userName }) : t("admin.users.testModeOff", { name: userName })
    );

  const handleAdminAccessToggle = (next: boolean) =>
    patchTestMode(
      enabled,
      next,
      next ? t("admin.users.adminAccessOn", { name: userName }) : t("admin.users.adminAccessOff", { name: userName })
    );

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5" title={t("admin.users.testModeTitle")}>
        <Switch checked={enabled} onCheckedChange={handleToggle} disabled={loading} className="scale-75" aria-label={t("admin.users.testMode")} />
        <span className="text-xs text-muted-foreground">{t("admin.users.testMode")}</span>
      </div>
      {enabled && (
        <label
          className="flex items-center gap-1.5 pl-0.5 cursor-pointer"
          title={t("admin.users.adminAccessTitle")}
        >
          <input
            type="checkbox"
            checked={adminAccess}
            onChange={(e) => handleAdminAccessToggle(e.target.checked)}
            disabled={loading}
            className="h-3 w-3"
          />
          <span className="text-[11px] text-muted-foreground">{t("admin.users.adminAccess")}</span>
        </label>
      )}
    </div>
  );
}

function ViewAsButton({ userId, userName, role, open, onOpenChange }: { userId: string; userName: string; role: string } & ControlledProps) {
  const [loading, setLoading] = useState(false);
  const controlled = open !== undefined;

  const handleViewAs = async () => {
    setLoading(true);
    try {
      const { startImpersonation } = await import("@/lib/impersonation");
      await startImpersonation(userId);
    } catch (err: any) {
      toast.error(err.message || t("admin.users.viewAsFailed"));
      setLoading(false);
    }
  };

  return (
    <AlertDialog {...(controlled ? { open, onOpenChange } : {})}>
      {!controlled && (
        <AlertDialogTrigger asChild>
          <Button variant="ghost" size="sm" className="h-8 text-muted-foreground hover:text-foreground">
            <Eye className="h-3.5 w-3.5 mr-1.5" />
            {t("admin.users.viewAs")}
          </Button>
        </AlertDialogTrigger>
      )}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("admin.users.viewAsTitle", { name: userName })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("admin.users.viewAsDesc", { role: isEnglish() ? role : roleText(role).toLowerCase() })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction onClick={handleViewAs} disabled={loading}>
            {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("admin.users.viewAsName", { name: userName })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A closed program takes nobody new (the API refuses): not offered. */
const openPrograms = <P extends { isActive?: boolean | null }>(programs: P[] | undefined): P[] => (programs ?? []).filter((p) => p.isActive !== false);

/** Why a student can't go into that program now, or null for another reason. */
const programRefusal = (code: string | undefined): string | null =>
  code === "program_deleted" ? t("admin.programs.inBin") : code === "program_closed" ? t("admin.programs.closedEnroll") : null;

function AddToProgramButton({
  studentId,
  studentName,
  open: openProp,
  onOpenChange,
}: { studentId: string; studentName: string } & ControlledProps) {
  const [openState, setOpenState] = useState(false);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : openState;
  const setOpen = (v: boolean) => (controlled ? onOpenChange?.(v) : setOpenState(v));
  const [programId, setProgramId] = useState("");
  const [loading, setLoading] = useState(false);
  const { data: programs } = useListPrograms({ query: { enabled: open } });
  const [ask, setAsk] = useState<PrerequisiteMissing | null>(null);

  const handleAdd = async (letIn = false) => {
    if (!programId) return;
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`/api/programs/${programId}/enroll-student`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({ studentId, ...(letIn ? { prerequisiteOverride: true } : {}) }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        const missing = prerequisiteMissing(err);
        if (missing) {
          setAsk(missing);
          return;
        }
        throw new Error(programRefusal(err.code) ?? (err.error || t("admin.users.addToProgramFailed")));
      }
      toast.success(t("admin.users.enrolledInProgram", { name: studentName }));
      setProgramId("");
      setOpen(false);
    } catch (err: any) {
      toast.error(err.message || t("admin.users.addToProgramFailed"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {!controlled && (
        <DialogTrigger asChild>
          <Button variant="ghost" size="sm" className="h-8 text-muted-foreground hover:text-foreground">
            <GraduationCap className="h-3.5 w-3.5 mr-1.5" />
            {t("admin.users.addToProgram")}
          </Button>
        </DialogTrigger>
      )}
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("admin.users.addNameToProgram", { name: studentName })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <p className="text-sm text-muted-foreground">
            {t("admin.users.addToProgramDesc")}
          </p>
          <Select value={programId} onValueChange={setProgramId}>
            <SelectTrigger aria-label={t("admin.users.selectProgram")}>
              <SelectValue placeholder={t("admin.users.selectProgram")} />
            </SelectTrigger>
            <SelectContent>
              {openPrograms(programs).map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={loading}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => handleAdd()} disabled={loading || !programId} data-testid="add-to-program">
            {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("admin.users.add")}
          </Button>
        </DialogFooter>
        <PrerequisiteAsk ask={ask} student={studentName} onClose={() => setAsk(null)} onLetIn={() => { setAsk(null); void handleAdd(true); }} />
      </DialogContent>
    </Dialog>
  );
}

type UserLike = { id: string; role?: string | null; roles?: string[] | null; firstName?: string | null; lastName?: string | null; email?: string | null; isSuspended?: boolean | null; suspendedHere?: boolean | null };

/** Every role they hold in this school, highest first (`role` is the one this list is about). */
const heldBy = (u: UserLike): string[] => (u.roles?.length ? u.roles : u.role ? [u.role] : []);
const roleBadges = (u: UserLike) => <span className="flex flex-wrap gap-1" data-testid={`roles-held-${u.id}`}>{(heldBy(u).length ? heldBy(u) : [null]).map((r) => <Fragment key={r ?? "none"}>{roleBadge(r)}</Fragment>)}</span>;
const rolesInWords = (u: UserLike): string => heldBy(u).map((r) => roleLabel(r)).join(", ");

/** "Suspended" beside someone this school has closed out (Accounting, Disputes). */
function SuspendedBadge({ user }: { user: UserLike }) {
  return user.suspendedHere ? <Badge variant="destructive" className="ml-2 align-middle" data-testid="suspended-here">{t("accounting.disputes.suspended")}</Badge> : null;
}

/** Who "Message" on a row writes to (GET /users says when an account is suspended). */
function messageTarget(user: UserLike): MessageTarget {
  return {
    id: user.id,
    name: `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || user.email || null,
    role: user.role ?? null,
    isSuspended: (user as { isSuspended?: boolean | null }).isSuspended ?? null,
  };
}

/** Permanently deletes a student, teacher, parent or staff member (type their name to confirm). */
function DeleteUserDialog({ userId, userName, roles, open, onOpenChange }: { userId: string; userName: string; roles?: string } & ControlledProps) {
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState("");
  const [loading, setLoading] = useState(false);
  // A student with payments recorded in Accounting: the server asks before
  // deleting them with the student (their count), and the admin confirms.
  const [payments, setPayments] = useState<number | null>(null);
  const matches = typed.normalize("NFC").trim().toLowerCase() === userName.normalize("NFC").trim().toLowerCase();
  const handleDelete = async () => {
    setLoading(true);
    try {
      await apiJson(`/api/users/${encodeURIComponent(userId)}`, {
        method: "DELETE",
        ...(payments !== null ? { json: { confirmPayments: true } } : {}),
      });
      toast.success(t("admin.users.deleteDone", { name: userName }));
      queryClient.invalidateQueries({ queryKey: getListUsersQueryKey() });
      setPayments(null);
      onOpenChange?.(false);
    } catch (err: any) {
      const body = err instanceof ApiError ? (err.body as { code?: string; count?: number } | undefined) : undefined;
      if (body?.code === "has_payment_records") setPayments(Number(body.count) || 1);
      else if (body?.code === "setup_missing") toast.error(t("admin.users.deleteSetupMissing"));
      else if (body?.code === "blocked_by_database") toast.error(t("admin.users.deleteBlockedByDb"));
      else toast.error(err.message || t("admin.users.deleteFailed"));
    } finally {
      setLoading(false);
    }
  };
  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!loading) { setTyped(""); setPayments(null); onOpenChange?.(o); } }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("admin.users.deleteTitle", { name: userName })}</AlertDialogTitle>
          <AlertDialogDescription>{t("admin.users.deleteBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <p className="text-sm font-medium text-destructive">{t("admin.users.deleteWarning")}</p>
        {roles && <p className="rounded-lg border border-warning/40 bg-warning/5 px-3 py-2 text-sm" role="note" data-testid="delete-several-roles">{t("roles.dialog.severalDelete", { roles })}</p>}
        <div className="space-y-1.5">
          <Label htmlFor={`del-${userId}`}>{t("admin.users.deleteTypeName", { name: userName })}</Label>
          <Input id={`del-${userId}`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" data-testid="delete-user-confirm" />
        </div>
        {payments !== null && (
          <p className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive" role="alert" data-testid="delete-user-payments">
            {t("admin.users.deleteHasPayments", { count: payments })}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={loading}>{t("common.cancel")}</AlertDialogCancel>
          <Button variant="destructive" onClick={handleDelete} disabled={!matches || loading} data-testid="delete-user-button">
            {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {payments !== null ? t("admin.users.deleteWithPayments") : t("admin.users.deleteConfirm")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** "⋯" menu with a row's actions; the dialogs live beside the menu so they stay open after it closes. */
function RowActions({ user, onViewDetails }: { user: UserLike; onViewDetails?: () => void }) {
  const [dialog, setDialog] = useState<null | "reset" | "viewAs" | "program" | "delete">(null);
  const name = `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || user.email || t("admin.users.user");
  const queryClient = useQueryClient();
  const lift = async () => {
    try {
      await liftSuspension(user.id);
      toast.success(t("accounting.disputes.lifted", { name }));
      queryClient.invalidateQueries({ queryKey: getListUsersQueryKey() });
      queryClient.invalidateQueries({ queryKey: ["payment-disputes"] });
    } catch (e) {
      toast.error(whyNotTheirs(e) ?? t("accounting.disputes.failed"));
    }
  };
  const canViewAs = user.role === "student" || user.role === "teacher" || user.role === "staff";
  // An admin is never deleted from here, whichever list they are shown in.
  const canDelete = heldBy(user).length > 0 && heldBy(user).every((r) => ["student", "teacher", "parent", "staff"].includes(r));
  const close = (o: boolean) => { if (!o) setDialog(null); };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-9 w-9 rounded-full text-muted-foreground hover:text-foreground" aria-label={t("admin.users.actionsFor", { name })}>
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <MessagePersonMenuItem target={messageTarget(user)} />
          {onViewDetails && (
            <DropdownMenuItem onSelect={onViewDetails} className="gap-2">
              <UserRound className="h-4 w-4 text-muted-foreground" /> {t("admin.users.viewDetails")}
            </DropdownMenuItem>
          )}
          {user.role === "student" && (
            <DropdownMenuItem asChild className="gap-2">
              <Link href={`/dashboard/admin/students/${user.id}/transcript`}>
                <FileText className="h-4 w-4 text-muted-foreground" /> {t("admin.users.openTranscript")}
              </Link>
            </DropdownMenuItem>
          )}
          {user.role === "student" && (
            <DropdownMenuItem onSelect={() => setDialog("program")} className="gap-2">
              <GraduationCap className="h-4 w-4 text-muted-foreground" /> {t("admin.users.addToProgram")}
            </DropdownMenuItem>
          )}
          {(onViewDetails || user.role === "student") && <DropdownMenuSeparator />}
          <DropdownMenuItem onSelect={() => setDialog("reset")} className="gap-2">
            <KeyRound className="h-4 w-4 text-muted-foreground" /> {t("admin.users.resetPassword")}
          </DropdownMenuItem>
          {user.suspendedHere && (
            <DropdownMenuItem onSelect={() => void lift()} className="gap-2" data-testid="row-lift-suspension">
              <LockOpen className="h-4 w-4 text-muted-foreground" /> {t("accounting.disputes.lift")}
            </DropdownMenuItem>
          )}
          {canViewAs && (
            <DropdownMenuItem onSelect={() => setDialog("viewAs")} className="gap-2">
              <Eye className="h-4 w-4 text-muted-foreground" /> {t("admin.users.viewAs")}
            </DropdownMenuItem>
          )}
          {canDelete && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setDialog("delete")} className="gap-2 text-destructive focus:text-destructive" data-testid="row-delete-user">
                <Trash2 className="h-4 w-4" /> {t("admin.users.deleteUser")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <PasswordResetButton userId={user.id} userName={name} open={dialog === "reset"} onOpenChange={close} />
      {canViewAs && <ViewAsButton userId={user.id} userName={name} role={user.role!} open={dialog === "viewAs"} onOpenChange={close} />}
      {user.role === "student" && <AddToProgramButton studentId={user.id} studentName={name} open={dialog === "program"} onOpenChange={close} />}
      {canDelete && <DeleteUserDialog userId={user.id} userName={name} roles={heldBy(user).length > 1 ? rolesInWords(user) : undefined} open={dialog === "delete"} onOpenChange={close} />}
    </>
  );
}

type UserRow = UserLike & { uniqueStudentId?: string | null };
type UserBulk = "role" | "program" | "course" | "delete";

/** Bulk bar + dialogs for the people tables (role change, program, course, export, delete). */
function UserBulkActions({ role, users, selection }: { role?: string; users: UserRow[]; selection: BulkSelection }) {
  const queryClient = useQueryClient();
  const [action, setAction] = useState<UserBulk | null>(null);
  const [items, setItems] = useState<BulkItem[]>([]);
  const [newRole, setNewRole] = useState("");
  const [programId, setProgramId] = useState("");
  const [courseId, setCourseId] = useState("");
  const isStudents = role === "student";
  // Loaded only when the dialog that needs them opens (the generated option
  // types insist on a queryKey the hook fills in itself).
  const { data: programs } = useListPrograms({ query: { enabled: action === "program" } as never });
  const { data: courses } = useListCourses(undefined, { query: { enabled: action === "course" } as never });
  const byId = new Map(users.map((u) => [u.id, u]));
  const label = (u: UserRow) => `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.email || t("admin.users.user");

  const open = (a: UserBulk) => {
    setItems(selection.selectedIds.map((id) => ({ id, label: byId.get(id) ? label(byId.get(id)!) : id })));
    setNewRole("");
    setProgramId("");
    setCourseId("");
    setAction(a);
  };
  /** Chosen from one list, but here in another role too: deleting takes that as well. */
  const alsoElse = items.map((i) => byId.get(i.id)).filter((u): u is UserRow => !!u && heldBy(u).length > 1);
  const finished = () => {
    queryClient.invalidateQueries({ queryKey: getListUsersQueryKey() });
    selection.clear();
  };
  const exportSelected = () => {
    downloadCsv(`${role ?? "users"}-selected.csv`, [
      [t("admin.users.csvFirstName"), t("admin.users.csvLastName"), t("admin.users.csvEmail"), t("admin.users.csvRole"), t("admin.users.csvStudentId")],
      ...selection.selectedIds.map((id) => byId.get(id)).filter((u): u is UserRow => !!u).map((u) => [u.firstName ?? "", u.lastName ?? "", u.email ?? "", rolesInWords(u), u.uniqueStudentId ?? ""]),
    ]);
  };

  const common = { open: action !== null, onOpenChange: (o: boolean) => !o && setAction(null), items, onFinished: finished };
  return (
    <>
      <BulkActionBar
        selection={selection}
        label={t("bulk.users.barLabel")}
        actions={[
          ...(role !== "parent" && role !== "admin" ? [{ key: "role", label: t("bulk.users.changeRole"), icon: Users, onClick: () => open("role"), testId: "bulk-users-role" }] : []),
          ...(isStudents
            ? [
                { key: "program", label: t("bulk.users.addToProgram"), icon: GraduationCap, onClick: () => open("program"), testId: "bulk-users-program" },
                { key: "course", label: t("bulk.users.enrollInCourse"), icon: BookOpen, onClick: () => open("course"), testId: "bulk-users-course" },
              ]
            : []),
          { key: "export", label: t("bulk.users.export"), icon: Download, onClick: exportSelected, testId: "bulk-users-export" },
          ...(role !== "admin" ? [{ key: "delete", label: t("bulk.users.delete"), icon: Trash2, onClick: () => open("delete"), variant: "destructive" as const, testId: "bulk-users-delete" }] : []),
        ]}
      />

      {action === "role" && (
        <BulkRunDialog
          {...common}
          title={t("bulk.users.roleTitle", { count: items.length })}
          description={t("bulk.users.roleDesc")}
          confirmLabel={t("bulk.users.roleConfirm", { count: items.length })}
          canRun={!!newRole}
          run={postBulk("/bulk/users/role", { role: newRole })}
        >
          <div className="space-y-1.5">
            <Label htmlFor="bulk-role">{t("bulk.users.newRole")}</Label>
            <Select value={newRole} onValueChange={setNewRole}>
              <SelectTrigger id="bulk-role" data-testid="bulk-role-select"><SelectValue placeholder={t("admin.users.selectRole")} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="student">{t("admin.users.student")}</SelectItem>
                <SelectItem value="teacher">{t("admin.users.teacher")}</SelectItem>
                <SelectItem value="staff">{t("admin.users.staff")}</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{t("bulk.users.roleAdminNote")}</p>
            <p className="text-xs text-muted-foreground">{t("roles.dialog.bulkNote")}</p>
          </div>
        </BulkRunDialog>
      )}
      {action === "program" && (
        <BulkRunDialog
          {...common}
          title={t("bulk.users.programTitle", { count: items.length })}
          description={t("admin.users.addToProgramDesc")}
          confirmLabel={t("bulk.users.programConfirm", { count: items.length })}
          canRun={!!programId}
          run={postBulk("/bulk/users/program", { programId })}
        >
          <div className="space-y-1.5">
            <Label htmlFor="bulk-program">{t("bulk.users.program")}</Label>
            <Select value={programId} onValueChange={setProgramId}>
              <SelectTrigger id="bulk-program"><SelectValue placeholder={t("admin.users.selectProgram")} /></SelectTrigger>
              <SelectContent>
                {openPrograms(programs).map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </BulkRunDialog>
      )}
      {action === "course" && (
        <BulkRunDialog
          {...common}
          title={t("bulk.users.courseTitle", { count: items.length })}
          description={t("bulk.users.courseDesc")}
          confirmLabel={t("bulk.users.courseConfirm", { count: items.length })}
          canRun={!!courseId}
          run={postBulk("/bulk/users/course", { courseId })}
        >
          <div className="space-y-1.5">
            <Label htmlFor="bulk-course">{t("bulk.users.course")}</Label>
            <Select value={courseId} onValueChange={setCourseId}>
              <SelectTrigger id="bulk-course"><SelectValue placeholder={t("bulk.users.chooseCourse")} /></SelectTrigger>
              <SelectContent>
                {(courses ?? []).map((c) => <SelectItem key={c.id} value={c.id}>{c.code ? `${c.title} (${c.code})` : c.title}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </BulkRunDialog>
      )}
      {action === "delete" && (
        <BulkRunDialog
          {...common}
          destructive
          typeToConfirm
          title={t("bulk.users.deleteTitle", { count: items.length })}
          description={t("bulk.users.deleteDesc")}
          confirmLabel={t("bulk.users.deleteConfirm", { count: items.length })}
          doneLabel={t("bulk.users.deleted")}
          run={(ids) => postBulk("/bulk/users/delete", { confirmCount: ids.length })(ids)}
        >
          {alsoElse.length > 0 && (
            <p className="rounded-lg border border-warning/40 bg-warning/5 px-3 py-2 text-sm" role="note" data-testid="bulk-delete-several-roles">
              {t("roles.dialog.severalDeleteBulk", { people: alsoElse.map((u) => `${label(u)} (${rolesInWords(u)})`).join("; ") })}
            </p>
          )}
        </BulkRunDialog>
      )}
    </>
  );
}

/** How often an open list of people or invitations is read again. */
const LIST_REFRESH_MS = 30_000;

function UserTable({
  role,
  search,
}: {
  role?: string;
  search: string;
}) {
  const queryClient = useQueryClient();
  const { data: users, isLoading, refetch } = useListUsers(role ? { role } : undefined, {
    // Someone accepting an invitation appears while the page is open.
    query: { refetchInterval: LIST_REFRESH_MS } as never,
  });
  const [viewStudentId, setViewStudentId] = useState<string | null>(null);
  const [viewTeacherId, setViewTeacherId] = useState<string | null>(null);
  const [testModeOverrides, setTestModeOverrides] = useState<
    Record<string, { enabled: boolean; adminAccess: boolean }>
  >({});

  const filtered = (users ?? []).filter((u) => {
    const name = `${u.firstName ?? ""} ${u.lastName ?? ""} ${u.email ?? ""}`.toLowerCase();
    return name.includes(search.toLowerCase());
  });
  const selection = useBulkSelection(filtered.map((u) => u.id));

  const [rolesOf, setRolesOf] = useState<{ id: string; name: string } | null>(null);

  if (isLoading) {
    return (
      <div className="space-y-3 p-4">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="h-9 w-9 rounded-full" />
            <div className="flex-1">
              <Skeleton className="h-4 w-32 mb-1" />
              <Skeleton className="h-3 w-48" />
            </div>
            <Skeleton className="h-7 w-20 rounded-full" />
            <Skeleton className="h-8 w-28" />
          </div>
        ))}
      </div>
    );
  }

  if (!users) return <div className="p-4"><LoadFailed onRetry={() => void refetch()} /></div>;

  if (filtered.length === 0) {
    // The bulk dialog keeps its key here too, so its result stays on screen
    // when the action (e.g. deleting everyone listed) empties the list.
    return (
      <>
        <EmptyState
          key="empty"
          icon={Users}
          title={search ? t("admin.users.noMatchTitle") : t("admin.users.noUsersTitle")}
          description={search ? t("admin.users.noMatchDesc") : t("admin.users.noUsersDesc")}
          className="m-4"
        />
        <UserBulkActions key="bulk" role={role} users={filtered as UserRow[]} selection={selection} />
      </>
    );
  }

  const handleExport = () => {
    const headers = [
      t("admin.users.csvFirstName"),
      t("admin.users.csvLastName"),
      t("admin.users.csvEmail"),
      t("admin.users.csvRole"),
      t("admin.users.csvStudentId"),
    ];
    const rows = filtered.map((u) => [
      u.firstName ?? "",
      u.lastName ?? "",
      u.email ?? "",
      rolesInWords(u as UserLike),
      (u as any).uniqueStudentId ?? "",
    ]);
    downloadCsv(`${role ?? "users"}.csv`, [headers, ...rows]);
  };

  const detailsFor = (u: UserLike) =>
    u.role === "student" ? () => setViewStudentId(u.id) : u.role === "teacher" ? () => setViewTeacherId(u.id) : undefined;

  const nameOf = (u: UserLike) => `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.email || t("admin.users.user");
  // What they are and what each role allows are chosen together, then confirmed.
  const rolesButton = (user: UserLike) => (
    <Button variant="outline" size="sm" className="h-auto min-h-9 max-w-full gap-1.5 py-1.5 text-xs" onClick={() => setRolesOf({ id: user.id, name: nameOf(user) })} aria-label={t("roles.dialog.editFor", { name: nameOf(user) })} data-testid={`roles-edit-${user.id}`}>
      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />{t("roles.dialog.edit")}
    </Button>
  );

  return (
    <>
    <div className="flex items-center justify-between gap-3 px-4 pt-3 sm:px-5">
      <p className="text-xs text-muted-foreground">{t("admin.users.showingCount", { count: filtered.length })}</p>
      <Button size="sm" variant="outline" className="rounded-full" onClick={handleExport}>
        <Download className="mr-2 h-4 w-4" />
        {t("admin.users.exportCsv")}
      </Button>
    </div>

    {/* Phones: one card per person instead of a sideways-scrolling table */}
    <label className="sm:hidden mt-2 flex items-center gap-3 px-4 py-2 text-sm text-muted-foreground">
      <BulkHeaderCheckbox selection={selection} />
      {t("bulk.bar.selectAllShown")}
    </label>
    <ul className="sm:hidden divide-y divide-border/70 mt-2" data-testid="users-cards">
      {filtered.map((user) => {
        const name = `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || user.email || t("admin.users.user");
        const open = detailsFor(user);
        return (
          <li key={user.id} className="px-4 py-3.5 space-y-3">
            <div className="flex items-center gap-3">
              <BulkRowCheckbox selection={selection} id={user.id} name={name} />
              <Avatar className="h-10 w-10 border shrink-0">
                <AvatarImage src={user.avatarUrl || ""} />
                <AvatarFallback className="text-xs bg-muted text-foreground/80 font-semibold">
                  {getInitials(user.firstName, user.lastName)}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                {open ? (
                  <button className="block max-w-full truncate text-left text-sm font-medium text-foreground hover:underline underline-offset-2" onClick={open}>
                    {name}
                  </button>
                ) : (
                  <p className="truncate text-sm font-medium text-foreground">{name}</p>
                )}
                <p className="truncate text-xs text-muted-foreground">{user.email}</p>
                {(heldBy(user as UserLike).length > 1) && <div className="mt-1">{roleBadges(user as UserLike)}</div>}
                <SuspendedBadge user={user as UserLike} />
              </div>
              <RowActions user={user} onViewDetails={open} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pl-[min(5rem,22vw)]">
              <MessagePersonButton target={messageTarget(user)} />
              {rolesButton(user as UserLike)}
              <TestModeToggle
                userId={user.id}
                userName={name}
                enabled={testModeOverrides[user.id]?.enabled ?? (user as any).testModeEnabled ?? false}
                adminAccess={testModeOverrides[user.id]?.adminAccess ?? (user as any).testModeAdminAccess ?? false}
                onChanged={(enabled, adminAccess) =>
                  setTestModeOverrides((prev) => ({ ...prev, [user.id]: { enabled, adminAccess } }))
                }
              />
            </div>
          </li>
        );
      })}
    </ul>

    <div className="hidden sm:block">
    <Table className="sq-sticky-head">
      <TableHeader>
        <TableRow className="bg-muted/30">
          <TableHead className="w-10"><BulkHeaderCheckbox selection={selection} /></TableHead>
          <TableHead className="font-semibold">{t("admin.users.colName")}</TableHead>
          <TableHead className="font-semibold">{t("admin.users.colEmail")}</TableHead>
          <TableHead className="font-semibold">{t("admin.users.colRole")}</TableHead>
          <TableHead className="font-semibold">{t("admin.users.colChangeRole")}</TableHead>
          <TableHead className="font-semibold">{t("admin.users.testMode")}</TableHead>
          <TableHead className="font-semibold text-right"><span className="sr-only">{t("admin.users.colActions")}</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {filtered.map((user) => (
          <TableRow key={user.id} className="hover:bg-muted/30" data-state={selection.isSelected(user.id) ? "selected" : undefined}>
            <TableCell className="w-10">
              <BulkRowCheckbox selection={selection} id={user.id} name={`${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || user.email || t("admin.users.user")} />
            </TableCell>
            <TableCell>
              {user.role === "student" || user.role === "teacher" ? (
                <button
                  className="flex items-center gap-3 text-left hover:underline decoration-dotted underline-offset-2"
                  onClick={() =>
                    user.role === "student" ? setViewStudentId(user.id) : setViewTeacherId(user.id)
                  }
                >
                  <Avatar className="h-8 w-8 border">
                    <AvatarImage src={user.avatarUrl || ""} />
                    <AvatarFallback className="text-xs bg-primary/10 text-primary font-semibold">
                      {getInitials(user.firstName, user.lastName)}
                    </AvatarFallback>
                  </Avatar>
                  <span className="font-medium text-foreground text-sm">
                    {user.firstName} {user.lastName}
                  </span>
                </button>
              ) : (
                <div className="flex items-center gap-3">
                  <Avatar className="h-8 w-8 border">
                    <AvatarImage src={user.avatarUrl || ""} />
                    <AvatarFallback className="text-xs bg-primary/10 text-primary font-semibold">
                      {getInitials(user.firstName, user.lastName)}
                    </AvatarFallback>
                  </Avatar>
                  <span className="font-medium text-foreground text-sm">
                    {user.firstName} {user.lastName}
                  </span>
                </div>
              )}
            </TableCell>
            <TableCell className="text-muted-foreground text-sm">{user.email}<SuspendedBadge user={user as UserLike} /></TableCell>
            <TableCell>{roleBadges(user as UserLike)}</TableCell>
            <TableCell>{rolesButton(user as UserLike)}</TableCell>
            <TableCell>
              <TestModeToggle
                userId={user.id}
                userName={`${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || user.email || t("admin.users.user")}
                enabled={testModeOverrides[user.id]?.enabled ?? (user as any).testModeEnabled ?? false}
                adminAccess={testModeOverrides[user.id]?.adminAccess ?? (user as any).testModeAdminAccess ?? false}
                onChanged={(enabled, adminAccess) =>
                  setTestModeOverrides((prev) => ({ ...prev, [user.id]: { enabled, adminAccess } }))
                }
              />
            </TableCell>
            <TableCell className="text-right">
              <div className="flex items-center justify-end gap-1.5">
                <MessagePersonButton target={messageTarget(user)} />
                <RowActions user={user} onViewDetails={detailsFor(user)} />
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
    </div>
    <UserBulkActions key="bulk" role={role} users={filtered as UserRow[]} selection={selection} />
    <RolesDialog userId={rolesOf?.id ?? ""} name={rolesOf?.name ?? ""} open={!!rolesOf} onOpenChange={(o) => !o && setRolesOf(null)} />
    <StudentDetailDialog
      studentId={viewStudentId}
      open={!!viewStudentId}
      onOpenChange={(v) => { if (!v) setViewStudentId(null); }}
    />
    <TeacherDetailDialog
      teacherId={viewTeacherId}
      open={!!viewTeacherId}
      onOpenChange={(v) => { if (!v) setViewTeacherId(null); }}
    />
    </>
  );
}

function InviteButton({
  role,
  onSent,
}: {
  role: "teacher" | "staff" | "student" | "parent";
  onSent: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [programId, setProgramId] = useState("");
  const [studentId, setStudentId] = useState("");
  const [courseIds, setCourseIds] = useState<string[]>([]);
  const invitesChanged = useTeacherInvitesChanged();
  const [loading, setLoading] = useState(false);
  const inviteLabel =
    role === "teacher"
      ? t("admin.users.inviteTeacher")
      : role === "staff"
        ? t("admin.users.inviteStaff")
        : role === "parent"
          ? t("admin.users.inviteParent")
          : t("admin.users.inviteStudent");
  const joinAsText =
    role === "teacher"
      ? t("admin.users.joinAsTeacher")
      : role === "staff"
        ? t("admin.users.joinAsStaff")
        : role === "parent"
          ? t("admin.users.joinAsParent")
          : t("admin.users.joinAsStudent");
  const placeholder =
    role === "teacher" ? "teacher@school.edu" : role === "staff" ? "staff@school.edu" : role === "parent" ? "parent@example.com" : "student@school.edu";
  const { data: programs } = useListPrograms({ query: { enabled: role === "student" && open } });
  const { data: students } = useListUsers({ role: "student" }, { query: { enabled: role === "parent" && open } });

  const handleSend = async () => {
    if (!email.trim()) return;
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email.trim())) {
      toast.error(t("admin.users.invalidEmail"));
      return;
    }
    if (role === "student" && !programId) {
      toast.error(t("admin.users.needProgram"));
      return;
    }
    if (role === "parent" && !studentId) {
      toast.error(t("admin.users.needStudent"));
      return;
    }
    if (role === "teacher" && !courseIds.length) {
      toast.error(t("admin.inviteCourses.need"));
      return;
    }
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch("/api/invitations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({
          email: email.trim(),
          role,
          programId: role === "student" && programId ? programId : undefined,
          studentId: role === "parent" && studentId ? studentId : undefined,
          courseIds: role === "teacher" ? courseIds : undefined,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(programRefusal(err.code) ?? (err.error || err.message || t("admin.users.inviteFailed")));
      }
      onSent();
      // Saved, but its e-mail didn't leave: it waits in the list as "not sent".
      if ((await res.json().catch(() => null))?.emailed === false) toast.warning(t("admin.users.invitationNotSent"));
      else toast.success(t("admin.users.invitationSent", { email: email.trim() }));
      setEmail("");
      setProgramId("");
      setStudentId("");
      setCourseIds([]);
      if (role === "teacher") void invitesChanged();
      setOpen(false);
    } catch (err: any) {
      toast.error(err.message || t("admin.users.inviteFailed"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" data-sq-action="invite">
          <UserPlus className="mr-2 h-4 w-4" />
          {inviteLabel}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{inviteLabel}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 mt-2">
          <div className="space-y-1.5">
            <Label htmlFor="adminusers-email-address">{t("admin.users.emailAddress")}</Label>
            <Input id="adminusers-email-address"
              type="email"
              placeholder={placeholder}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSend()}
              autoFocus
            />
          </div>
          {role === "student" && (
            <div className="space-y-1.5">
              <Label htmlFor="adminusers-program">{t("admin.users.programRequired")}</Label>
              <Select value={programId} onValueChange={setProgramId}>
                <SelectTrigger id="adminusers-program">
                  <SelectValue placeholder={t("admin.users.selectProgram")} />
                </SelectTrigger>
                <SelectContent>
                  {openPrograms(programs).map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {t("admin.users.programAutoEnroll")}
              </p>
            </div>
          )}
          {role === "parent" && (
            <div className="space-y-1.5">
              <Label htmlFor="adminusers-student">{t("admin.users.studentRequired")}</Label>
              <Select value={studentId} onValueChange={setStudentId}>
                <SelectTrigger id="adminusers-student">
                  <SelectValue placeholder={t("admin.users.selectStudent")} />
                </SelectTrigger>
                <SelectContent>
                  {(students ?? []).map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.firstName} {s.lastName}
                      {(s as any).uniqueStudentId ? ` (${(s as any).uniqueStudentId})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {t("admin.users.parentLinked")}
              </p>
            </div>
          )}
          {role === "teacher" && open && <InviteCoursesPicker value={courseIds} onChange={setCourseIds} />}
          <p className="text-xs text-muted-foreground">
            {joinAsText}
          </p>
          <Button
            className="w-full"
            onClick={handleSend}
            disabled={
              loading ||
              !email.trim() ||
              (role === "student" && !programId) ||
              (role === "parent" && !studentId) ||
              (role === "teacher" && !courseIds.length)
            }
          >
            {loading ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Send className="mr-2 h-4 w-4" />
            )}
            {t("admin.users.sendInvitation")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface BulkImportRowResult {
  email: string;
  success: boolean;
  code?: string;
  error?: string;
}

/**
 * CSV bulk roster import. Parsed entirely client-side (a spreadsheet export
 * is trivially malformed in ways a strict server-side CSV parser would
 * choke on — easier and safer to be lenient here and only send well-formed
 * JSON rows to the API) and sent to POST /invitations/bulk, which creates
 * one invitation per row through the exact same path as a single invite.
 * Expected header row: email, role, program (program only used/required
 * for student rows, matched by name against this school's programs).
 */
function BulkImportButton({ onImported }: { onImported: () => void }) {
  const [open, setOpen] = useState(false);
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<
    { email: string; role: string; programName?: string; studentIdentifier?: string; courseNames?: string[] }[]
  >([]);
  const [parseError, setParseError] = useState("");
  const [importing, setImporting] = useState(false);
  const [results, setResults] = useState<BulkImportRowResult[] | null>(null);
  const { data: programs, isError: programsFailed, refetch: refetchPrograms } = useListPrograms({ query: { enabled: open } });
  const { data: students, isError: studentsFailed, refetch: refetchStudents } = useListUsers({ role: "student" }, { query: { enabled: open } });
  const { data: courses, isError: coursesFailed, refetch: refetchCourses } = useListCourses(undefined, { query: { enabled: open } as never });
  // Names in the file are looked up in these: without them every row would be refused.
  const listsFailed = (programsFailed && !programs) || (studentsFailed && !students) || (coursesFailed && !courses);
  const picked = useLatest();

  const parseCsv = (text: string) => {
    const lines = readCsv(text);
    if (lines.length === 0) {
      setParseError(t("admin.users.fileEmpty"));
      setRows([]);
      return;
    }
    const header = lines[0].map((h) => h.trim().toLowerCase());
    const emailIdx = header.indexOf("email");
    const roleIdx = header.indexOf("role");
    const programIdx = header.indexOf("program");
    const studentIdx = header.indexOf("student");
    const coursesIdx = header.indexOf("courses");
    if (emailIdx === -1) {
      setParseError(t("admin.users.needEmailColumn"));
      setRows([]);
      return;
    }

    const parsed = lines.slice(1).map((line) => {
      const cols = line.map((c) => c.trim());
      return {
        email: cols[emailIdx] ?? "",
        role: (roleIdx !== -1 ? cols[roleIdx] : "") || "student",
        programName: programIdx !== -1 ? cols[programIdx] : undefined,
        studentIdentifier: studentIdx !== -1 ? cols[studentIdx] : undefined,
        courseNames: coursesIdx !== -1 ? (cols[coursesIdx] ?? "").split(";").map((c) => c.trim()).filter(Boolean) : undefined,
      };
    }).filter((r) => r.email);

    if (parsed.length === 0) {
      setParseError(t("admin.users.noEmailRows"));
      setRows([]);
      return;
    }
    if (parsed.length > 500) {
      setParseError(t("admin.users.tooManyRows", { count: parsed.length }));
      setRows([]);
      return;
    }
    setParseError("");
    setRows(parsed);
  };

  const handleFile = (file: File) => {
    setFileName(file.name);
    setResults(null);
    setRows([]);
    setParseError("");
    const current = picked();
    void readTextFile(file).then((text) => { if (current()) parseCsv(text); });
  };

  const handleImport = async () => {
    setImporting(true);
    try {
      // An open program wins over a closed one of the same name (last season's).
      // A name two of them share is not a match: the other family would be let in.
      const shared = (names: string[]) => new Set(names.filter((n, i) => names.indexOf(n) !== i));
      const nameOf = (s: { firstName?: string | null; lastName?: string | null }) => `${s.firstName ?? ""} ${s.lastName ?? ""}`.replace(/\s+/g, " ").trim().toLowerCase();
      const namesakes = shared((students ?? []).map(nameOf));
      const samePrograms = shared(openPrograms(programs).map((p) => p.name.toLowerCase()));
      const programByName = new Map([...(programs ?? []).filter((p) => p.isActive === false), ...openPrograms(programs)].map((p) => [p.name.toLowerCase(), p.id]));
      // Matched by the student's number in this school first (unambiguous;
      // the T-/S- prefix and letter case don't matter), falling back to
      // full name when only one student has it.
      const numberKey = (v: string) => v.trim().replace(/^[ts]-/i, "").toLowerCase();
      const studentById = new Map(
        (students ?? [])
          .filter((s) => !!(s as any).uniqueStudentId)
          .map((s): [string, string] => [numberKey(String((s as any).uniqueStudentId)), s.id])
      );
      const studentByName = new Map(
        (students ?? []).map((s) => [nameOf(s), s.id])
      );
      // A course by its code, else by its name when only one has it.
      const courseCalled = (name: string) => {
        const is = (v: string | null | undefined) => (v ?? "").trim().toLowerCase() === name.toLowerCase();
        const byCode = (courses ?? []).filter((c) => is(c.code));
        return byCode.length ? byCode : (courses ?? []).filter((c) => is(c.title));
      };
      const courseProblem = (names: string[] | undefined) => {
        if (!names?.length) return t("admin.users.teacherNeedsCourse");
        for (const name of names) {
          const found = courseCalled(name);
          const byCode = found.some((c) => (c.code ?? "").trim().toLowerCase() === name.toLowerCase());
          if (found.length !== 1) return t(!found.length ? "admin.users.unknownCourse" : byCode ? "admin.users.sameCourseCode" : "admin.users.sameCourseName", { name });
        }
        return null;
      };
      const unclear: BulkImportRowResult[] = [];
      const payloadRows = rows.flatMap((r) => {
        const identifier = r.studentIdentifier?.replace(/\s+/g, " ").toLowerCase();
        const why =
          r.role === "parent" && identifier && !studentById.has(numberKey(identifier)) && namesakes.has(identifier)
            ? t("admin.users.sameStudentName", { name: r.studentIdentifier })
            : r.role === "student" && r.programName && samePrograms.has(r.programName.toLowerCase())
              ? t("admin.users.sameProgramName", { name: r.programName })
              : r.role === "teacher"
                ? courseProblem(r.courseNames)
                : null;
        if (why) {
          unclear.push({ email: r.email, success: false, error: why });
          return [];
        }
        return {
          email: r.email,
          role: r.role,
          programId: r.programName ? programByName.get(r.programName.toLowerCase()) : undefined,
          studentId:
            r.role === "parent" && identifier
              ? studentById.get(numberKey(identifier)) ?? studentByName.get(identifier)
              : undefined,
          courseIds: r.role === "teacher" ? r.courseNames!.map((name) => courseCalled(name)[0].id) : undefined,
        };
      });
      if (!payloadRows.length) {
        setResults(unclear);
        return;
      }

      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch("/api/invitations/bulk", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({ rows: payloadRows }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || t("admin.users.bulkFailed"));

      setResults([...unclear, ...(body.results ?? [])]);
      onImported();
      if (body.failed === 0 && !unclear.length) {
        toast.success(t("admin.users.invitedAll", { count: body.succeeded }));
      } else {
        toast.warning(t("admin.users.invitedSome", { succeeded: body.succeeded, total: rows.length, failed: body.failed + unclear.length }));
      }
    } catch (err: any) {
      toast.error(err.message || t("admin.users.bulkFailed"));
    } finally {
      setImporting(false);
    }
  };

  const reset = () => {
    setFileName("");
    setRows([]);
    setParseError("");
    setResults(null);
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Upload className="mr-2 h-4 w-4" />
          {t("admin.users.importCsv")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("admin.users.bulkTitle")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 mt-2">
          <p className="text-xs text-muted-foreground">
            <Rich text={t("admin.users.bulkHelp")} tags={{ c: (s) => <code className="bg-muted px-1 rounded">{s}</code> }} />
          </p>
          <Input
            type="file"
            aria-label={t("admin.users.importCsv")}
            accept=".csv,text/csv"
            onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])}
          />
          {fileName && !parseError && rows.length > 0 && !results && (
            <p className="text-sm text-muted-foreground">
              {t("admin.users.rowsReady", { file: fileName, count: rows.length })}
            </p>
          )}
          {parseError && <p className="text-sm text-destructive" role="alert">{parseError}</p>}
          {listsFailed && <LoadFailed onRetry={() => { void refetchPrograms(); void refetchStudents(); void refetchCourses(); }} />}

          {results && (
            <div className="max-h-56 overflow-y-auto space-y-1 border rounded-lg p-2">
              {results.map((r) => (
                <div key={r.email} className="flex items-start justify-between text-xs gap-2" data-testid="invite-row-result">
                  <span className="min-w-0 break-words">
                    {r.email}
                    {!r.success && <span className="block text-muted-foreground">{programRefusal(r.code) ?? platformRefusal(r.code) ?? r.error}</span>}
                  </span>
                  {r.success ? (
                    <Badge variant="outline" className="text-success border-success/30 bg-success/10 shrink-0">{t("admin.users.invited")}</Badge>
                  ) : (
                    <Badge variant="outline" className="text-destructive border-destructive/30 bg-destructive/5 shrink-0">
                      {t("admin.users.failed")}
                    </Badge>
                  )}
                </div>
              ))}
            </div>
          )}

          <Button
            className="w-full"
            onClick={handleImport}
            disabled={importing || !programs || !students || !courses || rows.length === 0 || !!parseError || !!results}
          >
            {importing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {results ? t("admin.users.done") : rows.length ? t("admin.users.importN", { count: rows.length }) : t("admin.users.importPeople")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface Invitation {
  id: string;
  email: string;
  role: string;
  status: string;
  created_at: string;
  expires_at: string;
  accepted_at?: string | null;
  programName?: string | null;
  /** An open teacher invitation: the courses they teach once they accept. */
  courses?: InvitedCourse[];
  archived?: boolean;
  /** prior-grades.sql: "held" = imported without emailing it yet. */
  email_status?: string | null;
  /** Sent less than ten minutes ago: when it may be sent again. */
  sendAgainAt?: string | null;
}

function statusBadge(status: string, emailStatus?: string | null) {
  if (status === "pending" && emailStatus === "held") {
    return <Badge variant="outline" className="border-primary/40 text-primary" data-testid="invite-held">{t("onboard.invites.notSent")}</Badge>;
  }
  switch (status) {
    case "accepted":
      return <Badge className="bg-success/10 text-success border-success/30 border">{t("admin.users.accepted")}</Badge>;
    case "expired":
      return <Badge className="bg-destructive/10 text-destructive border-destructive/30 border">{t("admin.users.expired")}</Badge>;
    default:
      return <Badge className="bg-warning/10 text-warning border-warning/30 border">{t("admin.users.pending")}</Badge>;
  }
}

function InvitationsTab({
  refreshKey,
  roleFilter,
  hideAccepted,
}: {
  refreshKey: number;
  roleFilter?: string;
  hideAccepted?: boolean;
}) {
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [review, setReview] = useState<{ list: InviteToReview[] | null; canKeep: boolean }>({ list: [], canKeep: false });
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [coursesOf, setCoursesOf] = useState<TeacherInvite | null>(null);
  const busy = useRef(false);
  busy.current = busyId !== null;

  // `quiet`: refresh in place (after a bulk action) without the loading
  // skeleton, which would unmount the open result dialog.
  const queryClient = useQueryClient();
  const waiting = useRef<string | null>(null);
  const load = (quiet = false) => {
    let cancelled = false;
    if (!quiet) {
      setLoading(true);
      setFetchError("");
    }
    supabase.auth.getSession().then(({ data: { session } }) => {
      fetch("/api/invitations", {
        headers: { Authorization: `Bearer ${session?.access_token}` },
      })
        .then((r) => r.json())
        .then((data) => {
          if (!cancelled) {
            if (data.error) {
              if (!quiet) setFetchError(data.error);
              return;
            }
            const list: Invitation[] = data.invitations ?? [];
            // One was accepted since: that person is on the lists now.
            const pending = list.filter((i) => i.status === "pending").map((i) => i.id).join();
            if (waiting.current !== null && waiting.current !== pending) void queryClient.invalidateQueries({ queryKey: getListUsersQueryKey() });
            waiting.current = pending;
            setFetchError("");
            setInvitations(list);
            setReview({ list: data.review === undefined ? [] : data.review, canKeep: data.canKeep === true });
          }
        })
        .catch(() => { if (!cancelled && !quiet) setFetchError(t("admin.users.loadInvitationsFailed")); })
        .finally(() => { if (!cancelled) setLoading(false); });
    });
    return () => { cancelled = true; };
  };

  useEffect(() => load(), [refreshKey]);
  // Kept up to date while it is open, and when the person comes back to it.
  useCameBack(() => load(true));
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !busy.current) load(true);
    }, LIST_REFRESH_MS);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleArchive = async (inv: Invitation) => {
    setBusyId(inv.id);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`/api/invitations/${inv.id}/archive`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({ archived: !inv.archived }),
      });
      if (!res.ok) throw new Error(t("admin.users.updateInvitationFailed"));
      setInvitations((prev) =>
        prev.map((i) => (i.id === inv.id ? { ...i, archived: !inv.archived } : i))
      );
      toast.success(inv.archived ? t("admin.users.unarchived") : t("admin.users.archived"));
    } catch (err: any) {
      toast.error(err.message || t("admin.users.updateInvitationFailed"));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (inv: Invitation) => {
    setBusyId(inv.id);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`/api/invitations/${inv.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${session?.access_token}` },
      });
      if (!res.ok) throw new Error(t("admin.users.deleteInvitationFailed"));
      setInvitations((prev) => prev.filter((i) => i.id !== inv.id));
      toast.success(t("admin.users.invitationDeleted"));
    } catch (err: any) {
      toast.error(err.message || t("admin.users.deleteInvitationFailed"));
    } finally {
      setBusyId(null);
    }
  };

  const visible = invitations
    .filter((inv) => !roleFilter || inv.role === roleFilter)
    .filter((inv) => !hideAccepted || inv.status !== "accepted");
  // Archived invitations only show in the main Invitations tab's "View
  // Archived" mode; the role-filtered lists embedded in the Teachers /
  // Students / Staff tabs always show active ones.
  const showingArchived = !roleFilter && showArchived;
  const shown = visible.filter((inv) => !!inv.archived === showingArchived);
  const selection = useBulkSelection(shown.map((inv) => inv.id));
  const [bulk, setBulk] = useState<null | "archive" | "delete" | "send">(null);
  const [bulkItems, setBulkItems] = useState<BulkItem[]>([]);
  const openBulk = (a: "archive" | "delete" | "send", ids: string[] = selection.selectedIds) => {
    // (From the notice above the list, also archived ones.)
    const emailById = new Map([...invitations, ...(review.list ?? [])].map((inv) => [inv.id, inv.email]));
    setBulkItems(ids.map((id) => ({ id, label: emailById.get(id) ?? id })));
    setBulk(a);
  };
  const goneSender = new Map((review.list ?? []).map((r) => [r.id, r]));
  const held = shown.filter((inv) => inv.status === "pending" && inv.email_status === "held");

  if (loading) {
    return (
      <div className="p-6 space-y-3">
        {[1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}
      </div>
    );
  }

  if (fetchError) {
    return (
      <div className="text-center py-12 text-muted-foreground">
        <p role="alert" className="text-sm text-destructive">{fetchError}</p>
      </div>
    );
  }

  const bulkDialog = (
    <BulkRunDialog
      key="bulk-dialog"
      open={bulk !== null}
      onOpenChange={(o) => !o && setBulk(null)}
      items={bulkItems}
      destructive={bulk === "delete"}
      title={
        bulk === "send"
          ? t("onboard.invites.sendTitle", { count: bulkItems.length })
          : bulk === "delete"
          ? t("bulk.invitations.deleteTitle", { count: bulkItems.length })
          : showingArchived
            ? t("bulk.invitations.unarchiveTitle", { count: bulkItems.length })
            : t("bulk.invitations.archiveTitle", { count: bulkItems.length })
      }
      description={bulk === "send" ? t("onboard.invites.sendDesc") : bulk === "delete" ? t("bulk.invitations.deleteDesc") : showingArchived ? t("bulk.invitations.unarchiveDesc") : t("bulk.invitations.archiveDesc")}
      confirmLabel={
        bulk === "send"
          ? t("onboard.invites.sendConfirm", { count: bulkItems.length })
          : bulk === "delete"
          ? t("bulk.invitations.deleteConfirm", { count: bulkItems.length })
          : showingArchived
            ? t("bulk.invitations.unarchiveConfirm", { count: bulkItems.length })
            : t("bulk.invitations.archiveConfirm", { count: bulkItems.length })
      }
      run={bulk === "send" ? postBulk("/bulk/invitations/send", {}) : bulk === "delete" ? postBulk("/bulk/invitations/delete", {}) : postBulk("/bulk/invitations/archive", { archived: !showingArchived })}
      onFinished={() => {
        selection.clear();
        load(true);
      }}
    />
  );

  // Kept mounted (same key) when an action empties this list, so its result stays on screen.
  if (shown.length === 0 && roleFilter) return <div>{bulkDialog}</div>;

  return (
    <div>
      {!roleFilter && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b">
          <p className="text-sm text-muted-foreground">
            {showArchived ? t("admin.users.archivedInvitations") : t("admin.users.sentInvitations")}
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2">
          {!showArchived && held.length > 0 && (
            <Button size="sm" onClick={() => openBulk("send", held.map((inv) => inv.id))} data-testid="send-held-invitations">
              <Send className="mr-2 h-3.5 w-3.5" />{t("onboard.invites.sendAllHeld", { count: held.length })}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => setShowArchived((v) => !v)}>
            {showArchived ? (
              <><ArchiveRestore className="mr-2 h-3.5 w-3.5" />{t("admin.users.viewActive")}</>
            ) : (
              <><Archive className="mr-2 h-3.5 w-3.5" />{t("admin.users.viewArchived")}</>
            )}
          </Button>
          </div>
        </div>
      )}

      {!roleFilter && (
        <InvitesToReview review={review.list} canKeep={review.canKeep} onCancel={(list) => openBulk("delete", list.map((i) => i.id))} onChanged={() => load(true)} />
      )}

      {shown.length === 0 ? (
        <EmptyState
          compact
          icon={Mail}
          title={showingArchived ? t("admin.users.noArchived") : t("admin.users.noInvitations")}
          className="m-4"
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/30">
              <TableHead className="w-10"><BulkHeaderCheckbox selection={selection} label={t("bulk.invitations.selectAll")} /></TableHead>
              <TableHead className="font-semibold">{t("admin.users.colEmail")}</TableHead>
              <TableHead className="font-semibold">{t("admin.users.colRole")}</TableHead>
              <TableHead className="font-semibold hidden sm:table-cell">{t("admin.users.colStatus")}</TableHead>
              <TableHead className="font-semibold hidden md:table-cell">{t("admin.users.colSent")}</TableHead>
              <TableHead className="font-semibold hidden sm:table-cell">{t("admin.users.colAcceptedExpires")}</TableHead>
              <TableHead className="font-semibold text-right">{t("admin.users.colActions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((inv) => (
              <TableRow key={inv.id} data-state={selection.isSelected(inv.id) ? "selected" : undefined}>
                <TableCell className="w-10 pr-0">
                  <BulkRowCheckbox selection={selection} id={inv.id} name={inv.email} />
                </TableCell>
                <TableCell className="font-medium text-sm max-w-[9rem] sm:max-w-none">
                  <div className="min-w-0">
                    <span className="block truncate">{inv.email}</span>
                    <span className="mt-1 block sm:hidden">{statusBadge(inv.status, inv.email_status)}</span>
                    {goneSender.has(inv.id) && <span className="mt-1 block whitespace-normal text-xs font-normal text-warning" data-testid="invite-sender-gone">{senderGone(goneSender.get(inv.id)!)}</span>}
                    {inv.sendAgainAt && <span className="mt-1 block whitespace-normal text-xs font-normal text-muted-foreground" data-testid="invite-send-again">{t("admin.users.sendAgainFrom", { time: formatTime(inv.sendAgainAt) })}</span>}
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {inv.role === "teacher" ? (
                      <Badge className="bg-primary/10 text-primary border-primary/30 border">{t("admin.users.teacher")}</Badge>
                    ) : inv.role === "staff" ? (
                      <Badge className="bg-warning/10 text-warning border-warning/30 border">{t("admin.users.staff")}</Badge>
                    ) : inv.role === "student" ? (
                      <Badge className="bg-success/10 text-success border-success/30 border">{t("admin.users.student")}</Badge>
                    ) : (
                      <Badge variant="outline" className="capitalize">{roleText(inv.role)}</Badge>
                    )}
                    {inv.programName && (
                      <Badge className="bg-primary/10 text-primary border-primary/30 border text-xs">
                        {inv.programName}
                      </Badge>
                    )}
                  </div>
                  {inv.role === "teacher" && inv.status === "pending" && (
                    <button
                      type="button"
                      className="mt-1 block max-w-[16rem] text-left text-xs text-primary underline-offset-2 hover:underline"
                      onClick={() => setCoursesOf({ id: inv.id, email: inv.email, courses: inv.courses ?? [] })}
                      data-testid={`invite-courses-${inv.email}`}
                    >
                      {inv.courses?.length ? t("admin.inviteCourses.willTeach", { courses: inv.courses.map((c) => c.title).join(", ") }) : t("admin.inviteCourses.choose")}
                    </button>
                  )}
                </TableCell>
                <TableCell className="hidden sm:table-cell">{statusBadge(inv.status, inv.email_status)}</TableCell>
                <TableCell className="text-sm text-muted-foreground hidden md:table-cell">
                  {formatDate(inv.created_at)}
                </TableCell>
                <TableCell className="text-sm text-muted-foreground hidden sm:table-cell">
                  {inv.status === "accepted" && inv.accepted_at
                    ? formatDate(inv.accepted_at)
                    : inv.status === "expired"
                    ? "—"
                    : inv.email_status === "held"
                    ? t("onboard.invites.waiting")
                    : t("admin.users.expires", { date: formatDate(inv.expires_at, { month: "short", day: "numeric" }) })}
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-foreground"
                      disabled={busyId === inv.id}
                      onClick={() => handleArchive(inv)}
                      title={inv.archived ? t("admin.users.unarchive") : t("admin.users.archive")}
                      aria-label={inv.archived ? t("admin.users.unarchiveFor", { email: inv.email }) : t("admin.users.archiveFor", { email: inv.email })}
                    >
                      {inv.archived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
                    </Button>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-muted-foreground hover:text-destructive"
                          disabled={busyId === inv.id}
                          title={t("common.delete")}
                          aria-label={t("admin.users.deleteFor", { email: inv.email })}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>{t("admin.users.deleteInvitationTitle")}</AlertDialogTitle>
                          <AlertDialogDescription>
                            <Rich text={t("admin.users.deleteInvitationDesc", { email: inv.email })} tags={{ b: (s) => <strong>{s}</strong> }} />
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                          <AlertDialogAction
                            onClick={() => handleDelete(inv)}
                            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                          >
                            {t("common.delete")}
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <InviteCoursesDialog invite={coursesOf} onClose={() => setCoursesOf(null)} onSaved={() => load(true)} />
      <BulkActionBar
        selection={selection}
        label={t("bulk.invitations.barLabel")}
        actions={[
          { key: "send", label: t("onboard.invites.send"), icon: Send, onClick: () => openBulk("send"), testId: "bulk-invitations-send" },
          {
            key: "archive",
            label: showingArchived ? t("bulk.invitations.unarchive") : t("bulk.invitations.archive"),
            icon: showingArchived ? ArchiveRestore : Archive,
            onClick: () => openBulk("archive"),
            testId: "bulk-invitations-archive",
          },
          { key: "delete", label: t("bulk.invitations.delete"), icon: Trash2, onClick: () => openBulk("delete"), variant: "destructive", testId: "bulk-invitations-delete" },
        ]}
      />
      {bulkDialog}
    </div>
  );
}

export default function AdminUsers() {
  const [search, setSearch] = useState("");
  // ?tab=students opens that tab (e.g. "Invite a walk-in student" from Admissions).
  const [activeTab, setActiveTab] = useState(() => {
    const tab = new URLSearchParams(window.location.search).get("tab");
    return tab && ["teachers", "students", "staff", "parents", "admins", "invitations"].includes(tab) ? tab : "teachers";
  });
  const [inviteRefreshKey, setInviteRefreshKey] = useState(0);
  const addInvite = () => setInviteRefreshKey((k) => k + 1);

  return (
    <AdminLayout>
      <BackLink href="/dashboard/admin" label={t("admin.users.backToDashboard")} />
      <div className="space-y-6 sq-wrap-buttons">
        {/* Header */}
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <h1>{t("admin.users.title")}</h1>
            <p className="text-muted-foreground">
              {t("admin.users.subtitle")}
            </p>
          </div>
          {/* Search */}
          <div className="relative w-full lg:max-w-sm">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
            <Input
              className="h-11 rounded-full pl-10 bg-card"
              placeholder={t("admin.users.search")}
              aria-label={t("admin.users.search")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {/* The owner's page: what each other admin is allowed (drawn for the owner only). */}
        <OwnerPowersCard />

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="w-full justify-start overflow-x-auto no-scrollbar border-b rounded-none bg-transparent p-0 h-auto gap-0">
            {[
              { value: "teachers", label: t("admin.users.tabTeachers"), icon: Users },
              { value: "students", label: t("admin.users.tabStudents"), icon: GraduationCap },
              { value: "staff", label: t("admin.users.tabStaff"), icon: Briefcase },
              { value: "parents", label: t("admin.users.tabParents"), icon: Users },
              { value: "admins", label: t("roles.dialog.tabAdmins"), icon: ShieldCheck },
              { value: "invitations", label: t("admin.users.tabInvitations"), icon: Mail },
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <TabsTrigger
                  key={tab.value}
                  value={tab.value}
                  className="flex shrink-0 items-center gap-1.5 rounded-none border-b-2 border-transparent text-muted-foreground data-[state=active]:text-foreground data-[state=active]:border-gold data-[state=active]:bg-transparent data-[state=active]:shadow-none px-4 py-3 text-sm font-medium"
                >
                  <Icon className="h-4 w-4" />
                  {tab.label}
                </TabsTrigger>
              );
            })}
          </TabsList>

          <TabsContent value="admins" className="mt-5 space-y-5">
            <Card className="border-0 shadow-sm">
              <div className="border-b px-4 py-4 sm:px-5">
                <p className="text-sm text-muted-foreground">{t("roles.dialog.adminsDesc")}</p>
              </div>
              <CardContent className="p-0">
                <UserTable role="admin" search={search} />
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="teachers" className="mt-5 space-y-5">
            <Card className="border-0 shadow-sm">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between px-4 py-4 border-b sm:px-5">
                <p className="text-sm text-muted-foreground">{t("admin.users.teachersDesc")}</p>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <BulkImportButton onImported={addInvite} />
                  <InviteButton role="teacher" onSent={addInvite} />
                </div>
              </div>
              <CardContent className="p-0">
                <UserTable role="teacher" search={search} />
              </CardContent>
            </Card>
            <Card className="border-0 shadow-sm overflow-hidden">
              <div className="px-4 py-3 border-b sm:px-5">
                <p className="sq-label text-muted-foreground">{t("admin.users.pendingInvitations")}</p>
              </div>
              <InvitationsTab refreshKey={inviteRefreshKey} roleFilter="teacher" hideAccepted />
            </Card>
          </TabsContent>

          <TabsContent value="students" className="mt-5 space-y-5">
            <Card className="border-0 shadow-sm">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between px-4 py-4 border-b sm:px-5">
                <p className="text-sm text-muted-foreground">
                  {t("admin.users.studentsDesc")}
                </p>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <BulkImportButton onImported={addInvite} />
                  <InviteButton role="student" onSent={addInvite} />
                </div>
              </div>
              <CardContent className="p-0">
                <UserTable role="student" search={search} />
              </CardContent>
            </Card>
            <Card className="border-0 shadow-sm overflow-hidden">
              <div className="px-4 py-3 border-b sm:px-5">
                <p className="sq-label text-muted-foreground">{t("admin.users.pendingInvitations")}</p>
              </div>
              <InvitationsTab refreshKey={inviteRefreshKey} roleFilter="student" hideAccepted />
            </Card>
          </TabsContent>

          <TabsContent value="staff" className="mt-5 space-y-5">
            <Card className="border-0 shadow-sm">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between px-4 py-4 border-b sm:px-5">
                <p className="text-sm text-muted-foreground">{t("admin.users.staffDesc")}</p>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <BulkImportButton onImported={addInvite} />
                  <InviteButton role="staff" onSent={addInvite} />
                </div>
              </div>
              <CardContent className="p-0">
                <UserTable role="staff" search={search} />
              </CardContent>
            </Card>
            <Card className="border-0 shadow-sm overflow-hidden">
              <div className="px-4 py-3 border-b sm:px-5">
                <p className="sq-label text-muted-foreground">{t("admin.users.pendingInvitations")}</p>
              </div>
              <InvitationsTab refreshKey={inviteRefreshKey} roleFilter="staff" hideAccepted />
            </Card>
          </TabsContent>

          <TabsContent value="parents" className="mt-5 space-y-5">
            <Card className="border-0 shadow-sm">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between px-4 py-4 border-b sm:px-5">
                <p className="text-sm text-muted-foreground">{t("admin.users.parentsDesc")}</p>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <BulkImportButton onImported={addInvite} />
                  <InviteButton role="parent" onSent={addInvite} />
                </div>
              </div>
              <CardContent className="p-0">
                <UserTable role="parent" search={search} />
              </CardContent>
            </Card>
            <Card className="border-0 shadow-sm overflow-hidden">
              <div className="px-4 py-3 border-b sm:px-5">
                <p className="sq-label text-muted-foreground">{t("admin.users.pendingInvitations")}</p>
              </div>
              <InvitationsTab refreshKey={inviteRefreshKey} roleFilter="parent" hideAccepted />
            </Card>
          </TabsContent>

          <TabsContent value="invitations" className="mt-5">
            <Card className="border-0 shadow-sm">
              <CardContent className="p-0">
                <InvitationsTab refreshKey={inviteRefreshKey} />
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </AdminLayout>
  );
}
