import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Copy, KeyRound, MailPlus, PauseCircle, PlayCircle, Send, ShieldCheck, UserMinus, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, LoadFailed, LoadingRows } from "@/components/common/States";
import { supabase } from "@/lib/supabase";
import { t } from "@/i18n";
import { formatDateTime } from "@/i18n/format";
import {
  DEFAULT_SUPERVISOR_PERMISSIONS,
  PLATFORM_AREAS,
  PLATFORM_PERMISSIONS,
  RISK_CLASSES,
  impliedBy,
  withImplied,
} from "@/lib/platformPermissions";

/**
 * Platform team (super admins only): invite platform supervisors, choose
 * what each one can do, suspend / reinstate them and remove them. The API
 * (routes/platform-team.ts) enforces that only a super admin gets here.
 */

interface Supervisor {
  id: string;
  name: string;
  email: string | null;
  permissions: string[];
  effectivePermissions: string[];
  suspended: boolean;
  lastActive: string | null;
  invitedAt: string | null;
}

interface TeamResponse {
  setupRequired: boolean;
  supervisors: Supervisor[];
}

interface InviteResult {
  emailSent: boolean;
  emailError: string | null;
  link: { kind: "set_up" | "sign_in"; url: string };
}

async function api(url: string, options: RequestInit = {}) {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + (data.session?.access_token ?? ""), ...(options.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || t("superAdmin.team.failed"));
  return body;
}

export function RiskBadge({ risk }: { risk: keyof typeof RISK_CLASSES }) {
  return <span className={`text-[11px] px-1.5 py-0.5 rounded-full font-medium whitespace-nowrap ${RISK_CLASSES[risk]}`}>{t(`superAdmin.team.risk.${risk}`)}</span>;
}

/** Checkbox list grouped by area, with risk badges. Implied read permissions show as included. */
function PermissionPicker({ value, onChange, idPrefix }: { value: string[]; onChange: (next: string[]) => void; idPrefix: string }) {
  const set = new Set(value);
  const toggle = (id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    onChange(PLATFORM_PERMISSIONS.map((p) => p.id).filter((p) => next.has(p)));
  };
  return (
    <div className="space-y-4" data-testid="permission-picker">
      {PLATFORM_AREAS.map((area) => (
        <fieldset key={area} className="space-y-2">
          <legend className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">{t(`superAdmin.team.area.${area}`)}</legend>
          {PLATFORM_PERMISSIONS.filter((p) => p.area === area).map((p) => {
            const via = set.has(p.id) ? [] : impliedBy(p.id, set);
            const inputId = `${idPrefix}-${p.id}`;
            return (
              <div key={p.id} className="flex items-start gap-3 rounded-md border border-border p-2.5">
                <Checkbox
                  id={inputId}
                  checked={set.has(p.id) || via.length > 0}
                  disabled={via.length > 0}
                  onCheckedChange={(v) => toggle(p.id, v === true)}
                  className="mt-0.5"
                  data-perm={p.id}
                />
                <label htmlFor={inputId} className="min-w-0 flex-1 cursor-pointer">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-foreground">{t(`superAdmin.team.perm.${p.id}.label`)}</span>
                    <RiskBadge risk={p.risk} />
                  </span>
                  <span className="block text-xs text-muted-foreground mt-0.5">{t(`superAdmin.team.perm.${p.id}.desc`)}</span>
                  {via.length > 0 && (
                    <span className="block text-xs text-muted-foreground mt-0.5 italic">
                      {t("superAdmin.team.includedWith", { names: via.map((v) => t(`superAdmin.team.perm.${v}.label`)).join(", ") })}
                    </span>
                  )}
                </label>
              </div>
            );
          })}
        </fieldset>
      ))}
      <p className="text-xs text-muted-foreground">{t("superAdmin.team.neverGrantable")}</p>
    </div>
  );
}

function LinkNotice({ result, onClose }: { result: InviteResult | null; onClose: () => void }) {
  if (!result) return null;
  return (
    <div className="rounded-lg border border-border bg-card p-4 space-y-2" role="status">
      <p className="text-sm text-foreground">
        {result.emailSent ? t("superAdmin.team.inviteSent") : t("superAdmin.team.inviteNotSent", { error: result.emailError ?? "" })}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            navigator.clipboard?.writeText(result.link.url).then(
              () => toast.success(t("superAdmin.team.linkCopied")),
              () => toast.error(t("superAdmin.team.failed")),
            );
          }}
        >
          <Copy size={14} className="mr-1.5" /> {t("superAdmin.team.copyLink")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>{t("superAdmin.team.dismiss")}</Button>
      </div>
      <p className="text-xs text-muted-foreground">{result.link.kind === "set_up" ? t("superAdmin.team.linkSetUp") : t("superAdmin.team.linkSignIn")}</p>
    </div>
  );
}

