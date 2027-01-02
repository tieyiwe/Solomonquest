import { isHelping } from "@/lib/helpSession";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { getLocale, hasExplicitLocale, setLocale, type Locale } from "./index";
import { useAuth } from "@/contexts/AuthContext";

/**
 * Re-renders the app when the language changes. The key remounts everything
 * below it, so plain `t()` calls pick up the new language without every
 * component subscribing. Language changes are rare, so the remount is fine.
 */
export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(getLocale);
  useEffect(() => {
    const onChange = (e: Event) => setLocaleState((e as CustomEvent<Locale>).detail);
    window.addEventListener("localechange", onChange);
    return () => window.removeEventListener("localechange", onChange);
  }, []);
  return <Fragment key={locale}>{children}</Fragment>;
}

/**
 * After sign-in, follow the language saved on the account (or the school's
 * default) unless the person already picked one in this browser.
 */
export function LocaleFromProfile() {
  const { user } = useAuth() as { user?: { locale?: string | null; schoolDefaultLocale?: string | null } | null };
  const saved = user?.locale ?? null;
  const schoolDefault = user?.schoolDefaultLocale ?? null;
  useEffect(() => {
    // A helper keeps their own language in the account of the person they help.
    if (hasExplicitLocale() || isHelping()) return;
    const want = (saved || schoolDefault) as Locale | null;
    if (want && want !== getLocale()) void setLocale(want, { remember: !!saved });
  }, [saved, schoolDefault]);
  return null;
}
