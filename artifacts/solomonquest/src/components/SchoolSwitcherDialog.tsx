import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Building2, Loader2, LogIn, Trash2 } from "lucide-react";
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

  const otherLinked = linked.filter((s) => s.schoolId !== currentSchoolId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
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
          <div className="space-y-3">
            {otherLinked.length > 0 && (
              <div className="space-y-1">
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

            {otherLinked.length === 0 && (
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
              <Button type="button" variant="outline" className="flex-1" onClick={() => setShowLoginForm(false)}>
                {t("common.back")}
              </Button>
              <Button type="submit" className="flex-1" disabled={loggingIn}>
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
