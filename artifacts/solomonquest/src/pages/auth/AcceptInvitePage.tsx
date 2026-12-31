import { useState, useEffect } from "react";
import { Link, useLocation, useParams } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { LoadFailed } from "@/components/common/States";
import { useKeptForm } from "@/lib/keptState";
import { supabase } from "@/lib/supabase";
import type { Session } from "@supabase/supabase-js";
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
import { getGetMeQueryKey, getMe } from "@workspace/api-client-react";
import { acceptInvite, PENDING_INVITE_KEY } from "@/lib/joinSchool";
import { setMovingHere } from "@/lib/activeSchool";
import { dashboardPathForRole } from "@/lib/roleHome";
import { hasKey, t } from "@/i18n";
import { rich } from "@/components/public/RichText";
import { authErrorMessage } from "./authErrors";
import { isStrongPassword, passwordMinLength } from "@/lib/passwordRules";
import { phoneDigitCount } from "@/lib/phoneFormat";
import { PasswordChecklist } from "@/components/forms/PasswordChecklist";
import { PhoneInput } from "@/components/forms/PhoneInput";

const hasRoleLabel = (role: string) => role !== "super_admin" && hasKey(`common.roles.${role}`);

// Built at render so validation messages are in the current language.
const makeSchema = () =>
  z.object({
    firstName: z.string().min(2, t("auth.validation.firstName")),
    lastName: z.string().min(2, t("auth.validation.lastName")),
    phone: z.string().refine((v) => phoneDigitCount(v) >= 7, t("auth.validation.phone")),
    // Strength is checked in onSubmit: someone who already has an account
    // signs in here with the password they have, which may predate the rule.
    password: z.string().min(1, t("auth.validation.passwordWeak", { count: passwordMinLength() })),
  });

type FormValues = z.infer<ReturnType<typeof makeSchema>>;

