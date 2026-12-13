import { useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey } from "@workspace/api-client-react";
import { safeRedirectPath } from "@/lib/roleHome";
import { joinSchool, PENDING_SCHOOL_KEY } from "@/lib/joinSchool";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { supabase } from "@/lib/supabase";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import {
  AuthShell,
  AuthHeading,
  authInput,
  authLabel,
  authSubmit,
  type AuthAside,
} from "@/components/public/AuthShell";
import { inlineLink } from "@/components/public/Primitives";
import { rich } from "@/components/public/RichText";
import { t } from "@/i18n";
import { authErrorMessage } from "./authErrors";

// Built at render so validation messages are in the current language.
const makeRegisterSchema = () =>
  z.object({
    firstName: z.string().min(2, t("auth.validation.firstName")),
    lastName: z.string().min(2, t("auth.validation.lastName")),
    email: z.string().email(t("auth.validation.email")),
    phone: z.string().min(7, t("auth.validation.phone")),
    password: z.string().min(8, t("auth.validation.passwordMin", { count: 8 })),
  });

type RegisterFormValues = z.infer<ReturnType<typeof makeRegisterSchema>>;

export default function Register() {
  const [isLoading, setIsLoading] = useState(false);
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  // wouter's location is the pathname only — the query string has to come
  // from useSearch(). Parsing location.split("?") meant schoolId was always
  // null, so "Join a school" sign-ups never joined anything and landed on
  // the request-a-new-school page instead.
  const search = useSearch();
  const params = new URLSearchParams(search);
  const schoolId = params.get("schoolId");
  const schoolName = params.get("schoolName");
  // Only a path on this site ("/x"), never "//host" or "https://host".
  const rawNext = params.get("next");
  const safeNext = safeRedirectPath(rawNext);
  const nextPath = safeNext ?? "/onboarding/setup";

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

  async function onSubmit(data: RegisterFormValues) {
    setIsLoading(true);
    try {
      const { data: signUpData, error } = await supabase.auth.signUp({
        email: data.email,
        password: data.password,
        options: {
          // Coming from a school's apply page: the confirmation email brings
          // them back to sign in and on to that page.
          ...(safeNext ? { emailRedirectTo: `${window.location.origin}/auth/login?redirect=${encodeURIComponent(safeNext)}` } : {}),
          data: {
            first_name: data.firstName,
            last_name: data.lastName,
            phone: data.phone,
            ...(schoolId ? { [PENDING_SCHOOL_KEY]: schoolId } : {}),
          },
        },
      });

      if (error) throw error;

      if (signUpData.session) {
        // If joining a school, link the account to that school
        if (schoolId) {
          const joinError = await joinSchool(schoolId, signUpData.session.access_token).catch((e: unknown) =>
            e instanceof Error ? e.message : t("auth.register.joinFailed"),
          );
          if (joinError) {
            // Account exists but isn't linked; /onboarding/setup retries the
            // pending join from user_metadata on its next visit.
            toast.error(joinError);
            setLocation("/onboarding/setup");
            return;
          }
          // The profile cached on sign-in still has no role/school — refetch
          // before routing, or ProtectedRoute bounces the new student to "/".
          await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
          toast.success(t("auth.register.createdJoined", { school: schoolName ?? t("auth.register.yourSchool") }));
          setLocation("/dashboard/student");
        } else {
          toast.success(t("auth.register.createdSetup"));
          setLocation(nextPath);
        }
      } else {
        // Email confirmation required
        toast.success(t("auth.register.createdConfirm"));
        setLocation(safeNext ? `/auth/login?redirect=${encodeURIComponent(safeNext)}` : "/auth/login");
      }
    } catch (error: unknown) {
      toast.error(authErrorMessage(error, t("auth.register.failed")));
    } finally {
      setIsLoading(false);
    }
  }

  const aside: AuthAside = schoolName
    ? {
        eyebrow: t("auth.register.joinAside.eyebrow"),
        title: (
          <>
            {t("auth.register.joinAside.titleLine1")}
            <br />
            <em className="italic text-[#d6b673]">{t("auth.register.joinAside.titleLine2", { school: schoolName })}</em>
          </>
        ),
        points: [
          t("auth.register.joinAside.point1"),
          t("auth.register.joinAside.point2"),
          t("auth.register.joinAside.point3"),
          t("auth.register.joinAside.point4"),
        ],
        note: t("auth.register.joinAside.note"),
      }
    : {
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
      <AuthHeading
        eyebrow={schoolName ? t("public.cta.joinSchool") : t("auth.register.getStarted")}
        title={t("auth.register.title")}
      >
        {schoolName ? (
          rich(t("auth.register.joining", { school: schoolName }), {
            b: (s) => <span className="font-semibold text-ink">{s}</span>,
          })
        ) : (
          <>{params.get("next") ? t("auth.register.takesAMinute") : t("auth.register.takesAMinuteNext")}</>
        )}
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
                  <Input placeholder={t("auth.fields.phonePlaceholder")} type="tel" autoComplete="tel" className={authInput} {...field} />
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
                    placeholder={t("auth.fields.atLeastChars", { count: 6 })}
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
              {t("auth.register.submit")}
            </button>
          </div>
        </form>
      </Form>

      <p className="mt-8 border-t border-hairline pt-6 text-sm text-ink-soft">
        {rich(t("public.home.hero.haveAccount"), {
          link: (s) => (
            <Link href={safeNext ? `/auth/login?redirect=${encodeURIComponent(safeNext)}` : "/auth/login"} className={inlineLink}>
              {s}
            </Link>
          ),
        })}
      </p>
    </AuthShell>
  );
}
