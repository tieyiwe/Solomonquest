import { useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey } from "@workspace/api-client-react";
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

const registerSchema = z.object({
  firstName: z.string().min(2, "First name is required"),
  lastName: z.string().min(2, "Last name is required"),
  email: z.string().email("Please enter a valid email address"),
  phone: z.string().min(7, "Please enter a valid phone number"),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

type RegisterFormValues = z.infer<typeof registerSchema>;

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
  const nextPath = params.get("next") ?? "/onboarding/setup";

  const form = useForm<RegisterFormValues>({
    resolver: zodResolver(registerSchema),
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
            e instanceof Error ? e.message : "Could not join the school",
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
          toast.success(`Account created! Welcome to ${schoolName ?? "your school"}.`);
          setLocation("/dashboard/student");
        } else {
          toast.success("Account created! Setting up your profile...");
          setLocation(nextPath);
        }
      } else {
        // Email confirmation required
        toast.success("Account created! Please check your email to confirm your address, then log in.");
        setLocation("/auth/login");
      }
    } catch (error: unknown) {
      const msg =
        error instanceof Error && error.message
          ? error.message
          : typeof error === "string" && error
            ? error
            : "Failed to register. Please try again.";
      toast.error(msg);
    } finally {
      setIsLoading(false);
    }
  }

  const aside: AuthAside = schoolName
    ? {
        eyebrow: "Joining a school",
        title: (
          <>
            Welcome to
            <br />
            <em className="italic text-[#d6b673]">{schoolName}.</em>
          </>
        ),
        points: [
          "Your courses, due dates and grades in one view",
          "Submit work and take quizzes online",
          "Your transcript and certificates when you finish",
          "Only you and your school can see your records",
        ],
        note: "Your account is linked to this school as soon as it's created.",
      }
    : {
        eyebrow: "Starting a school",
        title: (
          <>
            Create your account.
            <br />
            <em className="italic text-[#d6b673]">Then your school.</em>
          </>
        ),
        points: [
          "Create your personal account first",
          "Tell us your school's name and purpose",
          "A platform administrator reviews the request",
          "Once approved, add your branding, programs and people",
        ],
        note: "Joining an existing school? Use the invitation link your school emailed you.",
      };

  return (
    <AuthShell aside={aside}>
      <AuthHeading eyebrow={schoolName ? "Join your school" : "Get started"} title="Create your account">
        {schoolName ? (
          <>
            You're joining <span className="font-semibold text-ink">{schoolName}</span>.
          </>
        ) : (
          <>It takes a minute.{params.get("next") ? "" : " Next, you'll tell us about your school."}</>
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
                    <Input placeholder="Doe" autoComplete="family-name" className={authInput} {...field} />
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
                <FormLabel className={authLabel}>Password</FormLabel>
                <FormControl>
                  <Input
                    placeholder="At least 6 characters"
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
              Create account
            </button>
          </div>
        </form>
      </Form>

      <p className="mt-8 border-t border-hairline pt-6 text-sm text-ink-soft">
        Already have an account?{" "}
        <Link href="/auth/login" className={inlineLink}>
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}
