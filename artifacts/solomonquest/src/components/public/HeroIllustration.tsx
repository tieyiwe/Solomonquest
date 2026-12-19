import {
  BadgeCheck,
  BookOpen,
  CalendarDays,
  GraduationCap,
  Inbox,
  LayoutGrid,
  MessageSquare,
  Receipt,
} from "lucide-react";
import { BrandTile } from "@/components/brand/BrandMark";
import { t } from "@/i18n";

/**
 * A stylised, made-in-CSS picture of a school's admin dashboard, for the home
 * hero. Not a screenshot: no real names or figures, crisp at any size, and
 * under 5 KB. Decorative: the figure has a text alternative for screen readers.
 */
export function HeroIllustration() {
  const nav = [LayoutGrid, Inbox, BookOpen, GraduationCap, Receipt, MessageSquare];
  const rows = [
    { w: "w-[58%]", tone: "bg-verdant/80", label: t("public.illustration.approved") },
    { w: "w-[46%]", tone: "bg-gold-fill", label: t("public.illustration.inReview") },
    { w: "w-[64%]", tone: "bg-ink/25", label: t("public.illustration.new") },
  ];
  return (
    <figure
      className="relative mx-auto w-full max-w-[560px]"
      aria-label={t("public.illustration.label")}
    >
      {/* soft glow */}
      <div
        aria-hidden="true"
        className="absolute -inset-10 -z-10 rounded-[48px] bg-[radial-gradient(closest-side,rgba(201,160,84,0.22),transparent)] dark:bg-[radial-gradient(closest-side,rgba(201,160,84,0.12),transparent)]"
      />

      <div
        aria-hidden="true"
        className="sq-rise overflow-hidden rounded-[22px] border border-hairline bg-paper-card shadow-[0_2px_4px_rgba(20,29,51,0.04),0_40px_80px_-40px_rgba(20,29,51,0.45)] dark:shadow-[0_40px_90px_-40px_rgba(0,0,0,0.9)]"
        style={{ ["--i" as string]: 2 }}
      >
        {/* window bar */}
        <div className="flex items-center gap-1.5 border-b border-hairline px-4 py-3">
          <span className="h-2.5 w-2.5 rounded-full bg-ink/12" />
          <span className="h-2.5 w-2.5 rounded-full bg-ink/12" />
          <span className="h-2.5 w-2.5 rounded-full bg-ink/12" />
          <span className="ml-3 h-5 flex-1 rounded-full bg-ink/[0.05] px-3 text-[10px] leading-5 text-ink-soft">
            solomonquest.com/your-school
          </span>
        </div>

        <div className="flex overflow-hidden">
          {/* sidebar */}
          <div className="flex w-12 shrink-0 flex-col items-center gap-2.5 bg-[#141d33] py-4 sm:w-14">
            <BrandTile className="h-7 w-7" rounded="rounded-md" />
            <span className="my-1 h-px w-6 bg-white/10" />
            {nav.map((Icon, i) => (
              <span
                key={i}
                className={`flex h-8 w-8 items-center justify-center rounded-lg ${i === 1 ? "bg-white/10 text-[#e3c98f]" : "text-white/45"}`}
              >
                <Icon className="h-4 w-4" />
              </span>
            ))}
          </div>

          {/* content */}
          <div className="min-w-0 flex-1 space-y-4 p-4 sm:p-5">
            <div className="flex items-end justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[9px] font-semibold uppercase tracking-[0.2em] text-gold-ink">
                  {t("public.illustration.admissions")}
                </p>
                <p className="truncate font-serif text-lg font-semibold leading-tight text-ink sm:text-xl">
                  {t("public.illustration.applications")}
                </p>
              </div>
              <span className="hidden shrink-0 items-center gap-1 rounded-full border border-hairline px-2.5 py-1 text-[10px] text-ink-soft sm:inline-flex">
                <CalendarDays className="h-3 w-3" /> {t("public.illustration.fallTerm")}
              </span>
            </div>

            <div className="space-y-2.5">
              {rows.map((r, i) => (
                <div
                  key={i}
                  className="flex items-center gap-3 rounded-xl border border-hairline bg-paper/60 px-3 py-2.5"
                >
                  <span className="h-7 w-7 shrink-0 rounded-full bg-ink/[0.07]" />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <span className={`block h-2 rounded-full bg-ink/15 ${r.w}`} />
                    <span className="block h-1.5 w-1/3 rounded-full bg-ink/[0.08]" />
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[10px] font-medium text-ink-soft">
                    <span className={`h-1.5 w-1.5 rounded-full ${r.tone}`} />
                    {r.label}
                  </span>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-xl border border-hairline p-3">
                <p className="text-[9px] font-semibold uppercase tracking-[0.18em] text-ink-soft">
                  {t("public.illustration.gradebook")}
                </p>
                <div className="mt-2.5 flex h-12 items-end gap-1.5">
                  {[55, 72, 64, 86, 78, 92].map((h, i) => (
                    <span
                      key={i}
                      className={`sq-rise block flex-1 rounded-t-[3px] ${i === 5 ? "bg-gold-fill" : "bg-ink/15"}`}
                      style={{ height: `${h}%`, ["--i" as string]: 4 + i }}
                    />
                  ))}
                </div>
              </div>
              <div className="rounded-xl border border-hairline p-3">
                <p className="text-[9px] font-semibold uppercase tracking-[0.18em] text-ink-soft">
                  {t("public.illustration.tuition")}
                </p>
                <div className="mt-3 space-y-2">
                  <span className="block h-1.5 overflow-hidden rounded-full bg-ink/10">
                    <span
                      className="sq-fill block h-full w-[72%] rounded-full bg-[#141d33] dark:bg-[#d6b673]"
                      style={{ ["--i" as string]: 3 }}
                    />
                  </span>
                  <span className="block h-1.5 overflow-hidden rounded-full bg-ink/10">
                    <span
                      className="sq-fill block h-full w-[40%] rounded-full bg-[#141d33] dark:bg-[#d6b673]"
                      style={{ ["--i" as string]: 4 }}
                    />
                  </span>
                  <span className="flex items-center gap-1 pt-0.5 text-[10px] text-ink-soft">
                    <Receipt className="h-3 w-3" /> {t("public.illustration.receiptSent")}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* floating verification card */}
      <div
        aria-hidden="true"
        className="sq-rise absolute -bottom-6 -left-2 flex items-center gap-3 rounded-2xl border border-hairline bg-paper-card px-4 py-3 shadow-[0_24px_50px_-24px_rgba(20,29,51,0.45)] sm:-left-8 dark:shadow-[0_24px_50px_-24px_rgba(0,0,0,0.9)]"
        style={{ ["--i" as string]: 6 }}
      >
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-verdant/10 text-verdant">
          <BadgeCheck className="h-5 w-5" />
        </span>
        <span className="leading-tight">
          <span className="block text-[13px] font-semibold text-ink">{t("public.illustration.certificateVerified")}</span>
          <span className="block font-mono text-[10px] tracking-wider text-ink-soft">SQ-••••-••••-••••</span>
        </span>
      </div>
      <figcaption className="sr-only">
        {t("public.illustration.caption")}
      </figcaption>
    </figure>
  );
}
