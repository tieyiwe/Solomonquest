import { HandHeart, HeartHandshake } from "lucide-react";
import type { PublicGiving } from "@/lib/giving";
import { t } from "@/i18n";

/** "Sponsor a student" and "Donate" on a school's page, when the school turned them on. */
export function GivingSection({
  giving,
  schoolName,
  slug,
  primaryColor,
  onPrimary,
  headingFontFamily,
}: {
  giving: PublicGiving | null;
  schoolName: string;
  slug: string;
  primaryColor: string;
  onPrimary: string;
  headingFontFamily?: string;
}) {
  if (!giving?.sponsorship && !giving?.donations) return null;
  const cards = [
    giving.sponsorship && {
      key: "sponsor", icon: HeartHandshake, title: t("giving.public.sponsorTitle"),
      body: giving.sponsorship.message ?? t("giving.public.sponsorBody", { school: schoolName }),
      note: t("giving.public.sponsorNote", { percent: Math.min(giving.sponsorship.minPercent, ...giving.sponsorship.programs.map((p) => p.minPercent)) }),
      cta: t("giving.public.sponsorCta"), href: `/${slug}/apply?sponsor=1`,
    },
    giving.donations && {
      key: "donate", icon: HandHeart, title: t("giving.public.donateTitle", { school: schoolName }),
      body: giving.donations.message ?? t("giving.public.donateBody", { school: schoolName }),
      note: null, cta: t("giving.public.donateCta"), href: `/${slug}/donate`,
    },
  ].filter((c): c is Exclude<typeof c, null | undefined> => !!c);
  return (
    <section id="give" className="scroll-mt-20 border-t border-hairline bg-paper-2 py-20 sm:py-24" aria-labelledby="give-heading" data-testid="giving-section">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <div className="mx-auto mb-12 max-w-2xl text-center">
          <p className="sq-eyebrow text-ink-soft">{t("giving.public.eyebrow")}</p>
          <h2 id="give-heading" className="mt-4 text-balance text-[clamp(2rem,1.5rem+2vw,3rem)] font-semibold leading-[1.08] tracking-tight text-[color:var(--school-heading)]" style={{ fontFamily: headingFontFamily ?? "var(--app-font-serif)" }}>
            {t("giving.public.title")}
          </h2>
        </div>
        <div className={cards.length > 1 ? "grid gap-5 md:grid-cols-2" : "mx-auto max-w-xl"}>
          {cards.map((c) => (
            <div key={c.key} className="flex min-w-0 flex-col rounded-[24px] border border-hairline bg-card p-6 sm:p-8">
              <c.icon className="h-8 w-8 text-[color:var(--school-heading)]" aria-hidden="true" />
              <h3 className="mt-5 text-xl font-semibold text-ink break-words">{c.title}</h3>
              <p className="mt-3 whitespace-pre-line text-ink-soft [overflow-wrap:anywhere]">{c.body}</p>
              {c.note && <p className="mt-3 text-sm text-ink-soft">{c.note}</p>}
              <div className="mt-auto pt-7">
                <a href={c.href} data-testid={`give-${c.key}`} className="inline-flex min-h-12 w-full items-center justify-center rounded-full px-7 py-2 text-center text-base font-semibold transition-opacity hover:opacity-90 sm:w-auto" style={{ background: primaryColor, color: onPrimary }}>
                  {c.cta}
                </a>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