interface InviteDetails {
  email: string;
  role: string;
  schoolName: string;
  /** A teacher's: the classes waiting for them. */
  courses?: string[];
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
  const [unread, setUnread] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!token) return;
    setLoading(true);
    setUnread(false);
    fetch(`/api/invitations/accept/${token}`)
      .then(async (r) => {
        // Not known isn't unusable: nobody needs a new invitation because the server was busy.
        if (r.status >= 500 || r.status === 429) return setUnread(true);
        const data = await r.json();
        if (data.code === "school_unavailable") setInviteError(t("auth.invite.schoolUnavailable"));
        else if (data.code === "program_closed") setInviteError(t("auth.invite.programClosed"));
        else if (data.error) setInviteError(data.error);
        else setInvite(data);
      })
      .catch(() => setUnread(true))
      .finally(() => setLoading(false));
  }, [token, attempt]);

  const form = useForm<FormValues>({
    resolver: zodResolver(makeSchema()),
    defaultValues: { firstName: "", lastName: "", phone: "", password: "" },
  });
  useKeptForm("invite:form", form);

  // Pre-fill the name an admin supplied in a bulk import (still editable).
  useEffect(() => {
    if (invite?.firstName || invite?.lastName) {
      const typed = form.getValues(); // already typed (the language was changed): kept
      form.reset({ ...typed, firstName: typed.firstName || (invite.firstName ?? ""), lastName: typed.lastName || (invite.lastName ?? "") });
    }
  }, [invite]); // eslint-disable-line react-hooks/exhaustive-deps

  async function onSubmit(data: FormValues) {
    if (!invite) return;
    setSubmitting(true);
    try {
      let session: Session | null = null;
      if (!isStrongPassword(data.password)) {
        // A new account needs a strong password; an existing one (a parent
        // invited to a second school) may sign in with the one it has.
        const { data: existing, error: existingErr } = await supabase.auth.signInWithPassword({
          email: invite.email,
          password: data.password,
        });
        if (existingErr || !existing.session) {
          form.setError("password", { message: t("auth.validation.passwordWeak", { count: passwordMinLength() }) });
          return;
        }
        session = existing.session;
      } else {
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

        session = signUpData?.session ?? null;
        // Where new accounts confirm their e-mail, an address that has an account
        // is not refused: the answer is a person without a way to sign in.
        const known = !signUpError && !session && signUpData?.user?.identities?.length === 0;
        if (signUpError || known) {
          // Someone who already has an account (e.g. a parent invited to a
          // second child's school) couldn't accept at all — signUp just
          // errored. Sign them in with the password they typed instead.
          if (signUpError && !/already registered|already exists/i.test(signUpError.message)) throw signUpError;
          const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
            email: invite.email,
            password: data.password,
          });
          if (signInError)
            throw new Error(t("auth.invite.existingAccount"));
          session = signInData.session;
        }
      }
      if (!session) {
        toast.success(t("auth.invite.confirmEmail"));
        setLocation("/auth/login");
        return;
      }

      // Accept the invitation (sets role + school_id on profile)
      setMovingHere(true); // someone who is in a school already moves to this one, or to this role
      const result = await acceptInvite(token, session.access_token);
      if ("error" in result) throw new Error(result.error);

      // The /auth/me profile cached at sign-in has no role/school yet;
      // without a refetch ProtectedRoute bounced the new user to "/".
      // Someone who already belonged to another school now has this one as
      // their active school: drop everything cached for the previous one.
      await queryClient.cancelQueries();
      queryClient.clear();
      await queryClient.fetchQuery({ queryKey: getGetMeQueryKey(), queryFn: () => getMe() }).catch(() => {});
      await new Promise((r) => setTimeout(r)); // the profile is on the page before the changes elsewhere count again

      setSuccess(true);
      toast.success(t("auth.invite.welcomeToast", { school: invite.schoolName }));

      setTimeout(() => setLocation(dashboardPathForRole(result.role)), 1500);
    } catch (err: unknown) {
      toast.error(authErrorMessage(err, t("auth.invite.genericError")));
    } finally {
      setMovingHere(false);
      setSubmitting(false);
    }
  }

  const roleLabel = invite?.role
    ? hasRoleLabel(invite.role)
      ? t(`common.roles.${invite.role}`).toLowerCase()
      : invite.role.replace(/_/g, " ")
    : t("auth.invite.member");
  const aside: AuthAside = {
    eyebrow: t("auth.invite.aside.eyebrow"),
    title: (
      <>
        {t("auth.invite.aside.titleLine1")}
        <br />
        <em className="italic text-[#d6b673]">
          {t("auth.invite.aside.titleLine2", { school: invite?.schoolName ?? t("auth.register.yourSchool") })}
        </em>
      </>
    ),
    points: [
      t("auth.invite.aside.point1"),
      t("auth.invite.aside.point2"),
      t("auth.invite.aside.point3"),
      t("auth.invite.aside.point4"),
    ],
    note: t("auth.invite.aside.note"),
  };

  if (loading) {
    return (
      <AuthShell aside={aside}>
        <div className="flex items-center justify-center py-16" role="status" aria-label={t("auth.invite.loading")}>
          <Loader2 className="h-7 w-7 animate-spin text-ink-soft" />
        </div>
      </AuthShell>
    );
  }

  if (unread) {
    return (
      <AuthShell aside={aside}>
        <h1 className="sr-only">{t("auth.invite.loadFailed")}</h1>
        <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />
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
          {t("auth.invite.unusableTitle")}
        </h1>
        <p className="mt-3 text-ink-soft">{inviteError}</p>
        <p className="mt-3 text-sm text-ink-soft">
          {t("auth.invite.unusableBody")}
        </p>
        <Link href="/auth/login" className={`${authSubmit} mt-8`}>
          {t("auth.invite.goToSignIn")}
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
            {t("auth.invite.welcomeAboard")}
          </h1>
          <p className="mt-3 text-ink-soft">{t("auth.invite.redirecting")}</p>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell aside={aside}>
      <AuthHeading
        eyebrow={t("auth.invite.eyebrow", { role: roleLabel })}
        title={rich(t("auth.invite.title", { school: invite?.schoolName ?? "" }), {
          i: (s) => <span className="italic">{s}</span>,
        })}
      >
        {t("auth.invite.lead")}
      </AuthHeading>
      {!!invite?.courses?.length && (
        <div className="mb-6 rounded-xl border border-ink/10 bg-verdant/5 p-4" data-testid="invite-classes">
          <p className="text-sm font-medium text-ink">{t("auth.invite.yourClasses")}</p>
          <ul className="mt-1 list-disc pl-5 text-sm text-ink-soft">
            {invite.courses.map((c, i) => <li key={i} className="break-words">{c}</li>)}
          </ul>
        </div>
      )}

      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5" noValidate>
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="firstName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className={authLabel}>{t("auth.fields.firstName")}</FormLabel>
                  <FormControl>
                    <Input placeholder={t("auth.fields.firstNamePlaceholder")} autoComplete="given-name" className={authInput} {...field} />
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
                  <FormLabel className={authLabel}>{t("auth.fields.lastName")}</FormLabel>
                  <FormControl>
                    <Input placeholder={t("auth.fields.lastNamePlaceholderAlt")} autoComplete="family-name" className={authInput} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          {/* Email — read-only, from the invitation */}
          <div className="space-y-2">
            <label htmlFor="invite-email" className={authLabel}>
              {t("auth.fields.email")}
            </label>
            <Input
              id="invite-email"
              value={invite?.email ?? ""}
              readOnly
              aria-readonly="true"
              className={`${authInput} bg-paper-2 text-ink-soft`}
            />
            <p className="text-xs text-ink-soft">{t("auth.invite.emailHint")}</p>
          </div>

          <FormField
            control={form.control}
            name="phone"
            render={({ field }) => (
              <FormItem>
                <FormLabel className={authLabel}>{t("auth.fields.phone")}</FormLabel>
                <FormControl>
                  <PhoneInput placeholder={t("auth.fields.phonePlaceholder")} className={authInput} {...field} />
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
                <FormLabel className={authLabel}>{t("auth.invite.createPassword")}</FormLabel>
                <FormControl>
                  <Input
                    placeholder={t("auth.fields.atLeastChars", { count: 8 })}
                    type="password"
                    autoComplete="new-password"
                    aria-describedby="invite-password-rules"
                    className={authInput}
                    {...field}
                  />
                </FormControl>
                <PasswordChecklist id="invite-password-rules" password={field.value} />
                <FormMessage />
              </FormItem>
            )}
          />

          <div className="pt-2">
            <button type="submit" className={authSubmit} disabled={submitting}>
              {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {t("auth.invite.submit")}
            </button>
          </div>
          <p className="text-xs leading-relaxed text-ink-soft">
            {t("auth.invite.existingHint")}
          </p>
        </form>
      </Form>
    </AuthShell>
  );
}