export default function PlatformTeam({ refreshKey }: { refreshKey: number }) {
  const [data, setData] = useState<TeamResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invite, setInvite] = useState({ email: "", firstName: "", lastName: "", permissions: [...DEFAULT_SUPERVISOR_PERMISSIONS] });
  const [saving, setSaving] = useState(false);
  const [lastLink, setLastLink] = useState<InviteResult | null>(null);
  const [editing, setEditing] = useState<{ sup: Supervisor; permissions: string[] } | null>(null);
  const [removing, setRemoving] = useState<Supervisor | null>(null);

  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    setFailed(false);
    setLoading(true);
    try {
      setData((await api("/api/super-admin/platform-team")) as TeamResponse);
    } catch (err) {
      setFailed(true);
      toast.error(err instanceof Error ? err.message : t("superAdmin.team.failed"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const sendInvite = async () => {
    setSaving(true);
    try {
      const res = (await api("/api/super-admin/platform-team/invite", { method: "POST", body: JSON.stringify(invite) })) as InviteResult;
      toast.success(t("superAdmin.team.invited", { email: invite.email }));
      setLastLink(res);
      setInviteOpen(false);
      setInvite({ email: "", firstName: "", lastName: "", permissions: [...DEFAULT_SUPERVISOR_PERMISSIONS] });
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("superAdmin.team.failed"));
    } finally {
      setSaving(false);
    }
  };

  const savePermissions = async () => {
    if (!editing) return;
    setSaving(true);
    try {
      await api(`/api/super-admin/platform-team/${editing.sup.id}/permissions`, { method: "PATCH", body: JSON.stringify({ permissions: editing.permissions }) });
      toast.success(t("superAdmin.team.permissionsSaved"));
      setEditing(null);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("superAdmin.team.failed"));
    } finally {
      setSaving(false);
    }
  };

  const setSuspended = async (sup: Supervisor, suspended: boolean) => {
    try {
      await api(`/api/super-admin/platform-team/${sup.id}/suspend`, { method: "PATCH", body: JSON.stringify({ suspended }) });
      toast.success(suspended ? t("superAdmin.team.suspendedToast", { name: sup.name }) : t("superAdmin.team.reinstatedToast", { name: sup.name }));
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("superAdmin.team.failed"));
    }
  };

  const resend = async (sup: Supervisor) => {
    try {
      setLastLink((await api(`/api/super-admin/platform-team/${sup.id}/resend`, { method: "POST" })) as InviteResult);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("superAdmin.team.failed"));
    }
  };

  const remove = async () => {
    if (!removing) return;
    setSaving(true);
    try {
      await api(`/api/super-admin/platform-team/${removing.id}`, { method: "DELETE" });
      toast.success(t("superAdmin.team.removedToast", { name: removing.name }));
      setRemoving(null);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("superAdmin.team.failed"));
    } finally {
      setSaving(false);
    }
  };

  const emailOk = /^[^\s@,;<>%]+@[^\s@,;<>%]+\.[^\s@,;<>%]+$/.test(invite.email.trim());

  return (
    <div className="space-y-4 max-w-4xl" data-testid="platform-team">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">{t("superAdmin.team.intro")}</p>
        </div>
        <Button onClick={() => setInviteOpen(true)} disabled={!!data?.setupRequired} className="shrink-0" data-testid="invite-supervisor">
          <UserPlus size={16} className="mr-1.5" /> {t("superAdmin.team.invite")}
        </Button>
      </div>

      {data?.setupRequired && (
        <div className="rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm text-foreground" role="alert">
          {t("superAdmin.team.setupRequired")}
        </div>
      )}

      <LinkNotice result={lastLink} onClose={() => setLastLink(null)} />

      {loading && !data && <LoadingRows />}
      {!loading && failed && !data && <LoadFailed onRetry={() => void load()} />}

      {data && !data.setupRequired && data.supervisors.length === 0 && (
        <EmptyState icon={ShieldCheck} title={t("superAdmin.team.emptyTitle")} description={t("superAdmin.team.emptyBody")} />
      )}

      <ul className="grid gap-3">
        {(data?.supervisors ?? []).map((sup) => (
          <li key={sup.id} className={`rounded-lg border border-border bg-card p-4 ${sup.suspended ? "opacity-70" : ""}`} data-testid={`supervisor-${sup.id}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-foreground break-words">{sup.name || sup.email}</p>
                {sup.email && <p className="text-xs font-mono text-muted-foreground break-all">{sup.email}</p>}
                <p className="text-xs text-muted-foreground mt-1">
                  {sup.lastActive ? t("superAdmin.team.lastActive", { when: formatDateTime(sup.lastActive) }) : t("superAdmin.team.neverActive")}
                </p>
              </div>
              <span className={`text-xs px-2 py-0.5 rounded-full ${sup.suspended ? "bg-warning/15 text-warning" : "bg-success/10 text-success"}`}>
                {sup.suspended ? t("superAdmin.team.suspended") : t("superAdmin.team.active")}
              </span>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {sup.permissions.length === 0 && <span className="text-xs text-muted-foreground">{t("superAdmin.team.noPermissions")}</span>}
              {sup.permissions.map((id) => {
                const def = PLATFORM_PERMISSIONS.find((p) => p.id === id);
                return (
                  <span key={id} className={`text-xs px-2 py-0.5 rounded-full ${def ? RISK_CLASSES[def.risk] : "bg-muted"}`}>
                    {t(`superAdmin.team.perm.${id}.label`)}
                  </span>
                );
              })}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setEditing({ sup, permissions: [...sup.permissions] })} data-testid={`edit-perms-${sup.id}`}>
                <KeyRound size={14} className="mr-1.5" /> {t("superAdmin.team.editPermissions")}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setSuspended(sup, !sup.suspended)}>
                {sup.suspended ? <PlayCircle size={14} className="mr-1.5" /> : <PauseCircle size={14} className="mr-1.5" />}
                {sup.suspended ? t("superAdmin.team.reinstate") : t("superAdmin.team.suspend")}
              </Button>
              <Button size="sm" variant="outline" onClick={() => resend(sup)}>
                <Send size={14} className="mr-1.5" /> {t("superAdmin.team.resend")}
              </Button>
              <Button size="sm" variant="outline" className="text-destructive border-destructive/40 hover:bg-destructive/10" onClick={() => setRemoving(sup)}>
                <UserMinus size={14} className="mr-1.5" /> {t("superAdmin.team.remove")}
              </Button>
            </div>
          </li>
        ))}
      </ul>

      {/* Invite */}
      <Dialog open={inviteOpen} onOpenChange={(o) => !saving && setInviteOpen(o)}>
        <DialogContent className="bg-card border-border text-foreground max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><MailPlus size={18} /> {t("superAdmin.team.inviteTitle")}</DialogTitle>
            <DialogDescription>{t("superAdmin.team.roleDescription")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label htmlFor="inv-email">{t("superAdmin.team.email")}</Label>
              <Input id="inv-email" type="email" autoComplete="off" value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} className="mt-1" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label htmlFor="inv-first">{t("superAdmin.team.firstName")}</Label>
                <Input id="inv-first" value={invite.firstName} onChange={(e) => setInvite({ ...invite, firstName: e.target.value })} className="mt-1" />
              </div>
              <div>
                <Label htmlFor="inv-last">{t("superAdmin.team.lastName")}</Label>
                <Input id="inv-last" value={invite.lastName} onChange={(e) => setInvite({ ...invite, lastName: e.target.value })} className="mt-1" />
              </div>
            </div>
            <div>
              <p className="text-sm font-medium text-foreground mb-2">{t("superAdmin.team.permissions")}</p>
              <PermissionPicker idPrefix="inv" value={invite.permissions} onChange={(permissions) => setInvite({ ...invite, permissions })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setInviteOpen(false)} disabled={saving}>{t("superAdmin.cancel")}</Button>
            <Button onClick={sendInvite} disabled={saving || !emailOk} data-testid="send-invite">
              {saving ? t("superAdmin.sending") : t("superAdmin.team.sendInvite")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit permissions */}
      <Dialog open={!!editing} onOpenChange={(o) => !o && !saving && setEditing(null)}>
        <DialogContent className="bg-card border-border text-foreground max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.team.editTitle", { name: editing?.sup.name || editing?.sup.email || "" })}</DialogTitle>
            <DialogDescription>{t("superAdmin.team.editHint")}</DialogDescription>
          </DialogHeader>
          {editing && (
            <>
              <PermissionPicker idPrefix="edit" value={editing.permissions} onChange={(permissions) => setEditing({ ...editing, permissions })} />
              <p className="text-xs text-muted-foreground">
                {t("superAdmin.team.effectiveCount", { count: withImplied(editing.permissions).size })}
              </p>
            </>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)} disabled={saving}>{t("superAdmin.cancel")}</Button>
            <Button onClick={savePermissions} disabled={saving} data-testid="save-perms">
              {saving ? t("superAdmin.saving") : t("superAdmin.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Remove */}
      <Dialog open={!!removing} onOpenChange={(o) => !o && !saving && setRemoving(null)}>
        <DialogContent className="bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle>{t("superAdmin.team.removeTitle", { name: removing?.name || removing?.email || "" })}</DialogTitle>
            <DialogDescription>{t("superAdmin.team.removeBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)} disabled={saving}>{t("superAdmin.cancel")}</Button>
            <Button className="bg-destructive hover:bg-destructive/90 text-destructive-foreground" onClick={remove} disabled={saving}>
              {t("superAdmin.team.remove")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
