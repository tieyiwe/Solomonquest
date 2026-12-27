import { PrerequisiteNote } from "@/components/public/PrerequisiteNote";
import { useEffect, useState } from "react";
import { Layers } from "lucide-react";
import { fetchPublicAdmissions, type PublicAdmissions } from "@/lib/admissions";
import { day } from "@/components/accounting/shared";
import { t } from "@/i18n";
import { formatMoneyCents } from "@/i18n/format";
import { installmentText, priceText } from "./pricingText";

/**
 * "Programs & tuition" on the school's public page: each active program with
 * its price ("Free" when it has none) and, if the school charges one, the
 * application fee. Renders nothing for a school without programs.
 */
export function ProgramPricingSection({
  schoolId,
  primaryColor,
  headingColor,
  headingFontFamily,
  radiusClass,
  buttonTextColor,
  onApply,
}: {
  schoolId: string;
  primaryColor: string;
  headingColor?: string;
  headingFontFamily?: string;
  radiusClass: string;
  buttonTextColor: string;
  /** Opens the application with this program chosen. */
  onApply: (programId: string) => void;
}) {
  const [data, setData] = useState<PublicAdmissions | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchPublicAdmissions(schoolId).then((d) => {
      if (!cancelled) setData(d);
    });
    return () => {
      cancelled = true;
    };
  }, [schoolId]);

  if (!data || data.programs.length === 0) return null;
  const fee = data.applicationFee;

  return (
    <section
      id="programs"
      className="scroll-mt-20 border-b border-hairline bg-paper py-20 sm:py-24"
      aria-labelledby="programs-heading"
    >
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <div className="mx-auto mb-12 max-w-2xl text-center">
          <p className="sq-eyebrow text-ink-soft">{t("schoolSite.pricing.eyebrow")}</p>
          <h2
            id="programs-heading"
            className="mt-4 text-[clamp(2rem,1.5rem+2vw,3rem)] font-semibold leading-[1.08] tracking-tight text-[color:var(--school-heading,var(--ink))]"
            style={{ fontFamily: headingFontFamily ?? "var(--app-font-serif)", color: headingColor }}
          >
            {t("schoolSite.pricing.title")}
          </h2>
          <p className="mt-4 text-ink-soft">
            {fee.required
              ? t("schoolSite.pricing.feeLead", { amount: formatMoneyCents(fee.amountCents, fee.currency) })
              : t("schoolSite.pricing.applyingFree")}
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-5 [&>div]:w-full md:[&>div]:w-[calc(50%-0.625rem)] lg:[&>div]:w-[calc(33.333%-0.834rem)]">
          {data.programs.map((p) => {
            const hint = installmentText(p.price);
            const paid = !!p.price && p.price.amountCents > 0;
            return (
              <div
                key={p.id}
                className={`flex flex-col border border-hairline bg-paper-card ${radiusClass} transition-[box-shadow,transform] duration-300 hover:-translate-y-0.5 hover:shadow-[0_24px_50px_-30px_rgba(20,29,51,0.45)]`}
                data-testid="public-program"
              >
                <div className="flex flex-1 flex-col gap-2 p-6">
                  <div className="flex items-center gap-2 text-xs uppercase tracking-[0.14em] text-ink-soft">
                    <Layers size={14} aria-hidden="true" />
                    {[p.code, p.level].filter(Boolean).join(" · ") || t("schoolSite.pricing.program")}
                  </div>
                  <h3
                    className="text-xl font-semibold leading-snug text-[color:var(--school-heading,var(--ink))]"
                    style={{ fontFamily: headingFontFamily ?? "var(--app-font-serif)", color: headingColor }}
                  >
                    {p.name}
                  </h3>
                  {p.description && (
                    <p className="line-clamp-3 text-sm leading-relaxed text-ink-soft">{p.description}</p>
                  )}
                  {p.startDate && p.endDate && (
                    <p className="text-sm text-ink-soft" data-testid="public-program-dates">
                      {t("schoolSite.pricing.dates", { start: day(p.startDate), end: day(p.endDate) })}
                    </p>
                  )}
                  <PrerequisiteNote value={p.prerequisite} className="text-sm text-ink-soft" />
                  <div className="mt-auto border-t border-hairline pt-4">
                    <p className={`font-serif text-3xl font-semibold sq-num ${paid ? "text-ink" : "text-verdant"}`}>
                      {priceText(p.price)}
                    </p>
                    {hint && <p className="text-xs text-ink-soft">{hint}</p>}
                    {p.price?.pricingNote && paid && (
                      <p className="mt-0.5 text-xs text-ink-soft">{p.price.pricingNote}</p>
                    )}
                    {fee.required !== p.applicationFee.required ||
                    (p.applicationFee.required && p.applicationFee.amountCents !== fee.amountCents) ? (
                      <p className="mt-1 text-xs text-ink-soft">
                        {t("schoolSite.pricing.programFee", {
                          amount: p.applicationFee.required
                            ? formatMoneyCents(p.applicationFee.amountCents, p.applicationFee.currency)
                            : t("schoolSite.pricing.freeLower"),
                        })}
                      </p>
                    ) : null}
                  </div>
                </div>
                <div className="px-6 pb-6">
                  <button
                    type="button"
                    onClick={() => onApply(p.id)}
                    data-testid={`public-program-apply-${p.id}`}
                    className={`min-h-11 px-3 py-2 w-full text-sm font-semibold ${radiusClass} transition-opacity hover:opacity-90 dark:ring-1 dark:ring-white/15`}
                    style={{ background: primaryColor, color: buttonTextColor }}
                  >
                    {t("schoolSite.pricing.apply")}
                    <span className="sr-only"> {t("schoolSite.pricing.applyTo", { name: p.name })}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
