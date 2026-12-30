import { authErrorMessage } from "@/pages/auth/authErrors";
import { LoadFailed } from "@/components/common/States";
import { okJson } from "@/lib/okJson";
import { useEffect, useRef, useState } from "react";
import { isStrongPassword, passwordMinLength } from "@/lib/passwordRules";
import { PasswordChecklist } from "@/components/forms/PasswordChecklist";
import { PhoneInput } from "@/components/forms/PhoneInput";
import { shrinkAvatar, EXT_FOR_IMAGE_TYPE } from "@/lib/imageShrink";
import { useAuth } from "@/contexts/AuthContext";
import { RoleLayout } from "@/components/layout/RoleLayout";
import { supabase } from "@/lib/supabase";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { Link } from "wouter";
import { Archive, Camera, Globe, KeyRound, Loader2, Mail, Save, School } from "lucide-react";
import { SUPPORTED_LANGUAGES, getLocale, hasKey, setLocale, t, type Locale } from "@/i18n";
import { getGetMeQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useHasKeptRecords } from "@/components/deletion/KeptRecords";
import { isViewingAs } from "@/lib/impersonation";
import { useMySchools } from "@/lib/memberships";

function getInitials(firstName?: string | null, lastName?: string | null) {
  return `${firstName?.[0] || ""}${lastName?.[0] || ""}`.toUpperCase() || "U";
}

