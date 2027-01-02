import { useEffect, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useKeptForm } from "@/lib/keptState";
import { safeRedirectPath } from "@/lib/roleHome";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { supabase } from "@/lib/supabase";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { ArrowRight, Building2, GraduationCap, Loader2, MailOpen } from "lucide-react";
import {
  AuthShell,
  AuthHeading,
  authInput,
  authLabel,
  authSubmit,
  type AuthAside,
} from "@/components/public/AuthShell";
import { goldCta, inlineLink } from "@/components/public/Primitives";
import { rich } from "@/components/public/RichText";
import { getLocale, t } from "@/i18n";
import { authErrorMessage } from "./authErrors";
import { START_SCHOOL_PATH } from "@/lib/joinSchool";
import { isStrongPassword, passwordMinLength } from "@/lib/passwordRules";
import { platformRefusal, usePlatformStatus } from "@/lib/platformStatus";
import { phoneDigitCount } from "@/lib/phoneFormat";
import { PasswordChecklist } from "@/components/forms/PasswordChecklist";
import { PhoneInput } from "@/components/forms/PhoneInput";

// Built at render so validation messages are in the current language.
const makeRegisterSchema = () =>
  z.object({
    firstName: z.string().min(2, t("auth.validation.firstName")),
    lastName: z.string().min(2, t("auth.validation.lastName")),
    email: z.string().email(t("auth.validation.email")),
    phone: z.string().refine((v) => phoneDigitCount(v) >= 7, t("auth.validation.phone")),
    password: z.string().refine(isStrongPassword, t("auth.validation.passwordWeak", { count: passwordMinLength() })),
  });

type RegisterFormValues = z.infer<ReturnType<typeof makeRegisterSchema>>;

/**
 * Sign-up. Students no longer create an account to join a school: they apply
 * (the school admits them and its email sets up their account) or accept an
 * invitation (/invite/:token creates the account with the right role). So
 * this page only signs up someone starting a new school (?intent=school,
 * which then asks for the school). Anything else lands on a short page that
 * points to applying, invitations and starting a school; the old links are
 * sent where they belong.
 */
export default function Register() {
  const { registrationOpen } = usePlatformStatus();
  const [, setLocation] = useLocation();
  const search = useSearch();
  const params = new URLSearchParams(search);
  const intent = params.get("intent");
  const invite = params.get("invite");
  const oldJoinSchool = params.get("schoolId");
  // Only a path on this site ("/x"), never "//host" or "https://host".
  const safeNext = safeRedirectPath(params.get("next"));
  const toApplyPage = safeNext && /\/apply\/?(\?(program=[\w-]+|sponsor=1)(&(program=[\w-]+|sponsor=1))?)?$/.test(safeNext) ? safeNext : null;

  // Old links: an invitation, a school's apply page, the retired "join this school".
  const redirect = invite ? `/invite/${encodeURIComponent(invite)}` : toApplyPage ?? (oldJoinSchool ? "/onboarding/join" : null);
  useEffect(() => {
    if (redirect) setLocation(redirect, { replace: true });
  }, [redirect, setLocation]);
  if (redirect) return null;

  if (intent !== "school") return <JoinGate next={safeNext} />;
  return registrationOpen ? <StartSchoolSignUp /> : <SignUpClosed />;
}

/** Where to go instead of creating an account: apply, an invitation, or start a school. */
function JoinGate({ next }: { next: string | null }) {
  const aside: AuthAside = {
    eyebrow: t("auth.gate.aside.eyebrow"),
    title: (
      <>
        {t("auth.gate.aside.titleLine1")}
        <br />
        <em className="italic text-[#d6b673]">{t("auth.gate.aside.titleLine2")}</em>
      </>
    ),
    points: [t("auth.gate.aside.point1"), t("auth.gate.aside.point2"), t("auth.gate.aside.point3")],
    note: t("auth.gate.aside.note"),
  };
  const loginHref = next ? `/auth/login?redirect=${encodeURIComponent(next)}` : "/auth/login";
  return (
    <AuthShell aside={aside}>
      <AuthHeading eyebrow={t("public.cta.joinSchool")} title={t("auth.gate.title")}>
        {t("auth.gate.lead")}
      </AuthHeading>

      <ul className="space-y-3" data-testid="register-gate">
        <li className="rounded-2xl border border-hairline bg-paper-card p-4">
          <p className="flex items-center gap-2 font-semibold text-ink">
            <GraduationCap className="h-4 w-4 text-gold-ink" aria-hidden="true" />
            {t("auth.gate.apply.title")}
          </p>
          <p className="mt-1 text-sm text-ink-soft">{t("auth.gate.apply.body")}</p>
          <Link href="/onboarding/join" className={`${goldCta} mt-3 w-full`} data-testid="gate-find-school">
            {t("auth.gate.apply.cta")} <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </li>
        <li className="rounded-2xl border border-hairline bg-paper-card p-4">
          <p className="flex items-center gap-2 font-semibold text-ink">
            <MailOpen className="h-4 w-4 text-gold-ink" aria-hidden="true" />
            {t("auth.gate.invite.title")}
          </p>
          <p className="mt-1 text-sm text-ink-soft">{t("auth.gate.invite.body")}</p>
        </li>
        <li className="rounded-2xl border border-hairline bg-paper-card p-4">
          <p className="flex items-center gap-2 font-semibold text-ink">
            <Building2 className="h-4 w-4 text-gold-ink" aria-hidden="true" />
            {t("auth.gate.start.title")}
          </p>
          <p className="mt-1 text-sm text-ink-soft">
            {rich(t("auth.gate.start.body"), {
              link: (s) => (
                <Link href={START_SCHOOL_PATH} className={inlineLink} data-testid="gate-start-school">
                  {s}
                </Link>
              ),
            })}
          </p>
        </li>
      </ul>

      <p className="mt-8 border-t border-hairline pt-6 text-sm text-ink-soft">
        {rich(t("public.home.hero.haveAccount"), {
          link: (s) => (
            <Link href={loginHref} className={inlineLink}>
              {s}
            </Link>
          ),
        })}
      </p>
    </AuthShell>
  );
}

