import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Building2, LayoutGrid, Loader2, LogIn, Trash2 } from "lucide-react";
import { useLocation } from "wouter";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  getLinkedSchools,
  loginToSchool,
  removeLinkedSchool,
  switchToLinkedSchool,
  type LinkedSchool,
} from "@/lib/schoolSwitch";
import { t } from "@/i18n";
import { roleLabel } from "@/lib/roleHome";
import { useMySchools } from "@/lib/memberships";
import { SchoolRow, useSchoolSwitch } from "@/components/schools/SchoolSwitcher";


export function SchoolSwitcherDialog({
  open,
  onOpenChange,
  currentSchoolId,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  currentSchoolId?: string | null;
}) {
  const [linked, setLinked] = useState<LinkedSchool[]>([]);
  const [showLoginForm, setShowLoginForm] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  useEffect(() => {
    if (open) {
      setLinked(getLinkedSchools());
      setShowLoginForm(false);
      setEmail("");
      setPassword("");
    }
  }, [open]);

  const handleSwitch = async (schoolId: string) => {
    setSwitchingId(schoolId);
    try {
      await switchToLinkedSchool(schoolId);
    } catch (err: any) {
      toast.error(err.message || t("layout.switcher.switchFailed"));
      setLinked(getLinkedSchools());
      setSwitchingId(null);
    }
  };

  const handleRemove = (schoolId: string) => {
    removeLinkedSchool(schoolId);
    setLinked(getLinkedSchools());
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      toast.error(t("layout.switcher.enterCredentials"));
      return;
    }
    setLoggingIn(true);
    try {
      await loginToSchool(email.trim(), password, remember);
      // loginToSchool redirects on success; nothing else to do here.
    } catch (err: any) {
      toast.error(err.message || t("layout.switcher.loginFailed"));
      setLoggingIn(false);
    }
  };

  // Schools this account belongs to (switch on the server, works on any
  // device) come first; separately-signed-in accounts saved on this device
  // (the older way of running several schools) are listed below them.
  const { data: mine } = useMySchools();
  const memberships = mine?.schools ?? [];
  const memberIds = new Set(memberships.map((m) => m.schoolId));
  const { switchTo, switchingId: switchingMembership } = useSchoolSwitch();
  const [, setLocation] = useLocation();
  const otherLinked = linked.filter((s) => s.schoolId !== currentSchoolId && !memberIds.has(s.schoolId));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-primary" />
            {t("layout.switchSchool")}
          </DialogTitle>
          <DialogDescription>
            {t("layout.switcher.description")}
          </DialogDescription>
        </DialogHeader>

        {!showLoginForm ? (
          <div className="space-y-4">
            {memberships.length > 1 && (
              <section className="space-y-1.5" aria-label={t("schools.switcher.yourSchools")} data-testid="switcher-memberships">
                <p className="sq-label text-muted-foreground">{t("schools.switcher.yourSchools")}</p>
                {memberships.map((m) => (
                  <button
                    key={m.schoolId}
                    type="button"
                    onClick={async () => {
                      if (m.active) return;
                      await switchTo(m);
                      onOpenChange(false);
                    }}
                    disabled={m.suspended || !!switchingMembership}
                    aria-current={m.active ? "true" : undefined}
                    className={`w-full rounded-xl border px-3 py-2.5 text-left transition-colors disabled:opacity-60 ${m.active ? "border-gold/50 bg-muted/50" : "border-border hover:bg-muted/50"}`}
                  >
                    <SchoolRow school={m} busy={switchingMembership === m.schoolId} />
                  </button>
                ))}
                {mine?.canViewOverview && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenChange(false);
                      setLocation("/dashboard/admin/schools");
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium text-foreground/85 hover:bg-muted/50"
                  >
                    <LayoutGrid className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    {t("schools.overview.title")}
                  </button>
                )}
              </section>
            )}

            {otherLinked.length > 0 && (
              <div className="space-y-1.5" data-testid="switcher-linked">
                {memberships.length > 1 && <p className="sq-label text-muted-foreground">{t("schools.switcher.otherAccounts")}</p>}
                {otherLinked.map((s) => (
                  <div
                    key={s.schoolId}
                    className="flex items-center gap-2 rounded-lg border px-3 py-2.5 hover:bg-muted/50 transition-colors"
                  >
                    <button
                      onClick={() => handleSwitch(s.schoolId)}
                      disabled={!!switchingId}
                      className="flex-1 flex items-center gap-2 min-w-0 text-left disabled:opacity-60"
                    >
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{s.schoolName}</p>
                        <p className="text-xs text-muted-foreground truncate">
                          {roleLabel(s.role)} · {s.email}
                        </p>
                      </div>
                      {switchingId === s.schoolId && <Loader2 className="w-4 h-4 animate-spin shrink-0" />}
                    </button>
                    <button
                      onClick={() => handleRemove(s.schoolId)}
                      className="text-muted-foreground hover:text-destructive shrink-0 p-1"
                      title={t("layout.switcher.forget")}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {otherLinked.length === 0 && memberships.length < 2 && (
              <p className="text-sm text-muted-foreground text-center py-4">
                {t("layout.switcher.noneLinked")}
              </p>
            )}

            <Button variant="outline" className="w-full gap-2" onClick={() => setShowLoginForm(true)}>
              <LogIn className="w-4 h-4" />
              {t("layout.switcher.loginAnother")}
            </Button>
          </div>
        ) : (
          <form onSubmit={handleLogin} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="switch-email">{t("layout.switcher.email")}</Label>
              <Input
                id="switch-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="switch-password">{t("layout.switcher.password")}</Label>
              <Input
                id="switch-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <div className="flex items-center gap-2">
              <Checkbox id="remember" checked={remember} onCheckedChange={(v) => setRemember(v === true)} />
              <Label htmlFor="remember" className="text-sm font-normal cursor-pointer">
                {t("layout.switcher.remember")}
              </Label>
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="min-w-0 flex-1" onClick={() => setShowLoginForm(false)}>
                {t("common.back")}
              </Button>
              <Button type="submit" className="min-w-0 flex-1" disabled={loggingIn}>
                {loggingIn && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                {t("layout.switcher.loginSwitch")}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
