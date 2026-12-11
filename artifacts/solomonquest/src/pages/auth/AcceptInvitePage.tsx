import { useState, useEffect } from "react";
import { Link, useLocation, useParams } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { supabase } from "@/lib/supabase";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Loader2, CheckCircle2, XCircle } from "lucide-react";
import {
  AuthShell,
  AuthHeading,
  authInput,
  authLabel,
  authSubmit,
  type AuthAside,
} from "@/components/public/AuthShell";
import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey } from "@workspace/api-client-react";
import { acceptInvite, PENDING_INVITE_KEY } from "@/lib/joinSchool";
import { dashboardPathForRole } from "@/lib/roleHome";

const schema = z.object({
  firstName: z.string().min(2, "First name is required"),
  lastName: z.string().min(2, "Last name is required"),
  phone: z.string().min(7, "Please enter a valid phone number"),
  password: z.string().min(8, "Password must be at least 8 characters"),
});

type FormValues = z.infer<typeof schema>;

interface InviteDetails {
  email: string;
  role: string;
  schoolName: string;
  /** Set when the invite came from a CSV bulk import. */
  firstName?: string | null;
  lastName?: string | null;
}

export default function AcceptInvitePage() {
  const params = useParams<{ token: string }>();
  const token = params.token;
  const [, setLocation] = useLocation();
  const [invite, setInvite] = useState<InviteDetails | null>(null);
  const [inviteError, setInviteError] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!token) return;
    fetch(`/api/invitations/accept/${token}`)
      .then((r) => r.json())
      .then((data) => {
        if (data.error) setInviteError(data.error);
        else setInvite(data);
      })
      .catch(() => setInviteError("Failed to load invitation"))
      .finally(() => setLoading(false));
  }, [token]);

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { firstName: "", lastName: "", phone: "", password: "" },
  });

  // Pre-fill the name an admin supplied in a bulk import (still editable).
  useEffect(() => {
    if (invite?.firstName || invite?.lastName) {
      form.reset({ ...form.getValues(), firstName: invite.firstName ?? "", lastName: invite.lastName ?? "" });
    }
  }, [invite]); // eslint-disable-line react-hooks/exhaustive-deps

  async function onSubmit(data: FormValues) {
    if (!invite) return;
    setSubmitting(true);
    try {
      const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
        email: invite.email,
        password: data.password,
        options: {
          data: {
            first_name: data.firstName,
            last_name: data.lastName,
            phone: data.phone,
            // Lets /onboarding/setup finish accepting after email
            // confirmation, when signUp returns no session to accept with.
            [PENDING_INVITE_KEY]: token,
          },
        },
      });

      let session = signUpData?.session ?? null;
      if (signUpError) {
        // Someone who already has an account (e.g. a parent invited to a
        // second child's school) couldn't accept at all — signUp just
        // errored. Sign them in with the password they typed instead.
        if (!/already registered|already exists/i.test(signUpError.message)) throw signUpError;
        const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
          email: invite.email,
          password: data.password,
        });
        if (signInError)
          throw new Error("An account with this email already exists — enter its password to accept the invitation.");
        session = signInData.session;
      }
      if (!session) {
        toast.success(
          "Check your email to confirm your account, then log in — your invitation will be applied automatically.",
        );
        setLocation("/auth/login");
        return;
      }

      // Accept the invitation (sets role + school_id on profile)
      const result = await acceptInvite(token, session.access_token);
      if ("error" in result) throw new Error(result.error);

      // The /auth/me profile cached at sign-in has no role/school yet;
      // without a refetch ProtectedRoute bounced the new user to "/".
      await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });

      setSuccess(true);
      toast.success("Welcome to " + invite.schoolName);

      setTimeout(() => setLocation(dashboardPathForRole(result.role)), 1500);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  }

  const roleLabel = invite?.role ? invite.role.replace(/_/g, " ") : "member";
  const aside: AuthAside = {
    eyebrow: "Your invitation",
    title: (
      <>
        You've been invited
        <br />
        <em className="italic text-[#d6b673]">to join {invite?.schoolName ?? "your school"}.</em>
      </>
    ),
    points: [
      "Your account is linked to the school as soon as you accept",
      "You'll see the tools for your role and nothing else",
      "Only people at your school can see your school's records",
      "You can change your password and profile at any time",
    ],
    note: "Invited by mistake? Simply ignore the email; nothing happens until you accept.",
  };

  if (loading) {
    return (
      <AuthShell aside={aside}>
        <div className="flex items-center justify-center py-16" role="status" aria-label="Loading your invitation">
          <Loader2 className="h-7 w-7 animate-spin text-ink-soft" />
        </div>
      </AuthShell>
    );
  }

  if (inviteError) {
    return (
      <AuthShell aside={aside}>
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <XCircle className="h-5 w-5" aria-hidden="true" />
        </span>
        <h1 className="mt-5 font-serif text-[2.4rem] font-medium leading-[1.05] tracking-tight text-ink">
          This invitation can't be used
        </h1>
        <p className="mt-3 text-ink-soft">{inviteError}</p>
        <p className="mt-3 text-sm text-ink-soft">
          Invitations expire, and each one works once. Ask your school's administrator to send a new one.
        </p>
        <Link href="/auth/login" className={`${authSubmit} mt-8`}>
          Go to sign in
        </Link>
      </AuthShell>
    );
  }

  if (success) {
    return (
      <AuthShell aside={aside}>
        <div role="status">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-verdant/10 text-verdant">
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
          </span>
          <h1 className="mt-5 font-serif text-[2.4rem] font-medium leading-[1.05] tracking-tight text-ink">
            Welcome aboard
          </h1>
          <p className="mt-3 text-ink-soft">Taking you to your dashboard…</p>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell aside={aside}>
      <AuthHeading
        eyebrow={`Invitation · ${roleLabel}`}
        title={
          <>
            Join <span className="italic">{invite?.schoolName}</span>
          </>
        }
      >
        Create your account to accept. It takes a minute.
      </AuthHeading>

      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5" noValidate>
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="firstName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className={authLabel}>First name</FormLabel>
                  <FormControl>
                    <Input placeholder="Jane" autoComplete="given-name" className={authInput} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="lastName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className={authLabel}>Last name</FormLabel>
                  <FormControl>
                    <Input placeholder="Smith" autoComplete="family-name" className={authInput} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          {/* Email — read-only, from the invitation */}
          <div className="space-y-2">
            <label htmlFor="invite-email" className={authLabel}>
              Email
            </label>
            <Input
              id="invite-email"
              value={invite?.email ?? ""}
              readOnly
              aria-readonly="true"
              className={`${authInput} bg-paper-2 text-ink-soft`}
            />
            <p className="text-xs text-ink-soft">This is the address your invitation was sent to.</p>
          </div>

          <FormField
            control={form.control}
            name="phone"
            render={({ field }) => (
              <FormItem>
                <FormLabel className={authLabel}>Phone number</FormLabel>
                <FormControl>
                  <Input placeholder="+1 555 000 0000" type="tel" autoComplete="tel" className={authInput} {...field} />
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
                <FormLabel className={authLabel}>Create a password</FormLabel>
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

          <div className="pt-2">
            <button type="submit" className={authSubmit} disabled={submitting}>
              {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Accept invitation
            </button>
          </div>
          <p className="text-xs leading-relaxed text-ink-soft">
            Already have a SolomonQuest account with this email? Enter that account's password above to accept
            with it.
          </p>
        </form>
      </Form>
    </AuthShell>
  );
}