/** New schools are switched off (Platform Settings): said before anyone makes an account for nothing. */
function SignUpClosed() {
  return (
    <AuthShell aside={{ eyebrow: t("auth.gate.aside.eyebrow"), title: t("auth.gate.aside.titleLine1"), points: [t("auth.gate.aside.point1"), t("auth.gate.aside.point2"), t("auth.gate.aside.point3")], note: t("auth.gate.aside.note") }}>
      <AuthHeading eyebrow={t("auth.gate.start.title")} title={t("platform.registrationClosedTitle")}>
        {platformRefusal("registration_closed")}
      </AuthHeading>
      <Link href="/" className={inlineLink} data-testid="signup-closed">{t("common.back")}</Link>
    </AuthShell>
  );
}

/** Sign-up for someone starting a new school; /onboarding/setup then asks for the school. */
function StartSchoolSignUp() {
  const [isLoading, setIsLoading] = useState(false);
  const [, setLocation] = useLocation();

  const form = useForm<RegisterFormValues>({
    resolver: zodResolver(makeRegisterSchema()),
    defaultValues: {
      firstName: "",
      lastName: "",
      email: "",
      phone: "",
      password: "",
    },
  });
  useKeptForm("register:form", form);

  async function onSubmit(data: RegisterFormValues) {
    setIsLoading(true);
    try {
      const { data: signUpData, error } = await supabase.auth.signUp({
        email: data.email,
        password: data.password,
        options: {
          // The confirmation email brings them back to sign in and on to the school request.
          emailRedirectTo: `${window.location.origin}/auth/login?redirect=${encodeURIComponent("/onboarding/setup")}`,
          data: {
            first_name: data.firstName,
            last_name: data.lastName,
            phone: data.phone,
          },
        },
      });

      // Not said here that the address has an account: its owner is written to.
      const known = !!error && (error.code === "user_already_exists" || error.code === "email_exists" || /already registered|already exists/i.test(error.message));
      if (error && !known) throw error;

      if (signUpData.session) {
        toast.success(t("auth.register.createdSetup"));
        setLocation("/onboarding/setup");
      } else {
        // Told each time, whatever the answer was: only our server finds out
        // whether there was an account, and nobody waits for that.
        void fetch("/api/auth/sign-up-notice", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: data.email, locale: getLocale() }),
          keepalive: true,
        }).catch(() => {});
        toast.success(t("auth.register.createdConfirm"));
        setLocation(`/auth/login?redirect=${encodeURIComponent("/onboarding/setup")}`);
      }
    } catch (error: unknown) {
      toast.error(authErrorMessage(error, t("auth.register.failed")));
    } finally {
      setIsLoading(false);
    }
  }

  const aside: AuthAside = {
    eyebrow: t("auth.register.startAside.eyebrow"),
    title: (
      <>
        {t("auth.register.startAside.titleLine1")}
        <br />
        <em className="italic text-[#d6b673]">{t("auth.register.startAside.titleLine2")}</em>
      </>
    ),
    points: [
      t("auth.register.startAside.point1"),
      t("auth.register.startAside.point2"),
      t("auth.register.startAside.point3"),
      t("auth.register.startAside.point4"),
    ],
    note: t("auth.register.startAside.note"),
  };

  return (
    <AuthShell aside={aside}>
      <AuthHeading eyebrow={t("auth.register.getStarted")} title={t("auth.register.title")}>
        {t("auth.register.takesAMinuteNext")}
      </AuthHeading>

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
                    <Input placeholder={t("auth.fields.lastNamePlaceholder")} autoComplete="family-name" className={authInput} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel className={authLabel}>{t("auth.fields.email")}</FormLabel>
                <FormControl>
                  <Input
                    placeholder={t("auth.fields.emailPlaceholder")}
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
                <FormLabel className={authLabel}>{t("auth.fields.password")}</FormLabel>
                <FormControl>
                  <Input
                    placeholder={t("auth.fields.atLeastChars", { count: 8 })}
                    type="password"
                    autoComplete="new-password"
                    aria-describedby="register-password-rules"
                    className={authInput}
                    {...field}
                  />
                </FormControl>
                <PasswordChecklist id="register-password-rules" password={field.value} />
                <FormMessage />
              </FormItem>
            )}
          />
          <div className="pt-2">
            <button type="submit" className={authSubmit} disabled={isLoading}>
              {isLoading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {t("auth.register.submit")}
            </button>
          </div>
        </form>
      </Form>

      <p className="mt-8 border-t border-hairline pt-6 text-sm text-ink-soft">
        {rich(t("public.home.hero.haveAccount"), {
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
