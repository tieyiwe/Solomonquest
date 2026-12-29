import { useState, useEffect } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey } from "@workspace/api-client-react";
import { safeRedirectPath } from "@/lib/roleHome";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useAuth } from "@/contexts/AuthContext";
import { openedFromRecoveryLink, openLockedLink, supabase } from "@/lib/supabase";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Loader2, Link2Off as LinkIcon } from "lucide-react";
import { AuthShell, AuthHeading, authInput, authLabel, authSubmit } from "@/components/public/AuthShell";
import { inlineLink } from "@/components/public/Primitives";
import { rich } from "@/components/public/RichText";
import { t } from "@/i18n";
import { authErrorMessage } from "./authErrors";
import { usePlatformStatus } from "@/lib/platformStatus";
import { isStrongPassword, passwordMinLength } from "@/lib/passwordRules";
import { PasswordChecklist } from "@/components/forms/PasswordChecklist";

// Built at render so validation messages are in the current language.
const makeResetPasswordSchema = () =>
  z
    .object({
      password: z.string().refine(isStrongPassword, t("auth.validation.passwordWeak", { count: passwordMinLength() })),
      confirmPassword: z.string().min(1, t("auth.validation.passwordsMatch")),
    })
    .refine((data) => data.password === data.confirmPassword, {
      message: t("auth.validation.passwordsMatch"),
      path: ["confirmPassword"],
    });

// The link works once. A reload before the new password is saved (or a phone
// that dropped the tab) said it had expired: this tab remembers for whom it
// was opened, for a quarter of an hour.
const OPENED = "sq_reset_opened";
const rememberOpened = (userId: string | undefined) => {
  try { if (userId) sessionStorage.setItem(OPENED, JSON.stringify({ userId, until: Date.now() + 15 * 60_000 })); } catch { /* storage unavailable */ }
};
const wasOpenedFor = (userId: string | undefined): boolean => {
  try {
    const v = JSON.parse(sessionStorage.getItem(OPENED) ?? "null") as { userId?: string; until?: number } | null;
    return !!userId && v?.userId === userId && (v?.until ?? 0) > Date.now();
  } catch { return false; }
};
const forgetOpened = () => { try { sessionStorage.removeItem(OPENED); } catch { /* storage unavailable */ } };

type ResetPasswordFormValues = z.infer<ReturnType<typeof makeResetPasswordSchema>>;

