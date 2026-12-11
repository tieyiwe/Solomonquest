import { useMemo, type ReactNode } from "react";
import { Link } from "wouter";
import { SafeImage } from "@/components/common/SafeImage";
import {
  buildSchoolTheme,
  contrast,
  hexToRgb,
  rgbToHsl,
  schoolLogoUrl,
  themeInputFromSchool,
  triplet,
  type ModeTokens,
} from "@/lib/schoolTheme";
import { cn } from "@/lib/utils";
import { schoolTileColors } from "@/components/public/Primitives";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { rich } from "@/components/public/RichText";
import { t } from "@/i18n";

type SchoolLike = Record<string, unknown> | null | undefined;

const PAPER_LIGHT = rgbToHsl([250, 247, 240]); // --paper (light)

function vars(t: ModeTokens, radius: string, heading: string): string {
  const v: Record<string, string> = {
    "--primary": triplet(t.primary),
    "--primary-foreground": triplet(t.primaryFg),
    "--ring": triplet(t.primary),
    "--accent": triplet(t.accentTint),
    "--accent-foreground": triplet(t.accentTintFg),
    "--gold": triplet(t.gold),
    "--gold-foreground": triplet(t.goldFg),
    "--radius": radius,
    "--school-heading": heading,
  };
  return Object.entries(v)
    .map(([k, val]) => `${k}:${val};`)
    .join("");
}

/**
 * CSS that re-points the design tokens (--primary, --ring, --accent, --gold,
 * --radius) at one school's colours, for the elements inside `.sq-school-scope`
 * only. Built with lib/schoolTheme, so every colour already passed the
 * contrast guard for light and dark mode. Only numbers we generate go into
 * the CSS; nothing typed by the school does. Unlike the in-app theme this is
 * not a global <style id="sq-school-theme">, so the platform chrome and other
 * pages keep the platform colours.
 *
 * `--school-heading` is the heading colour: the school's own heading colour in
 * light mode when it reads on paper (≥ 4.5:1), otherwise the guarded primary;
 * ivory ink in dark mode, where a lightened brand colour reads as loud.
 */
export function schoolScopeCss(school: SchoolLike, headingHex?: string | null): string | null {
  const input = themeInputFromSchool(school);
  const theme = input ? buildSchoolTheme(input) : null;
  if (!theme) return null;
  const hRgb = headingHex ? hexToRgb(headingHex) : null;
  const lightHeading =
    hRgb && contrast(rgbToHsl(hRgb), PAPER_LIGHT) >= 4.5 ? headingHex! : `hsl(${triplet(theme.light.primary)})`;
  return (
    `.sq-school-scope{${vars(theme.light, theme.radius, lightHeading)}}` +
    `.dark .sq-school-scope{${vars(theme.dark, theme.radius, "var(--ink)")}}`
  );
}

/** Wraps a school page's content so shadcn components inside use the school's colours. */
export function SchoolThemeScope({
  school,
  headingColor,
  className,
  children,
}: {
  school: SchoolLike;
  headingColor?: string | null;
  className?: string;
  children: ReactNode;
}) {
  const css = useMemo(() => schoolScopeCss(school, headingColor), [school, headingColor]);
  return (
    <div className={cn("sq-school-scope [--school-heading:var(--ink)]", className)}>
      {css && <style>{css}</style>}
      {children}
    </div>
  );
}

/**
 * Header + footer for school-owned flows (applying, application status): the
 * school's logo and name up top, a quiet "Powered by SolomonQuest" below.
 */
export function SchoolShell({
  school,
  children,
  right,
}: {
  school: (Record<string, unknown> & { name?: string; slug?: string }) | null | undefined;
  children: ReactNode;
  right?: ReactNode;
}) {
  const name = (school?.name as string | undefined) ?? t("schoolSite.school");
  const slug = school?.slug as string | undefined;
  const logo = schoolLogoUrl(school);
  const primary = (school?.primary_color ?? school?.primaryColor) as string | undefined;
  const brand = (
    <span className="flex min-w-0 items-center gap-3">
      <SafeImage
        src={logo}
        alt=""
        width={40}
        height={40}
        decoding="async"
        className="h-10 w-10 shrink-0 rounded-[10px] border border-hairline bg-white object-contain p-0.5"
        fallback={
          <span
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] font-serif text-lg font-semibold"
            style={schoolTileColors(primary)}
            aria-hidden="true"
          >
            {name.charAt(0)}
          </span>
        }
      />
      <span className="truncate font-serif text-xl font-semibold tracking-tight text-ink">{name}</span>
    </span>
  );
  return (
    <SchoolThemeScope school={school} className="flex min-h-screen flex-col bg-paper text-ink">
      <header className="sticky top-0 z-30 border-b border-hairline bg-paper/85 pt-[env(safe-area-inset-top,0px)] backdrop-blur-md">
        <div className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between gap-3 px-4 sm:px-6">
          {slug ? (
            <Link href={`/${slug}`} className="min-w-0 rounded-md" aria-label={t("schoolSite.home", { school: name })}>
              {brand}
            </Link>
          ) : (
            brand
          )}
          {right}
        </div>
      </header>
      <main id="main" className="relative isolate flex-1">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-72 bg-[radial-gradient(60%_100%_at_50%_0%,hsl(var(--primary)/0.10),transparent)]"
        />
        {children}
      </main>
      <footer className="border-t border-hairline">
        <div className="mx-auto flex w-full max-w-5xl flex-col items-center justify-between gap-2 px-4 py-6 text-xs text-ink-soft sm:flex-row sm:px-6">
          <span>
            &copy; {new Date().getFullYear()} {name}
          </span>
          <LanguageSwitcher className="text-xs text-ink-soft [&_option]:bg-paper [&_option]:text-ink [&_select:hover]:text-ink" />
          <span>
            {rich(t("schoolSite.poweredBy"), {
              link: (s) => (
                <Link
                  href="/"
                  translate="no"
                  className="font-medium text-ink underline decoration-hairline underline-offset-4 hover:decoration-current"
                >
                  {s}
                </Link>
              ),
            })}
          </span>
        </div>
      </footer>
    </SchoolThemeScope>
  );
}
