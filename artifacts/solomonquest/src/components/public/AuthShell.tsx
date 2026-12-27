import type { ReactNode } from "react";
import { Link } from "wouter";
import { ArrowLeft, Check } from "lucide-react";
import { BrandSymbol, BrandTile } from "@/components/brand/BrandMark";
import { Eyebrow } from "@/components/public/Primitives";
import { rich } from "@/components/public/RichText";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { t } from "@/i18n";

export interface AuthAside {
  eyebrow: string;
  title: ReactNode;
  points: string[];
  note?: ReactNode;
}

/** The default panel (a function so it's built in the current language). */
export function defaultAside(): AuthAside {
  return {
    eyebrow: t("auth.shell.eyebrow"),
    title: (
      <>
        {t("auth.shell.titleLine1")}
        <br />
        <em className="italic text-[#d6b673]">{t("auth.shell.titleLine2")}</em>
      </>
    ),
    points: [t("auth.shell.point1"), t("auth.shell.point2"), t("auth.shell.point3"), t("auth.shell.point4")],
    note: t("auth.shell.note"),
  };
}

/**
 * Split layout for sign-in, sign-up, password reset and invitations: the form
 * on paper, and a quiet ink panel (desktop only) that says, truthfully, what
 * the account gives you. Keeps the form focused; no stock photos or quotes.
 */
export function AuthShell({
  children,
  aside = defaultAside(),
  footer,
}: {
  children: ReactNode;
  aside?: AuthAside;
  footer?: ReactNode;
}) {
  return (
    <div className="sq-public grid min-h-screen grid-cols-[minmax(0,1fr)] bg-paper text-ink lg:grid-cols-[minmax(0,1fr)_minmax(0,0.92fr)]">
      <div className="relative isolate flex flex-col">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
          <div className="absolute -left-40 -top-48 h-[30rem] w-[30rem] rounded-full bg-[radial-gradient(closest-side,rgba(201,160,84,0.12),transparent)] dark:bg-[radial-gradient(closest-side,rgba(201,160,84,0.07),transparent)]" />
          <div className="sq-grain absolute inset-0 opacity-[0.03] mix-blend-multiply dark:opacity-[0.05] dark:mix-blend-screen" />
        </div>
        <header className="flex flex-wrap items-center justify-between gap-x-2 px-4 pt-[max(1.25rem,env(safe-area-inset-top))] sm:px-8 lg:px-12">
          <Link href="/" className="flex items-center gap-2.5 rounded-md" aria-label={t("public.nav.home")}>
            <BrandTile className="h-9 w-9" rounded="rounded-[10px]" />
            <span className="font-serif text-[1.35rem] font-semibold tracking-tight" translate="no">
              SolomonQuest
            </span>
          </Link>
          <div className="flex items-center gap-1 sm:gap-3">
            <LanguageSwitcher className="hidden text-ink-soft sm:inline-flex [&_option]:bg-paper [&_option]:text-ink [&_select:hover]:text-ink" />
            <Link
              href="/"
              className="inline-flex min-h-11 py-2 text-center items-center gap-1.5 rounded-full px-3 text-sm text-ink-soft transition-colors hover:text-ink"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">{t("public.cta.backToHome")}</span>
              <span className="sm:hidden">{t("auth.shell.home")}</span>
            </Link>
          </div>
        </header>

        <main className="flex flex-1 items-center justify-center px-4 py-10 sm:px-8 sm:py-14 lg:px-12">
          <div className="sq-rise w-full max-w-[26rem]">{children}</div>
        </main>

        <footer className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-xs text-ink-soft sm:px-8 lg:px-12">
          <LanguageSwitcher className="w-full text-ink-soft sm:hidden [&_option]:bg-paper [&_option]:text-ink [&_select:hover]:text-ink" />
          {footer ?? (
            <>
              <span>
                {rich(t("auth.shell.needHand"), {
                  link: (s) => (
                    <Link href="/help" className="underline decoration-gold-fill/60 underline-offset-4 hover:text-ink">
                      {s}
                    </Link>
                  ),
                })}
              </span>
              <span className="text-[10px] uppercase tracking-[0.22em]">{t("public.footer.poweredBy")}</span>
            </>
          )}
        </footer>
      </div>

      <aside className="relative isolate hidden overflow-hidden bg-[#141d33] text-[#f4efe3] lg:flex lg:flex-col lg:justify-between lg:p-14 xl:p-16">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
          <div className="absolute -right-40 -top-40 h-[36rem] w-[36rem] rounded-full bg-[radial-gradient(closest-side,rgba(201,160,84,0.2),transparent)]" />
          <div className="absolute -bottom-24 -left-24 h-[22rem] w-[22rem] rounded-full bg-[radial-gradient(closest-side,rgba(110,140,200,0.12),transparent)]" />
          <div className="sq-grain absolute inset-0 opacity-[0.06] mix-blend-screen" />
          <BrandSymbol className="absolute -bottom-16 -right-10 h-[26rem] w-[26rem] text-white opacity-[0.035]" />
        </div>
        <Eyebrow onNight>{aside.eyebrow}</Eyebrow>
        <div className="max-w-md">
          <p className="font-serif text-[clamp(2.4rem,1.6rem+2vw,3.4rem)] font-medium leading-[1.05] tracking-tight">
            {aside.title}
          </p>
          <ul className="mt-10 space-y-4">
            {aside.points.map((p) => (
              <li key={p} className="flex gap-3.5 text-[0.98rem] leading-relaxed text-[#cfd3dc]">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[#c9a054]/50">
                  <Check className="h-3 w-3 text-[#d6b673]" aria-hidden="true" />
                </span>
                {p}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-sm text-[#b8bdc8]">{aside.note}</p>
      </aside>
    </div>
  );
}

/** Heading block used at the top of each auth form. */
export function AuthHeading({
  eyebrow,
  title,
  children,
}: {
  eyebrow?: string;
  title: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="mb-8">
      {eyebrow && <Eyebrow className="mb-4">{eyebrow}</Eyebrow>}
      <h1 className="font-serif text-[2.4rem] font-medium leading-[1.05] tracking-tight text-ink sm:text-[2.75rem]">
        {title}
      </h1>
      {children && <div className="mt-3 text-ink-soft">{children}</div>}
    </div>
  );
}

/** Input styling for the public forms: taller, paper-toned, gold focus. */
export const authInput =
  "h-12 rounded-xl border-hairline bg-paper-card px-4 text-[0.98rem] text-ink shadow-none placeholder:text-ink-soft/60 focus-visible:border-gold-fill focus-visible:ring-2 focus-visible:ring-gold-fill/30 focus-visible:ring-offset-0";

/** Full-width primary submit (ink, so gold stays rare). */
export const authSubmit =
  "inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-ink text-[0.98rem] font-semibold text-paper transition-[opacity,transform] duration-200 hover:opacity-90 active:scale-[0.99] disabled:pointer-events-none disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c9a054]";

export const authLabel = "text-sm font-medium text-ink";