export default function ResetPassword() {
  const [isLoading, setIsLoading] = useState(false);
  const [isValidSession, setIsValidSession] = useState<boolean | null>(null);
  const [noAnswer, setNoAnswer] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const passwordMin = usePlatformStatus().passwordMinLength;
  const [_, setLocation] = useLocation();
  const queryClient = useQueryClient();
  // The link signs the person in, and every page starts afresh once their profile is there:
  // boxes shown before that lost what was typed. Six seconds at most, for a server that doesn't answer.
  const { isLoading: profileComing } = useAuth();
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!profileComing) { setSettled(true); return; }
    const timer = window.setTimeout(() => setSettled(true), 6000);
    return () => window.clearTimeout(timer);
  }, [profileComing]);
  // Where to go once the password is set (e.g. an admitted student's set-up
  // link carries ?next=/dashboard/student). Same site only.
  const next = safeRedirectPath(new URLSearchParams(useSearch()).get("next"));

  useEffect(() => {
    async function checkSession() {
      const opening = openLockedLink();
      if (opening) {
        const how = await opening;
        if (how === "failed") setNoAnswer(true);
        else {
          if (how === "open") rememberOpened((await supabase.auth.getSession()).data.session?.user?.id);
          setIsValidSession(how === "open");
        }
        return;
      }
      const { data } = await supabase.auth.getSession();
      const session = data.session;
      // The set-up / reset link signed them in (its fragment is gone by now).
      if (session && (openedFromRecoveryLink || wasOpenedFor(session.user?.id))) {
        if (openedFromRecoveryLink) rememberOpened(session.user?.id);
        setIsValidSession(true);
        return;
      }
      // Supabase sets the session type to "recovery" when the user arrives via a reset link
      if (
        session &&
        (session as unknown as { user?: { aud?: string } & { recovery?: boolean } } & { type?: string }).type ===
          "recovery"
      ) {
        setIsValidSession(true);
      } else if (session) {
        // There is a session but not a recovery one — still allow if it's a fresh recovery token
        // Supabase v2 stores the type on the session object
        const raw = session as unknown as Record<string, unknown>;
        if (raw["type"] === "recovery") {
          setIsValidSession(true);
        } else {
          // Check URL hash for access_token which indicates a fresh recovery redirect
          const hash = window.location.hash;
          if (hash && hash.includes("type=recovery")) {
            setIsValidSession(true);
          } else {
            setIsValidSession(false);
          }
        }
      } else {
        // No session — check if URL hash carries a recovery token (before Supabase processes it)
        const hash = window.location.hash;
        if (hash && hash.includes("type=recovery")) {
          setIsValidSession(true);
        } else {
          setIsValidSession(false);
        }
      }
    }

    checkSession();

    // Listen for the PASSWORD_RECOVERY event which Supabase fires when it processes the hash
    const { data: listener } = supabase.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") {
        setIsValidSession(true);
      }
    });

    return () => {
      listener.subscription.unsubscribe();
    };
  }, [attempt]);

  const form = useForm<ResetPasswordFormValues>({
    resolver: zodResolver(makeResetPasswordSchema()),
    defaultValues: { password: "", confirmPassword: "" },
  });

  async function onSubmit(data: ResetPasswordFormValues) {
    setIsLoading(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: data.password });
      if (error) throw error;
      forgetOpened();
      toast.success(t("auth.reset.updatedToast"));
      if (next) {
        // Still signed in from the link: straight on, with a fresh profile
        // (an admitted student's role changed since it was last loaded).
        await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
        setLocation(next);
        return;
      }
      setTimeout(() => setLocation("/auth/login"), 2000);
    } catch (error: unknown) {
      toast.error(authErrorMessage(error, t("auth.reset.failed")));
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <AuthShell>
      <AuthHeading eyebrow={t("auth.accountHelp")} title={t("auth.reset.title")}>
        {t("auth.reset.lead", { count: passwordMin })}
      </AuthHeading>

      {/* Loading state while we determine session validity */}
      {!noAnswer && (isValidSession === null || (isValidSession && !settled)) && (
        <div className="flex items-center justify-center py-8" role="status" aria-label={t("auth.reset.checking")}>
          <Loader2 className="h-6 w-6 animate-spin text-ink-soft" />
        </div>
      )}

      {/* The link couldn't be checked: it may still be good */}
      {noAnswer && (
        <div role="alert" className="rounded-2xl border border-hairline bg-paper-card p-6">
          <p className="text-sm leading-relaxed text-ink-soft">{t("auth.errors.network")}</p>
          <button type="button" className={`${authSubmit} mt-6`} onClick={() => { setNoAnswer(false); setAttempt((n) => n + 1); }}>
            {t("common.retry")}
          </button>
        </div>
      )}

      {/* Invalid / expired link */}
      {isValidSession === false && (
        <div className="rounded-2xl border border-hairline bg-paper-card p-6">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
            <LinkIcon className="h-5 w-5" aria-hidden="true" />
          </span>
          <p className="mt-4 font-serif text-2xl font-semibold text-ink">{t("auth.reset.expiredTitle")}</p>
          <p className="mt-2 text-sm leading-relaxed text-ink-soft">
            {t("auth.reset.expiredBody")}
          </p>
          <Link
            href={`/auth/login?reset=1${next ? `&redirect=${encodeURIComponent(next)}` : ""}`}
            className={`${authSubmit} mt-6`}
          >
            {t("auth.reset.getNewLink")}
          </Link>
          <Link href={next ? `/auth/login?redirect=${encodeURIComponent(next)}` : "/auth/login"} className={`${inlineLink} mt-4 inline-block text-sm`}>
            {t("auth.backToSignIn")}
          </Link>
        </div>
      )}

      {/* Valid recovery session — show the form */}
      {isValidSession === true && settled && (
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5" noValidate>
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className={authLabel}>{t("auth.reset.newPassword")}</FormLabel>
                  <FormControl>
                    <Input
                      placeholder={t("auth.fields.atLeastChars", { count: passwordMin })}
                      type="password"
                      autoComplete="new-password"
                      aria-describedby="reset-password-rules"
                      className={authInput}
                      {...field}
                    />
                  </FormControl>
                  <PasswordChecklist id="reset-password-rules" password={field.value} />
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="confirmPassword"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className={authLabel}>{t("auth.reset.confirmPassword")}</FormLabel>
                  <FormControl>
                    <Input
                      placeholder={t("auth.reset.typeAgain")}
                      type="password"
                      autoComplete="new-password"
                      className={authInput}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="pt-2">
              <button type="submit" className={authSubmit} disabled={isLoading}>
                {isLoading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {t("auth.reset.submit")}
              </button>
            </div>
          </form>
        </Form>
      )}

      <p className="mt-8 border-t border-hairline pt-6 text-sm text-ink-soft">
        {rich(t("auth.reset.remember"), {
          link: (s) => (
            <Link href="/auth/login" className={inlineLink}>
              {s}
            </Link>
          ),
        })}
      </p>
    </AuthShell>
  );
}
