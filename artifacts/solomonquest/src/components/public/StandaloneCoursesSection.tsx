import { PrerequisiteNote } from "@/components/public/PrerequisiteNote";
import { BookOpen } from "lucide-react";
import { t } from "@/i18n";
import { enrollPriceText, enrollRestText, type StandaloneList } from "@/lib/standalone";

/**
 * "Courses you can join" on the school's public page: each published
 * stand-alone course (outside any program) with what it costs to enroll and
 * an Enroll button (no application review). Renders nothing when the school
 * has none.
 */
export function StandaloneCoursesSection({
  data,
  primaryColor,
  headingFontFamily,
  radiusClass,
  buttonTextColor,
  onEnroll,
}: {
  data: StandaloneList | null;
  primaryColor: string;
  headingFontFamily?: string;
  radiusClass: string;
  buttonTextColor: string;
  onEnroll: (courseId: string) => void;
}) {
  if (!data || data.courses.length === 0) return null;
  return (
    <section id="standalone" className="scroll-mt-20 border-b border-hairline bg-paper-2 py-20 sm:py-24" aria-labelledby="standalone-heading">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <div className="mx-auto mb-12 max-w-2xl text-center">
          <p className="sq-eyebrow text-ink-soft">{t("schoolSite.standalone.eyebrow")}</p>
          <h2
            id="standalone-heading"
            className="mt-4 text-balance text-[clamp(2rem,1.5rem+2vw,3rem)] font-semibold leading-[1.08] tracking-tight text-[color:var(--school-heading,var(--ink))]"
            style={{ fontFamily: headingFontFamily ?? "var(--app-font-serif)" }}
          >
            {t("schoolSite.standalone.title")}
          </h2>
          <p className="mt-4 text-ink-soft">{t("schoolSite.standalone.lead")}</p>
        </div>
        <ul className="flex flex-wrap justify-center gap-5 [&>li]:w-full md:[&>li]:w-[calc(50%-0.625rem)] lg:[&>li]:w-[calc(33.333%-0.834rem)]">
          {data.courses.map((c) => {
            const rest = enrollRestText(c.pricing);
            const free = c.pricing.mode === "free";
            return (
              <li
                key={c.id}
                className={`flex flex-col border border-hairline bg-paper-card ${radiusClass} transition-[box-shadow,transform] duration-300 hover:-translate-y-0.5 hover:shadow-[0_24px_50px_-30px_rgba(20,29,51,0.45)]`}
                data-testid="standalone-course"
              >
                <div className="flex flex-1 flex-col gap-2 p-6">
                  <div className="flex min-h-6 items-center gap-2 text-xs uppercase tracking-[0.14em] text-ink-soft">
                    <BookOpen size={14} aria-hidden="true" />
                    {[c.code, c.term].filter(Boolean).join(" · ") || t("schoolSite.standalone.course")}
                  </div>
                  <h3
                    className="text-xl font-semibold leading-snug text-[color:var(--school-heading,var(--ink))] break-words"
                    style={{ fontFamily: headingFontFamily ?? "var(--app-font-serif)" }}
                  >
                    {c.title}
                  </h3>
                  {c.teacherName && <p className="text-sm text-ink-soft">{t("schoolSite.page.taughtBy", { name: c.teacherName })}</p>}
                  {c.description && <p className="line-clamp-3 text-sm leading-relaxed text-ink-soft">{c.description}</p>}
                  <PrerequisiteNote value={c.prerequisite} className="text-sm text-ink-soft" />
                  <div className="mt-auto border-t border-hairline pt-4">
                    <p className={`font-serif text-2xl font-semibold sq-num ${free ? "text-verdant" : "text-ink"}`} data-testid="standalone-price">
                      {enrollPriceText(c.pricing)}
                    </p>
                    {rest && <p className="text-xs text-ink-soft">{rest}</p>}
                    {c.pricing.pricingNote && !free && <p className="mt-0.5 text-xs text-ink-soft">{c.pricing.pricingNote}</p>}
                  </div>
                </div>
                <div className="px-6 pb-6">
                  <button
                    type="button"
                    onClick={() => onEnroll(c.id)}
                    disabled={!data.enrollmentOpen}
                    className={`min-h-11 px-3 py-2 w-full text-sm font-semibold ${radiusClass} transition-opacity hover:opacity-90 disabled:opacity-50 dark:ring-1 dark:ring-white/15`}
                    style={{ background: primaryColor, color: buttonTextColor }}
                    data-testid="standalone-enroll"
                  >
                    {t("schoolSite.standalone.enroll")}
                    <span className="sr-only"> {t("schoolSite.page.enrollIn", { course: c.title })}</span>
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
