import { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { supabase } from "@/lib/supabase";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Loader2, Link2Off as LinkIcon } from "lucide-react";
import { AuthShell, AuthHeading, authInput, authLabel, authSubmit } from "@/components/public/AuthShell";
import { inlineLink } from "@/components/public/Primitives";

const resetPasswordSchema = z
  .object({
    password: z.string().min(8, "Password must be at least 8 characters"),
    confirmPassword: z.string().min(8, "Password must be at least 8 characters"),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

type ResetPasswordFormValues = z.infer<typeof resetPasswordSchema>;

export default function ResetPassword() {
  const [isLoading, setIsLoading] = useState(false);
  const [isValidSession, setIsValidSession] = useState<boolean | null>(null);
  const [_, setLocation] = useLocation();

  useEffect(() => {
    async function checkSession() {
      const { data } = await supabase.auth.getSession();
      const session = data.session;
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
  }, []);

  const form = useForm<ResetPasswordFormValues>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { password: "", confirmPassword: "" },
  });

  async function onSubmit(data: ResetPasswordFormValues) {
    setIsLoading(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: data.password });
      if (error) throw error;
      toast.success("Password updated!");
      setTimeout(() => setLocation("/auth/login"), 2000);
    } catch (error: unknown) {
      const msg =
        error instanceof Error && error.message ? error.message : "Failed to update password. Please try again.";
      toast.error(msg);
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <AuthShell>
      <AuthHeading eyebrow="Account help" title="Choose a new password">
        Use at least 8 characters. A short phrase is easier to remember than a jumble.
      </AuthHeading>

      {/* Loading state while we determine session validity */}
      {isValidSession === null && (
        <div className="flex items-center justify-center py-8" role="status" aria-label="Checking your reset link">
          <Loader2 className="h-6 w-6 animate-spin text-ink-soft" />
        </div>
      )}

      {/* Invalid / expired link */}
      {isValidSession === false && (
        <div className="rounded-2xl border border-hairline bg-paper-card p-6">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
            <LinkIcon className="h-5 w-5" aria-hidden="true" />
          </span>
          <p className="mt-4 font-serif text-2xl font-semibold text-ink">This link has expired</p>
          <p className="mt-2 text-sm leading-relaxed text-ink-soft">
            Reset links work once and only for a short time. Request a fresh one from the sign-in page.
          </p>
          <Link href="/auth/login" className={`${authSubmit} mt-6`}>
            Back to sign in
          </Link>
        </div>
      )}

      {/* Valid recovery session — show the form */}
      {isValidSession === true && (
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5" noValidate>
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className={authLabel}>New password</FormLabel>
                  <FormControl>
                    <Input
                      placeholder="At least 8 characters"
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
            <FormField
              control={form.control}
              name="confirmPassword"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className={authLabel}>Confirm password</FormLabel>
                  <FormControl>
                    <Input
                      placeholder="Type it again"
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
                Update password
              </button>
            </div>
          </form>
        </Form>
      )}

      <p className="mt-8 border-t border-hairline pt-6 text-sm text-ink-soft">
        Remember your password?{" "}
        <Link href="/auth/login" className={inlineLink}>
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}
