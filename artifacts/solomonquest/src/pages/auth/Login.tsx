import { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { supabase } from "@/lib/supabase";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Loader2, ArrowLeft, MailCheck } from "lucide-react";
import { AuthShell, AuthHeading, authInput, authLabel, authSubmit } from "@/components/public/AuthShell";
import { inlineLink } from "@/components/public/Primitives";
import { useAuth } from "@/contexts/AuthContext";
import { clearImpersonationState } from "@/lib/impersonation";

const loginSchema = z.object({
  email: z.string().email("Please enter a valid email address"),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

const resetSchema = z.object({
  email: z.string().email("Please enter a valid email address"),
});

type LoginFormValues = z.infer<typeof loginSchema>;
type ResetFormValues = z.infer<typeof resetSchema>;

export default function Login() {
  const [isLoading, setIsLoading] = useState(false);
  const [showReset, setShowReset] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [_, setLocation] = useLocation();
  const { user, signOut, suspendedSchoolMessage } = useAuth();
  const [suspensionNotice, setSuspensionNotice] = useState<string | null>(null);

  // The user is still technically signed in to Supabase (a stale, still-valid
  // session) but their profile fetch keeps 403ing because their school was
  // suspended — sign them out cleanly so they land on a normal login form
  // instead of bouncing here forever, while still showing them why.
  useEffect(() => {
    if (suspendedSchoolMessage) {
      setSuspensionNotice(suspendedSchoolMessage);
      signOut();
    }
  }, [suspendedSchoolMessage, signOut]);

  useEffect(() => {
    if (!user) return;
    if (user.role === "admin" || user.role === "super_admin") {
      setLocation("/dashboard/admin");
    } else if (user.role === "teacher") {
      setLocation("/dashboard/teacher");
    } else if (user.role === "student" || user.role === "staff") {
      setLocation("/dashboard/student");
    } else if (user.role === "parent") {
      setLocation("/dashboard/parent");
    } else {
      setLocation("/onboarding/setup");
    }
  }, [user, setLocation]);

  const form = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });

  const resetForm = useForm<ResetFormValues>({
    resolver: zodResolver(resetSchema),
    defaultValues: { email: "" },
  });

  function redirectByRole(role: string | null | undefined) {
    if (role === "admin" || role === "super_admin") {
      setLocation("/dashboard/admin");
    } else if (role === "teacher") {
      setLocation("/dashboard/teacher");
    } else if (role === "student" || role === "staff") {
      setLocation("/dashboard/student");
    } else if (role === "parent") {
      setLocation("/dashboard/parent");
    } else {
      setLocation("/onboarding/setup");
    }
  }

  async function onSubmit(data: LoginFormValues) {
    setIsLoading(true);
    try {
      const { data: authData, error } = await supabase.auth.signInWithPassword({
        email: data.email,
        password: data.password,
      });

      if (error) throw error;

      // A fresh login always takes over as this account, regardless of
      // whatever "View As" / Test Mode state a previous session on this
      // browser left behind (e.g. the tab was closed mid-impersonation
      // instead of clicking "Return to My Account").
      clearImpersonationState();

      try {
        const token = authData.session?.access_token;
        const res = await fetch("/api/auth/me", {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const profile = await res.json();
          toast.success("Welcome back!");
          redirectByRole(profile?.role);
          return;
        }
      } catch {
        // fall through to useEffect redirect below
      }

      toast.success("Successfully logged in");
    } catch (error: unknown) {
      const msg =
        error instanceof Error && error.message
          ? error.message
          : typeof error === "string" && error
            ? error
            : "Failed to log in. Please try again.";
      toast.error(msg);
    } finally {
      setIsLoading(false);
    }
  }

  async function onResetSubmit(data: ResetFormValues) {
    setIsLoading(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(data.email, {
        redirectTo: `${window.location.origin}/auth/reset-password`,
      });
      if (error) throw error;
      setResetSent(true);
    } catch (error: unknown) {
      const msg =
        error instanceof Error && error.message ? error.message : "Failed to send reset email. Please try again.";
      toast.error(msg);
    } finally {
      setIsLoading(false);
    }
  }

  const backToSignIn = () => {
    setShowReset(false);
    setResetSent(false);
    resetForm.reset();
  };

  return (
    <AuthShell>
      {showReset ? (
        /* ── Forgot password view ── */
        <>
          <button
            type="button"
            onClick={backToSignIn}
            className="-ml-3 mb-6 inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-sm text-ink-soft transition-colors hover:text-ink"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to sign in
          </button>
          <AuthHeading eyebrow="Account help" title="Reset your password">
            Enter the email you sign in with and we'll send you a link to choose a new password.
          </AuthHeading>

          {resetSent ? (
            <div role="status" className="rounded-2xl border border-hairline bg-paper-card p-6">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-verdant/10 text-verdant">
                <MailCheck className="h-5 w-5" aria-hidden="true" />
              </span>
              <p className="mt-4 font-serif text-2xl font-semibold text-ink">Check your email</p>
              <p className="mt-2 text-sm leading-relaxed text-ink-soft">
                If an account exists for{" "}
                <strong className="font-semibold text-ink">{resetForm.getValues("email")}</strong>, a reset link is on
                its way. Open it on this device to set a new password.
              </p>
              <button type="button" onClick={backToSignIn} className={`${authSubmit} mt-6`}>
                Return to sign in
              </button>
            </div>
          ) : (
            <Form {...resetForm}>
              <form onSubmit={resetForm.handleSubmit(onResetSubmit)} className="space-y-6" noValidate>
                <FormField
                  control={resetForm.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className={authLabel}>Email address</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="name@example.com"
                          type="email"
                          autoComplete="email"
                          className={authInput}
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <button type="submit" className={authSubmit} disabled={isLoading}>
                  {isLoading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  Send reset link
                </button>
              </form>
            </Form>
          )}
        </>
      ) : (
        /* ── Sign in view ── */
        <>
          <AuthHeading eyebrow="Sign in" title="Welcome back">
            Sign in to your school on SolomonQuest.
          </AuthHeading>

          {suspensionNotice && (
            <div
              role="alert"
              className="mb-6 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
            >
              {suspensionNotice}
            </div>
          )}

          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5" noValidate>
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className={authLabel}>Email</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="name@example.com"
                        type="email"
                        autoComplete="email"
                        className={authInput}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <div className="flex items-center justify-between">
                      <FormLabel className={authLabel}>Password</FormLabel>
                      <button
                        type="button"
                        onClick={() => setShowReset(true)}
                        className="-my-2 -mr-2 inline-flex h-11 items-center rounded-full px-2 text-sm font-medium text-gold-ink underline-offset-4 hover:underline"
                      >
                        Forgot password?
                      </button>
                    </div>
                    <FormControl>
                      <Input
                        placeholder="Your password"
                        type="password"
                        autoComplete="current-password"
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
                  Sign in
                </button>
              </div>
            </form>
          </Form>

          <div className="mt-8 border-t border-hairline pt-6 text-sm text-ink-soft">
            <p>
              New to SolomonQuest?{" "}
              <Link href="/auth/register" className={inlineLink}>
                Create an account
              </Link>
            </p>
            <p className="mt-2">Have an invitation? Open the link in your email to join your school.</p>
          </div>
        </>
      )}
    </AuthShell>
  );
}