function roleLabel(role?: string | null) {
  if (!role) return "";
  if (hasKey(`common.roles.${role}`)) return t(`common.roles.${role}`);
  return role.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

async function authedFetch(path: string, init?: RequestInit) {
  const { data: { session } } = await supabase.auth.getSession();
  return fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session?.access_token}`,
      ...(init?.headers ?? {}),
    },
  });
}

/**
 * Signed-in password change. The only other password UI is the email
 * recovery flow (/auth/reset-password), which needs a recovery link — a
 * logged-in user had no way to change their password. The current password
 * is re-verified first so an unattended session can't be used to take over
 * the account.
 */
function ChangePasswordCard({ email }: { email: string }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);

  const handleChange = async () => {
    if (!isStrongPassword(next)) {
      toast.error(t("auth.validation.passwordWeak", { count: passwordMinLength() }));
      return;
    }
    if (next !== confirm) {
      toast.error(t("profile.password.mismatch"));
      return;
    }
    if (!email) {
      toast.error(t("profile.noEmailToVerify"));
      return;
    }
    setSaving(true);
    try {
      const { error: verifyError } = await supabase.auth.signInWithPassword({ email, password: current });
      if (verifyError) throw verifyError.status === 400 ? new Error(t("profile.password.currentIncorrect")) : verifyError;
      const { error } = await supabase.auth.updateUser({ password: next });
      if (error) throw error;
      setCurrent("");
      setNext("");
      setConfirm("");
      toast.success(t("profile.password.changed"));
    } catch (err: any) {
      toast.error(authErrorMessage(err, t("profile.password.failed")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t("profile.password.title")}</CardTitle>
        <CardDescription>{t("profile.password.hint")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="myprofilepage-current-password">{t("profile.currentPassword")}</Label>
          <Input id="myprofilepage-current-password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="myprofilepage-new-password">{t("profile.password.new")}</Label>
            <Input id="myprofilepage-new-password" type="password" autoComplete="new-password" aria-describedby="myprofilepage-password-rules" value={next} onChange={(e) => setNext(e.target.value)} />
            <PasswordChecklist id="myprofilepage-password-rules" password={next} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="myprofilepage-confirm-password">{t("profile.password.confirm")}</Label>
            <Input id="myprofilepage-confirm-password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </div>
        </div>
        <Button onClick={handleChange} disabled={saving || !current || !next || !confirm}>
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <KeyRound className="mr-2 h-4 w-4" />}
          {t("profile.password.title")}
        </Button>
      </CardContent>
    </Card>
  );
}

/**
 * Signed-in email change. Safety rests on three things:
 *  - the current password is re-checked first, so an unattended session
 *    can't redirect the account's email (the usual first step of a takeover);
 *  - Supabase Auth only switches the email after the confirmation link is
 *    clicked. With "Secure email change" on (the Supabase default), links go
 *    to BOTH the old and new addresses and both must be confirmed, so the
 *    real owner is told and can refuse;
 *  - profiles.email is synced from auth.users by a database trigger
 *    (supabase-perf-denormalize-email.sql), so nothing here writes it.
 */
function ChangeEmailCard({ email }: { email: string }) {
  const [password, setPassword] = useState("");
  const [nextEmail, setNextEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      const pending = (data.user as { new_email?: string | null } | null)?.new_email;
      setPendingEmail(pending || null);
    });
    // After a confirmation link, Supabase returns here with a status message
    // in the URL fragment (e.g. "confirm the link sent to the other email").
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const message = hash.get("message");
    const errorDescription = hash.get("error_description");
    if (message) toast.info(message.replace(/\+/g, " "));
    if (errorDescription) toast.error(errorDescription.replace(/\+/g, " "));
    if (message || errorDescription) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }, []);

  const handleChange = async () => {
    const target = nextEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      toast.error(t("profile.email.invalid"));
      return;
    }
    if (target === email.trim().toLowerCase()) {
      toast.error(t("profile.email.same"));
      return;
    }
    if (!email) {
      toast.error(t("profile.noEmailToVerify"));
      return;
    }
    setSaving(true);
    try {
      const { error: verifyError } = await supabase.auth.signInWithPassword({ email, password });
      if (verifyError) throw verifyError.status === 400 ? new Error(t("profile.email.passwordIncorrect")) : verifyError;
      // A new address is refused while someone is viewing this account: end that first.
      await authedFetch("/api/me/end-views", { method: "POST" }).catch(() => {});
      const { error } = await supabase.auth.updateUser(
        { email: target },
        { emailRedirectTo: `${window.location.origin}/profile` }
      );
      if (error) throw error;
      setPendingEmail(target);
      setPassword("");
      setNextEmail("");
      toast.success(t("profile.email.checkInbox"));
    } catch (err: any) {
      toast.error(authErrorMessage(err, t("profile.email.failed")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t("profile.email.title")}</CardTitle>
        <CardDescription>
          {t("profile.email.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {pendingEmail && (
          <div className="rounded-lg border border-gold/40 bg-gold/10 px-3 py-2 text-sm">
            {renderBold(t("profile.email.pending", { pending: "\u0001", current: "\u0002" }), {
              "\u0001": pendingEmail,
              "\u0002": email,
            })}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="myprofilepage-new-email">{t("profile.email.new")}</Label>
            <Input id="myprofilepage-new-email" type="email" autoComplete="email" value={nextEmail} onChange={(e) => setNextEmail(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="myprofilepage-email-password">{t("profile.currentPassword")}</Label>
            <Input id="myprofilepage-email-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
        </div>
        <Button onClick={handleChange} disabled={saving || !password || !nextEmail}>
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Mail className="mr-2 h-4 w-4" />}
          {t("profile.email.title")}
        </Button>
      </CardContent>
    </Card>
  );
}

/** Splits a translated sentence on marker characters and bolds the value each marker stands for. */
function renderBold(text: string, values: Record<string, string>) {
  const parts = text.split(/([\u0001-\u0003])/);
  return parts.map((p, i) =>
    p in values ? <span key={i} className="font-medium">{values[p]}</span> : <span key={i}>{p}</span>
  );
}

/** Language for the app and for the emails we send. Saved to the account. */
function LanguageCard() {
  const languages = SUPPORTED_LANGUAGES.filter((l) => l.ready);
  const [saving, setSaving] = useState(false);
  const change = async (next: Locale) => {
    setSaving(true);
    try {
      const res = await authedFetch("/api/users/me/locale", { method: "PUT", body: JSON.stringify({ locale: next }) });
      if (!res.ok) throw new Error();
    } catch {
      toast.error(t("profile.language.saveFailed"));
    }
    setSaving(false);
    await setLocale(next);
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Globe className="h-4 w-4 text-primary" aria-hidden />
          {t("profile.language.title")}
        </CardTitle>
        <CardDescription>{t("profile.language.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="space-y-1.5 max-w-xs">
          <Label htmlFor="myprofilepage-language">{t("common.language")}</Label>
          <div className="relative">
            <select
              id="myprofilepage-language"
              data-testid="profile-language"
              value={getLocale()}
              disabled={saving}
              onChange={(e) => void change(e.target.value as Locale)}
              translate="no"
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-base sm:text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              {languages.map((l) => (
                <option key={l.code} value={l.code} lang={l.bcp47}>
                  {l.nativeLabel}
                </option>
              ))}
            </select>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * "Your schools": every school the person belongs to, with their role there
 * and their member number there (member-numbers.sql). One account, one
 * login; each school gives its own number, and a school only ever sees its
 * own. Platform staff belong to no school, so the card isn't shown to them.
 */
function YourSchoolsCard() {
  const { data, isLoading } = useMySchools();
  const schools = data?.schools ?? [];
  if (isLoading) return <Skeleton className="h-32 w-full" />;
  if (schools.length === 0) return null;
  return (
    <Card data-testid="profile-your-schools">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <School className="h-4 w-4 text-primary" aria-hidden />
          {t("profile.schools.title")}
        </CardTitle>
        <CardDescription>{t("profile.schools.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y rounded-md border">
          {schools.map((s) => (
            <li key={s.schoolId} data-testid="profile-school-row" className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
              <Avatar className="h-9 w-9 shrink-0 rounded-md">
                {s.logoUrl ? <AvatarImage src={s.logoUrl} alt="" className="object-contain" /> : null}
                <AvatarFallback className="rounded-md text-xs font-semibold" style={s.primaryColor ? { backgroundColor: s.primaryColor, color: "#fff" } : undefined}>
                  {(s.name || "?").slice(0, 2).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1 basis-40">
                <p className="font-medium text-foreground break-words" data-testid="profile-school-name">{s.name}</p>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  {(s.roles?.length ? s.roles : [s.role]).map((r) => (
                    <Badge key={r} variant="secondary" data-testid="profile-school-role">
                      {roleLabel(r)}{s.active && (s.roles?.length ?? 0) > 1 && r === s.role ? ` · ${t("roles.switch.inUse")}` : ""}
                    </Badge>
                  ))}
                  {s.isOwner && <Badge variant="outline">{t("schools.switcher.owner")}</Badge>}
                  {s.active && <Badge variant="outline" className="border-primary/40 text-primary">{t("schools.switcher.current")}</Badge>}
                  {s.suspended && <Badge variant="destructive">{t("schools.switcher.suspended")}</Badge>}
                </div>
              </div>
              <div className="text-left sm:text-right min-w-0">
                <p className="text-xs text-muted-foreground">{t("profile.schools.numberLabel")}</p>
                <p className="font-mono text-sm font-semibold tracking-wide break-all" data-testid="profile-school-number">
                  {s.memberNumber ?? t("profile.schools.noNumber")}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function ProfileForm() {
  const { user } = useAuth();
  const notMine = isViewingAs(user?.id);
  const hasRecords = useHasKeptRecords(user?.role !== "student" && user?.role !== "platform_supervisor");
  const queryClient = useQueryClient();
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [bio, setBio] = useState("");
  const [phone, setPhone] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // A failed read left the form blank, and Save then wiped the person's name.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    setFailed(false);
    setLoading(true);
    authedFetch(`/api/users/${user.id}`)
      .then((r) => okJson(r))
      .then((data) => {
        if (cancelled) return;
        setFirstName(data.firstName ?? data.first_name ?? "");
        setLastName(data.lastName ?? data.last_name ?? "");
        setBio(data.bio ?? "");
        setPhone(data.phone ?? "");
        setAvatarUrl(data.avatarUrl ?? data.avatar_url ?? "");
        setEmail(data.email ?? "");
      })
      .catch(() => { if (!cancelled) setFailed(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [user?.id, attempt]);

  const handleAvatarFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user?.id) return;
    if (file.size > 2 * 1024 * 1024) {
      toast.error(t("profile.picture.tooBig"));
      return;
    }
    setUploading(true);
    try {
      // Shrink to 512px before upload (avatars render at <=128px).
      const image = await shrinkAvatar(file);
      const ext = EXT_FOR_IMAGE_TYPE[image.type] ?? file.name.split(".").pop() ?? "png";
      const path = `avatars/${user.id}/avatar.${ext}`;
      const { error: uploadError } = await supabase.storage
        .from("school-assets")
        .upload(path, image, { upsert: true, ...(image.type ? { contentType: image.type } : {}) });
      if (uploadError) throw uploadError;

      const { data: { publicUrl } } = supabase.storage.from("school-assets").getPublicUrl(path);
      const versionedUrl = `${publicUrl}?v=${Date.now()}`;

      const res = await authedFetch("/api/users/me/avatar", {
        method: "POST",
        body: JSON.stringify({ avatar_url: versionedUrl }),
      });
      if (!res.ok) throw new Error(t("profile.picture.saveFailed"));

      setAvatarUrl(versionedUrl);
      // The header/sidebar avatar comes from the cached /auth/me profile.
      queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
      toast.success(t("profile.picture.updated"));
    } catch (err: any) {
      toast.error(err.message ?? t("profile.picture.uploadFailed"));
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleSave = async () => {
    if (!user?.id) return;
    setSaving(true);
    try {
      const res = await authedFetch(`/api/users/${user.id}`, {
        method: "PATCH",
        body: JSON.stringify({ firstName, lastName, bio, phone }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error ?? t("profile.saveFailedShort"));
      // Refresh the signed-in profile so the name in the header, sidebar
      // and profile menu updates without a reload.
      queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
      toast.success(t("profile.updated"));
    } catch (err: any) {
      toast.error(err.message ?? t("profile.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto space-y-6">
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (failed) return <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />;

  const fullName = [firstName, lastName].filter(Boolean).join(" ") || t("profile.user");

  return (
    <div className="max-w-2xl mx-auto space-y-6 sq-wrap-buttons">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">{t("profile.title")}</h1>
        <p className="text-muted-foreground mt-0.5">{t("profile.subtitle")}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("profile.picture.title")}</CardTitle>
          <CardDescription>
            {t("profile.picture.hint")}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-center gap-5">
          <div className="relative">
            <Avatar className="h-20 w-20 border-2 border-primary/20">
              <AvatarImage src={avatarUrl} alt={fullName} />
              <AvatarFallback className="bg-primary text-primary-foreground text-xl font-semibold">
                {getInitials(firstName, lastName)}
              </AvatarFallback>
            </Avatar>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="absolute -bottom-1 -right-1 h-10 w-10 sm:h-7 sm:w-7 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-md hover:opacity-90 disabled:opacity-60"
              title={t("profile.picture.change")}
              aria-label={t("profile.picture.change")}
            >
              {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleAvatarFile}
            />
          </div>
          <div className="min-w-0 break-words">
            <p className="font-semibold text-foreground">{fullName}</p>
            <p className="text-sm text-muted-foreground">{email}</p>
            {user?.role && (
              <Badge variant="outline" className="mt-1">{roleLabel(user.role)}</Badge>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("profile.personal")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="myprofilepage-first-name">{t("profile.firstName")}</Label>
              <Input id="myprofilepage-first-name" value={firstName} onChange={(e) => setFirstName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="myprofilepage-last-name">{t("profile.lastName")}</Label>
              <Input id="myprofilepage-last-name" value={lastName} onChange={(e) => setLastName(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="myprofilepage-email">{t("profile.emailLabel")}</Label>
            <Input id="myprofilepage-email" value={email} readOnly disabled className="bg-muted" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="myprofilepage-phone">{t("profile.phone")}</Label>
            <PhoneInput id="myprofilepage-phone" value={phone} onChange={setPhone} placeholder={t("common.optional")} maxLength={40} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="myprofilepage-bio">{t("profile.bio")}</Label>
            <Textarea id="myprofilepage-bio"
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              rows={3}
              placeholder={t("profile.bioPlaceholder")}
            />
          </div>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            {t("profile.saveChanges")}
          </Button>
        </CardContent>
      </Card>

      <YourSchoolsCard />
      {hasRecords && !notMine && (
        <Link href="/school-records" className="flex min-h-11 items-center gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm font-medium text-foreground hover:bg-muted/40" data-testid="profile-school-records">
          <Archive className="h-4 w-4 text-primary" aria-hidden="true" />
          {t("records.kept.profile")}
        </Link>
      )}
      <LanguageCard />
      {/* Someone else's account: its password and e-mail aren't the viewer's to change (the database refuses it too). */}
      {!notMine && (
        <>
          <ChangeEmailCard email={user?.email || email || ""} />
          <ChangePasswordCard email={email || user?.email || ""} />
        </>
      )}
    </div>
  );
}

export default function MyProfilePage() {
  return (
    <RoleLayout>
      <ProfileForm />
    </RoleLayout>
  );
}
